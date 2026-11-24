package storage

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"time"

	"chronicles-decree/server/src/fsutil"
)

// DBInfo is one database found by CheckData.
type DBInfo struct {
	Path      string `json:"path"`
	Kind      string `json:"kind"`
	Schema    int    `json:"schema_version"`
	Integrity string `json:"integrity"`
}

// BackupManifest is the manifest.json written at the root of a backup.
type BackupManifest struct {
	Format    string   `json:"format"`
	Version   int      `json:"version"`
	CreatedAt string   `json:"created_at"`
	Files     []string `json:"files"`
}

const (
	// BackupFormat identifies a Chronicles Decree backup directory.
	BackupFormat = "chronicles-decree-backup"
	// BackupVersion is the current backup layout version.
	BackupVersion = 1
)

// CheckData inspects every database under dataDir (the system DB, each
// profile, and each chat) and returns their schema/integrity facts.
func CheckData(ctx context.Context, dataDir string) ([]DBInfo, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return collectDBs(dataDir)
}

func collectDBs(dataDir string) ([]DBInfo, error) {
	global := filepath.Join(dataDir, SystemFile)
	if _, err := os.Stat(global); err != nil {
		return nil, fmt.Errorf("global database missing: %w", err)
	}
	var out []DBInfo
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
		profile := filepath.Join(userDir, ProfileFile)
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

func backupOpenOptions() Options {
	// Empty options normalize to the app defaults (busy timeout, cache, sync).
	opts, err := normalizeOptions(Options{})
	if err != nil {
		return Options{}
	}
	return opts
}

func inspectDB(path, kind string) (DBInfo, error) {
	rel, _ := filepath.Rel(".", path)
	db, err := openSQLite(path, backupOpenOptions())
	if err != nil {
		return DBInfo{}, err
	}
	defer func() { _ = db.Close() }()
	var integrity string
	if err := db.QueryRow(`PRAGMA integrity_check`).Scan(&integrity); err != nil {
		return DBInfo{}, fmt.Errorf("%s: integrity: %w", path, err)
	}
	schema := 0
	var value int
	if err := db.QueryRow(`SELECT COALESCE(MAX(version), 0) FROM schema_version`).Scan(&value); err == nil {
		schema = value
	}
	return DBInfo{Path: rel, Kind: kind, Schema: schema, Integrity: integrity}, nil
}

// BackupData writes a VACUUM INTO copy of every database plus the profiles'
// assets, secrets, private universes, and the shared folder into outDir.
// The copy is transactionally consistent per database.
func BackupData(ctx context.Context, dataDir, outDir string) (BackupManifest, error) {
	if err := os.MkdirAll(outDir, 0o755); err != nil {
		return BackupManifest{}, err
	}
	var copied []string
	copyDB := func(src, dst string) error {
		if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
			return err
		}
		_ = os.Remove(dst)
		db, err := openSQLite(src, backupOpenOptions())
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

	global := filepath.Join(dataDir, SystemFile)
	if _, err := os.Stat(global); err != nil {
		return BackupManifest{}, fmt.Errorf("global database missing: %w", err)
	}
	if err := copyDB(global, filepath.Join(outDir, SystemFile)); err != nil {
		return BackupManifest{}, err
	}
	// The auth session signing key lives beside the system DB; without it a
	// restore would invalidate every refresh token.
	sessionKey := filepath.Join(dataDir, "session.key")
	if _, err := os.Stat(sessionKey); err == nil {
		if err := copyTree(sessionKey, filepath.Join(outDir, "session.key"), &copied, outDir); err != nil {
			return BackupManifest{}, err
		}
	}

	usersDir := filepath.Join(dataDir, "users")
	entries, _ := os.ReadDir(usersDir)
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		srcDir := filepath.Join(usersDir, entry.Name())
		dstDir := filepath.Join(outDir, "users", entry.Name())
		profile := filepath.Join(srcDir, ProfileFile)
		if _, err := os.Stat(profile); err == nil {
			if err := copyDB(profile, filepath.Join(dstDir, ProfileFile)); err != nil {
				return BackupManifest{}, err
			}
		}
		chats, _ := filepath.Glob(filepath.Join(srcDir, "Chat_*.db"))
		sort.Strings(chats)
		for _, chat := range chats {
			if err := copyDB(chat, filepath.Join(dstDir, filepath.Base(chat))); err != nil {
				return BackupManifest{}, err
			}
		}
		for _, name := range []string{"secret.key", "universes", "characters", "images", "media", "shared"} {
			src := filepath.Join(srcDir, name)
			if _, err := os.Stat(src); err == nil {
				if err := copyTree(src, filepath.Join(dstDir, name), &copied, outDir); err != nil {
					return BackupManifest{}, err
				}
			}
		}
	}
	shared := filepath.Join(dataDir, "shared")
	if _, err := os.Stat(shared); err == nil {
		if err := copyTree(shared, filepath.Join(outDir, "shared"), &copied, outDir); err != nil {
			return BackupManifest{}, err
		}
	}
	// The deployment defaults override (configs only) belongs to the data
	// directory: restoring a snapshot restores the tuning too.
	deployDefaults := filepath.Join(dataDir, "defaults")
	if _, err := os.Stat(deployDefaults); err == nil {
		if err := copyTree(deployDefaults, filepath.Join(outDir, "defaults"), &copied, outDir); err != nil {
			return BackupManifest{}, err
		}
	}

	sort.Strings(copied)
	manifest := BackupManifest{
		Format: BackupFormat, Version: BackupVersion,
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
		Files:     copied,
	}
	raw, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return BackupManifest{}, err
	}
	if err := os.WriteFile(filepath.Join(outDir, "manifest.json"), append(raw, '\n'), 0o644); err != nil {
		return BackupManifest{}, err
	}
	return manifest, nil
}

func copyTree(src, dst string, copied *[]string, root string) error {
	info, err := os.Stat(src)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		if err := fsutil.CopyFile(src, dst, fsutil.DefaultLimits()); err != nil {
			return err
		}
		relOut, err := filepath.Rel(root, dst)
		if err != nil {
			return err
		}
		*copied = append(*copied, filepath.ToSlash(relOut))
		return nil
	}
	files, err := fsutil.CopyTree(src, dst, fsutil.DefaultLimits())
	if err != nil {
		return err
	}
	for _, rel := range files {
		relOut, err := filepath.Rel(root, filepath.Join(dst, filepath.FromSlash(rel)))
		if err != nil {
			return err
		}
		*copied = append(*copied, filepath.ToSlash(relOut))
	}
	return nil
}

// ReadBackupManifest reads and validates the manifest at dir.
func ReadBackupManifest(dir string) (BackupManifest, error) {
	var manifest BackupManifest
	raw, err := os.ReadFile(filepath.Join(dir, "manifest.json"))
	if err != nil {
		return BackupManifest{}, err
	}
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return BackupManifest{}, fmt.Errorf("backup manifest: %w", err)
	}
	if manifest.Format != BackupFormat {
		return BackupManifest{}, fmt.Errorf("unsupported backup format %q", manifest.Format)
	}
	if manifest.Version != BackupVersion {
		return BackupManifest{}, fmt.Errorf("unsupported backup version %d", manifest.Version)
	}
	return manifest, nil
}
