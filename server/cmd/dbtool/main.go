// Command dbtool checks or backs up the global system DB and every user space.
//
//	go run ./cmd/dbtool -data ../data -check
//	go run ./cmd/dbtool -data ../data -out ../backups/2026-...
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"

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
		if err := backupData(*dataDir, *outDir); err != nil {
			fmt.Fprintln(os.Stderr, "dbtool:", err)
			os.Exit(1)
		}
	}
}

func checkData(dataDir string) error {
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
		fmt.Printf("%-5s %-10s schema=%d integrity=%s\n", row.Kind, row.Path, row.Schema, row.Integrity)
	}
	if failed {
		return errors.New("integrity check failed")
	}
	fmt.Printf("checked %d database(s)\n", len(rows))
	return nil
}

func backupData(dataDir, outDir string) error {
	manifest, err := storage.BackupData(context.Background(), dataDir, outDir)
	if err != nil {
		return err
	}
	fmt.Printf("backup written to %s (%d files)\n", outDir, len(manifest.Files))
	return nil
}
