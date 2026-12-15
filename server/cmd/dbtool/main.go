// Command dbtool checks or backs up the global system DB and every user space.
//
//	go run ./cmd/dbtool -data ../data -check
//	go run ./cmd/dbtool -data ../data -out ../backups/2026-...
//	go run ./cmd/dbtool -data ../data -verify-ui-state -expect-ui-ids default,classic
//	go run ./cmd/dbtool -data ../data -relabel-ui-state -from react -to default -overwrite
//
// The ui-state modes are local verification/CI affordances. They are never
// HTTP routes; the live server has no relabel endpoint.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/uistate"
)

func main() {
	if err := run(os.Args[1:], os.Stdout); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			os.Exit(0)
		}
		fmt.Fprintln(os.Stderr, "dbtool:", err)
		os.Exit(1)
	}
}

func run(args []string, stdout io.Writer) error {
	flags := flag.NewFlagSet("dbtool", flag.ContinueOnError)
	dataDir := flags.String("data", "data", "data directory")
	outDir := flags.String("out", "", "backup output directory")
	check := flags.Bool("check", false, "run integrity checks")
	verifyUI := flags.Bool("verify-ui-state", false, "print ui_state usage per profile and ui id")
	expectIDs := flags.String("expect-ui-ids", "", "comma-separated ui ids that -verify-ui-state must find exactly")
	relabelUI := flags.Bool("relabel-ui-state", false, "move ui_state rows between ui ids in every profile")
	from := flags.String("from", "", "source ui id for -relabel-ui-state")
	to := flags.String("to", "", "target ui id for -relabel-ui-state")
	overwrite := flags.Bool("overwrite", false, "replace the target ui id's rows instead of failing on a collision")
	if err := flags.Parse(args); err != nil {
		return err
	}

	newModes := 0
	if *verifyUI {
		newModes++
	}
	if *relabelUI {
		newModes++
	}
	if newModes > 1 {
		return errors.New("-verify-ui-state and -relabel-ui-state are mutually exclusive")
	}
	if newModes > 0 && (*check || *outDir != "") {
		return errors.New("ui-state modes cannot be combined with -check or -out")
	}
	if !*verifyUI && *expectIDs != "" {
		return errors.New("-expect-ui-ids requires -verify-ui-state")
	}
	if !*relabelUI && (*from != "" || *to != "" || *overwrite) {
		return errors.New("-from, -to, and -overwrite require -relabel-ui-state")
	}
	if *outDir == "" && !*check && newModes == 0 {
		*check = true
	}

	switch {
	case *verifyUI:
		return verifyUIState(*dataDir, *expectIDs, stdout)
	case *relabelUI:
		return relabelUIState(*dataDir, *from, *to, *overwrite, stdout)
	}
	if *check {
		if err := checkData(*dataDir, stdout); err != nil {
			return err
		}
	}
	if *outDir != "" {
		if err := backupData(*dataDir, *outDir, stdout); err != nil {
			return err
		}
	}
	return nil
}

func checkData(dataDir string, out io.Writer) error {
	rows, err := storage.CheckData(context.Background(), dataDir)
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
		fmt.Fprintf(out, "%-5s %-10s schema=%d integrity=%s\n", row.Kind, row.Path, row.Schema, row.Integrity)
	}
	if failed {
		return errors.New("integrity check failed")
	}
	fmt.Fprintf(out, "checked %d database(s)\n", len(rows))
	return nil
}

func backupData(dataDir, outDir string, out io.Writer) error {
	manifest, err := storage.BackupData(context.Background(), dataDir, outDir)
	if err != nil {
		return err
	}
	fmt.Fprintf(out, "backup written to %s (%d files)\n", outDir, len(manifest.Files))
	return nil
}

// verifyUIState prints one line per profile and ui id. With expected ids it
// fails unless every profile's id set matches exactly; an empty expected list
// only reports.
func verifyUIState(dataDir, expectRaw string, out io.Writer) error {
	expected, err := parseUIIDs(expectRaw)
	if err != nil {
		return err
	}
	dirs, err := profileDirs(dataDir)
	if err != nil {
		return err
	}
	usersDir := filepath.Join(dataDir, "users")
	if len(dirs) == 0 {
		fmt.Fprintf(out, "no profile databases under %s\n", usersDir)
		if len(expected) > 0 {
			return fmt.Errorf("no profile databases under %s to verify", usersDir)
		}
		return nil
	}

	expectedSet := make(map[string]bool, len(expected))
	for _, id := range expected {
		expectedSet[id] = true
	}
	ctx := context.Background()
	var failures []string
	for _, dir := range dirs {
		label := profileLabel(dataDir, dir)
		store, err := storage.OpenProfileReadOnly(dir)
		if err != nil {
			return fmt.Errorf("%s: %w", label, err)
		}
		summaries, listErr := store.ListUIStateUsage(ctx)
		closeErr := store.Close()
		if listErr != nil {
			return fmt.Errorf("%s: %w", label, listErr)
		}
		if closeErr != nil {
			return fmt.Errorf("%s: %w", label, closeErr)
		}
		if len(summaries) == 0 {
			fmt.Fprintf(out, "%s: no ui_state rows\n", label)
		}
		present := make(map[string]bool, len(summaries))
		for _, summary := range summaries {
			fmt.Fprintf(out, "%s: %s -> %d rows / %d bytes\n",
				label, summary.UIID, summary.Rows, summary.Bytes)
			present[summary.UIID] = true
		}
		if len(expected) == 0 {
			continue
		}
		for _, id := range expected {
			if !present[id] {
				failures = append(failures,
					fmt.Sprintf("%s: expected ui id %q is absent", label, id))
			}
		}
		for _, summary := range summaries {
			if !expectedSet[summary.UIID] {
				failures = append(failures,
					fmt.Sprintf("%s: ui id %q is not listed", label, summary.UIID))
			}
		}
	}
	if len(failures) > 0 {
		return errors.New(strings.Join(failures, "; "))
	}
	return nil
}

// relabelUIState runs the storage relabel primitive on every profile that has
// one. It is the CLI path for v23 and any future folder rename; the same
// primitive backs the migration.
func relabelUIState(dataDir, fromRaw, toRaw string, overwrite bool, out io.Writer) error {
	from := strings.TrimSpace(fromRaw)
	to := strings.TrimSpace(toRaw)
	if from == "" || to == "" {
		return errors.New("-from and -to are required")
	}
	if from == to {
		return errors.New("-from and -to must differ")
	}
	if !uistate.ValidateUIID(from) {
		return fmt.Errorf("invalid ui id %q", from)
	}
	if !uistate.ValidateUIID(to) {
		return fmt.Errorf("invalid ui id %q", to)
	}

	dirs, err := profileDirs(dataDir)
	if err != nil {
		return err
	}
	usersDir := filepath.Join(dataDir, "users")
	if len(dirs) == 0 {
		fmt.Fprintf(out, "no profile databases under %s\n", usersDir)
		return nil
	}

	ctx := context.Background()
	for _, dir := range dirs {
		label := profileLabel(dataDir, dir)
		store, err := storage.Open(dir)
		if err != nil {
			return fmt.Errorf("%s: %w", label, err)
		}
		moved, moveErr := store.RelabelUIState(ctx, from, to, overwrite)
		if closeErr := store.Close(); moveErr == nil {
			moveErr = closeErr
		}
		if moveErr != nil {
			return fmt.Errorf("%s: %w", label, moveErr)
		}
		fmt.Fprintf(out, "%s: moved %d rows %s -> %s\n", label, moved, from, to)
	}
	return nil
}

// profileDirs returns every users/<id> directory that holds a profile.db,
// sorted by path. A missing users directory is an empty set, not an error.
func profileDirs(dataDir string) ([]string, error) {
	usersDir := filepath.Join(dataDir, "users")
	entries, err := os.ReadDir(usersDir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read %s: %w", usersDir, err)
	}
	var dirs []string
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		dir := filepath.Join(usersDir, entry.Name())
		if _, err := os.Stat(filepath.Join(dir, storage.ProfileFile)); err != nil {
			continue
		}
		dirs = append(dirs, dir)
	}
	sort.Strings(dirs)
	return dirs, nil
}

func profileLabel(dataDir, profileDir string) string {
	rel, err := filepath.Rel(dataDir, profileDir)
	if err != nil {
		return filepath.ToSlash(profileDir)
	}
	return filepath.ToSlash(rel)
}

// parseUIIDs splits the comma-separated flag, validating each id with the
// state store's grammar. An empty raw value yields no ids.
func parseUIIDs(raw string) ([]string, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, nil
	}
	seen := make(map[string]bool)
	var ids []string
	for _, part := range strings.Split(raw, ",") {
		id := strings.TrimSpace(part)
		if id == "" {
			continue
		}
		if !uistate.ValidateUIID(id) {
			return nil, fmt.Errorf("invalid ui id %q", id)
		}
		if seen[id] {
			continue
		}
		seen[id] = true
		ids = append(ids, id)
	}
	if len(ids) == 0 {
		return nil, errors.New("-expect-ui-ids has no ui ids")
	}
	sort.Strings(ids)
	return ids, nil
}
