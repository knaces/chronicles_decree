// Command dbtool checks or backs up the global system DB and every user space.
//
//	go run ./cmd/dbtool -data ../data -check
//	go run ./cmd/dbtool -data ../data -out ../backups/2026-...
package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"time"

	_ "modernc.org/sqlite"

	"chronicles-decree/server/src/storage"
)

func main() {
	dataDir := flag.String("data", "data", "data directory")
	outDir := flag.String("out", "", "backup output directory")
	check := flag.Bool("check", false, "run integrity checks")
	flag.Parse()

	if *outDir == "" && !*check {
		*check = true
	}
	if *check {
		if err := checkData(*dataDir); err != nil {
			fmt.Fprintln(os.Stderr, "dbtool:", err)
			os.Exit(1)
		}
	}
	if *outDir != "" {
		if err := backupData(context.Background(), *dataDir, *outDir); err != nil {
			fmt.Fprintln(os.Stderr, "dbtool:", err)
			os.Exit(1)
		}
	}
}

type dbInfo struct {
	Path      string `json:"path"`
	Kind      string `json:"kind"`
	Schema    int    `json:"schema_version"`
	Integrity string `json:"integrity"`
}

func checkData(dataDir string) error {
	rows, err := collectDBs(dataDir)
	if err != nil {
		return err
	}
	if len(rows) == 0 {
		return fmt.Errorf("no databases found under %s", dataDir)
	}
	failed := false
	for _, row := range rows {
		if row.Integrity != "ok" {
			failed = true
		}
		fmt.Printf("%-5s %-10s schema=%d integrity=%s\n", row.Kind, row.Path, row.Schema, row.Integrity)
	}
	if failed {
		return errors.New("integrity check failed")
	}
	fmt.Printf("checked %d database(s)\n", len(rows))
	return nil
}

func collectDBs(dataDir string) ([]dbInfo, error) {
	global := filepath.Join(dataDir, storage.SystemFile)
	if _, err := os.Stat(global); err != nil {
		return nil, fmt.Errorf("global database missing: %w", err)
	}
	var out []dbInfo
	info, err := inspectDB(global, "system")
	if err != nil {
		return nil, err
	}
	out = append(out, info)

	usersDir := filepath.Join(dataDir, "users")
	entries, _ := os.ReadDir(usersDir)
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		userDir := filepath.Join(usersDir, entry.Name())
		profile := filepath.Join(userDir, storage.ProfileFile)
		if _, err := os.Stat(profile); err == nil {
			info, err := inspectDB(profile, "profile")
			if err != nil {
				return nil, err
			}
			out = append(out, info)
		}
		chats, _ := filepath.Glob(filepath.Join(userDir, "Chat_*.db"))
		sort.Strings(chats)
		for _, chat := range chats {
			info, err := inspectDB(chat, "chat")
			if err != nil {
				return nil, err
			}
			out = append(out, info)
		}
	}
	return out, nil
}

func inspectDB(path, kind string) (dbInfo, error) {
	rel, _ := filepath.Rel(".", path)
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return dbInfo{}, err
	}
	defer func() { _ = db.Close() }()
	var integrity string
	if err := db.QueryRow(`PRAGMA integrity_check`).Scan(&integrity); err != nil {
		return dbInfo{}, fmt.Errorf("%s: integrity: %w", path, err)
	}
	schema := 0
	var value int
	if err := db.QueryRow(`SELECT COALESCE(MAX(version), 0) FROM schema_version`).Scan(&value); err == nil {
		schema = value
	}
	return dbInfo{Path: rel, Kind: kind, Schema: schema, Integrity: integrity}, nil
}

func backupData(ctx context.Context, dataDir, outDir string) error {
	if err := os.MkdirAll(outDir, 0o755); err != nil {
		return err
	}
	var copied []string
	copyDB := func(src, dst string) error {
		if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
			return err
		}
		_ = os.Remove(dst)
		db, err := sql.Open("sqlite", src)
		if err != nil {
			return err
		}
		defer func() { _ = db.Close() }()
		if _, err := db.ExecContext(ctx, `VACUUM INTO ?`, dst); err != nil {
			return fmt.Errorf("vacuum %s: %w", src, err)
		}
		rel, _ := filepath.Rel(outDir, dst)
		copied = append(copied, filepath.ToSlash(rel))
		return nil
	}

	global := filepath.Join(dataDir, storage.SystemFile)
	if _, err := os.Stat(global); err != nil {
		return fmt.Errorf("global database missing: %w", err)
	}
	if err := copyDB(global, filepath.Join(outDir, storage.SystemFile)); err != nil {
		return err
	}

	usersDir := filepath.Join(dataDir, "users")
	entries, _ := os.ReadDir(usersDir)
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		srcDir := filepath.Join(usersDir, entry.Name())
		dstDir := filepath.Join(outDir, "users", entry.Name())
		profile := filepath.Join(srcDir, storage.ProfileFile)
		if _, err := os.Stat(profile); err == nil {
			if err := copyDB(profile, filepath.Join(dstDir, storage.ProfileFile)); err != nil {
				return err
			}
		}
		chats, _ := filepath.Glob(filepath.Join(srcDir, "Chat_*.db"))
		sort.Strings(chats)
		for _, chat := range chats {
			if err := copyDB(chat, filepath.Join(dstDir, filepath.Base(chat))); err != nil {
				return err
			}
		}
		for _, name := range []string{"secret.key", "universes", "images"} {
			src := filepath.Join(srcDir, name)
			if _, err := os.Stat(src); err == nil {
				if err := copyTree(src, filepath.Join(dstDir, name), &copied, outDir); err != nil {
					return err
				}
			}
		}
	}
	shared := filepath.Join(dataDir, "shared")
	if _, err := os.Stat(shared); err == nil {
		if err := copyTree(shared, filepath.Join(outDir, "shared"), &copied, outDir); err != nil {
			return err
		}
	}

	sort.Strings(copied)
	manifest := map[string]any{
		"format": "chronicles-decree-backup", "version": 1,
		"created_at": time.Now().UTC().Format(time.RFC3339),
		"files":      copied,
	}
	raw, _ := json.MarshalIndent(manifest, "", "  ")
	if err := os.WriteFile(filepath.Join(outDir, "manifest.json"), append(raw, '\n'), 0o644); err != nil {
		return err
	}
	fmt.Printf("backup written to %s (%d files)\n", outDir, len(copied))
	return nil
}

func copyTree(src, dst string, copied *[]string, root string) error {
	return filepath.WalkDir(src, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		if entry.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		in, err := os.Open(path)
		if err != nil {
			return err
		}
		out, err := os.Create(target)
		if err != nil {
			_ = in.Close()
			return err
		}
		_, copyErr := io.Copy(out, in)
		_ = in.Close()
		if closeErr := out.Close(); copyErr == nil {
			copyErr = closeErr
		}
		if copyErr != nil {
			return copyErr
		}
		relOut, _ := filepath.Rel(root, target)
		*copied = append(*copied, filepath.ToSlash(relOut))
		return nil
	})
}
