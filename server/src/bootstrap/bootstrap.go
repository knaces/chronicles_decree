// Package bootstrap prepares the global system DB for first-run setup.
package bootstrap

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"

	"chronicles-decree/server/src/auth"
	"chronicles-decree/server/src/storage"
)

// Prepare returns the global system store and auth manager. Pre-auth dev
// data is deleted and recreated because there is no migration path.
func Prepare(dataDir string) (*storage.SystemStore, *auth.Manager, error) {
	return PrepareWithOptions(dataDir, storage.Options{})
}

// PrepareWithOptions is Prepare with explicit app-level SQLite settings.
func PrepareWithOptions(dataDir string, opts storage.Options) (*storage.SystemStore, *auth.Manager, error) {
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return nil, nil, fmt.Errorf("bootstrap: create data dir: %w", err)
	}
	legacy := filepath.Join(dataDir, storage.SystemFile)
	if _, err := os.Stat(legacy); err == nil {
		hasUsers, err := storage.HasTable(legacy, "users")
		if err != nil {
			return nil, nil, fmt.Errorf("bootstrap: inspect %s: %w", storage.SystemFile, err)
		}
		if !hasUsers {
			log.Printf("bootstrap: pre-auth data detected; deleting %s for a clean start", dataDir)
			if err := os.RemoveAll(dataDir); err != nil {
				return nil, nil, fmt.Errorf("bootstrap: reset data dir: %w", err)
			}
			if err := os.MkdirAll(dataDir, 0o755); err != nil {
				return nil, nil, fmt.Errorf("bootstrap: recreate data dir: %w", err)
			}
		}
	} else if !errors.Is(err, fs.ErrNotExist) {
		return nil, nil, fmt.Errorf("bootstrap: stat %s: %w", legacy, err)
	}

	system, err := storage.OpenSystemWithOptions(dataDir, opts)
	if err != nil {
		return nil, nil, err
	}
	authManager := auth.New(system)
	_ = authManager.CleanupSessions(context.Background())
	_ = authManager.CleanupInvitations(context.Background())
	return system, authManager, nil
}
