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

// Options are the bootstrap inputs.
//
// ResetPreAuth is the development-only escape hatch for pre-auth data: a
// system DB without a users table has no migration path, so the historical
// behavior deletes the data directory. With ResetPreAuth false, startup
// refuses to continue instead of deleting anything.
type Options struct {
	Storage      storage.Options
	ResetPreAuth bool
}

// Prepare returns the global system store and auth manager. It keeps the
// historical development default (reset pre-auth data on) for tests and
// embedded callers; the server passes app.debug.reset_pre_auth explicitly.
func Prepare(dataDir string) (*storage.SystemStore, *auth.Manager, error) {
	return PrepareWithOptions(dataDir, Options{ResetPreAuth: true})
}

// PrepareWithOptions is Prepare with explicit bootstrap and SQLite settings.
func PrepareWithOptions(dataDir string, opts Options) (*storage.SystemStore, *auth.Manager, error) {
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
			if !opts.ResetPreAuth {
				return nil, nil, fmt.Errorf(
					"bootstrap: pre-auth data detected in %s but app.debug.reset_pre_auth is disabled; "+
						"move the directory aside or remove it manually (there is no migration path for pre-auth data)",
					dataDir)
			}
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

	system, err := storage.OpenSystemWithOptions(dataDir, opts.Storage)
	if err != nil {
		return nil, nil, err
	}
	authManager := auth.New(system)
	_ = authManager.CleanupSessions(context.Background())
	_ = authManager.CleanupInvitations(context.Background())
	return system, authManager, nil
}
