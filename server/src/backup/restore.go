// Restore swap state machine. The live data directory cannot be swapped in
// one rename because `backups/` (and operator files) must stay in place, so
// the swap is a sequence of renames. Every step is journaled and verified:
// a crash or a failed rename leaves a durable state/failure marker instead
// of a silently mixed data directory.
package backup

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"chronicles-decree/server/src/storage"
)

const (
	restoreStateName  = "restore.state.json"
	restoreFailedName = "restore.failed.json"

	restorePhaseMovingOld = "moving_old"
	restorePhaseMovingNew = "moving_new"
	restorePhaseVerifying = "verifying"
	restorePhaseDone      = "done"
)

// RestoreState is the durable journal for one swap. `Moved*` lists are the
// entries known to be in the old/stage directories, so a later start can
// reverse exactly what moved.
type RestoreState struct {
	Stage    string   `json:"stage"`
	Old      string   `json:"old"`
	Phase    string   `json:"phase"`
	MovedOld []string `json:"moved_old,omitempty"`
	MovedNew []string `json:"moved_new,omitempty"`
}

// RestoreFailure records a swap whose rollback could not be completed. The
// server refuses to start while it exists so the operator can recover the
// split directories deliberately.
type RestoreFailure struct {
	State RestoreState `json:"state"`
	Error string       `json:"error"`
	At    string       `json:"at"`
}

func restoreStatePath(dataDir string) string {
	return filepath.Join(dataDir, restoreStateName)
}

func restoreFailedPath(dataDir string) string {
	return filepath.Join(dataDir, restoreFailedName)
}

// applyPending implements ApplyPending (see backup.go for the public box).
func applyPending(dataDir string) error {
	if err := checkRestoreFailure(dataDir); err != nil {
		return err
	}
	state, hasState, err := readRestoreState(dataDir)
	if err != nil {
		return fmt.Errorf("restore state: %w", err)
	}
	if hasState {
		if state.Phase == restorePhaseDone {
			// The swap completed but cleanup was interrupted; finish it.
			cleanupRestore(dataDir, state)
			return nil
		}
		if err := rollbackRestore(dataDir, state); err != nil {
			return failRestore(dataDir, state, fmt.Errorf("interrupted swap rollback: %w", err))
		}
		_ = clearRestoreState(dataDir)
		if safeRestoreDir(state.Old) {
			_ = os.RemoveAll(filepath.Join(dataDir, state.Old))
		}
		return fmt.Errorf("restore: an interrupted swap was rolled back; restart to retry")
	}

	marker := filepath.Join(dataDir, pendingName)
	raw, err := os.ReadFile(marker)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	var pending PendingRestore
	if err := json.Unmarshal(raw, &pending); err != nil {
		return fmt.Errorf("restore marker: %w", err)
	}
	stageName := filepath.Base(strings.TrimSpace(pending.Staged))
	if !safeRestoreDir(stageName) {
		return fmt.Errorf("restore marker: invalid staged directory")
	}
	stage := filepath.Join(dataDir, stageName)
	if _, err := storage.ReadBackupManifest(stage); err != nil {
		return fmt.Errorf("staged restore: %w", err)
	}
	if err := validateData(context.Background(), stage); err != nil {
		return fmt.Errorf("staged restore: %w", err)
	}
	removeSQLiteSidecars(stage)

	oldName := fmt.Sprintf("%s%d", oldPrefix, time.Now().UnixNano())
	oldDir := filepath.Join(dataDir, oldName)
	if err := os.MkdirAll(oldDir, 0o755); err != nil {
		return err
	}
	state = RestoreState{Stage: stageName, Old: oldName, Phase: restorePhaseMovingOld}
	if err := writeRestoreState(dataDir, state); err != nil {
		return fmt.Errorf("restore state: %w", err)
	}

	entries, err := os.ReadDir(dataDir)
	if err != nil {
		return failRestore(dataDir, state, err)
	}
	for _, entry := range entries {
		name := entry.Name()
		if skipRestoreEntry(name, stageName, oldName) {
			continue
		}
		if err := moveRestoreEntry(filepath.Join(dataDir, name), filepath.Join(oldDir, name)); err != nil {
			return failRestore(dataDir, state, fmt.Errorf("stage live %s: %w", name, err))
		}
		state.MovedOld = append(state.MovedOld, name)
		if err := writeRestoreState(dataDir, state); err != nil {
			return failRestore(dataDir, state, err)
		}
	}

	state.Phase = restorePhaseMovingNew
	if err := writeRestoreState(dataDir, state); err != nil {
		return failRestore(dataDir, state, err)
	}
	stagedEntries, err := os.ReadDir(stage)
	if err != nil {
		return failRestore(dataDir, state, err)
	}
	for _, entry := range stagedEntries {
		name := entry.Name()
		if name == "manifest.json" || skipRestoreEntry(name, stageName, oldName) {
			continue
		}
		if err := moveRestoreEntry(filepath.Join(stage, name), filepath.Join(dataDir, name)); err != nil {
			return failRestore(dataDir, state, fmt.Errorf("apply restore %s: %w", name, err))
		}
		state.MovedNew = append(state.MovedNew, name)
		if err := writeRestoreState(dataDir, state); err != nil {
			return failRestore(dataDir, state, err)
		}
	}

	state.Phase = restorePhaseVerifying
	if err := writeRestoreState(dataDir, state); err != nil {
		return failRestore(dataDir, state, err)
	}
	if _, err := os.Stat(filepath.Join(dataDir, storage.SystemFile)); err != nil {
		return failRestore(dataDir, state, fmt.Errorf("restored data has no %s: %w", storage.SystemFile, err))
	}
	state.Phase = restorePhaseDone
	if err := writeRestoreState(dataDir, state); err != nil {
		return failRestore(dataDir, state, err)
	}
	cleanupRestore(dataDir, state)
	return nil
}

// failRestore attempts a verified rollback. A successful rollback keeps the
// pending marker so the restore can be retried; a failed one writes the
// failure marker and refuses the next start.
func failRestore(dataDir string, state RestoreState, cause error) error {
	rollbackErr := rollbackRestore(dataDir, state)
	if rollbackErr != nil {
		failure := RestoreFailure{
			State: state,
			Error: cause.Error() + "; rollback: " + rollbackErr.Error(),
			At:    time.Now().UTC().Format(time.RFC3339),
		}
		_ = writeRestoreFailure(dataDir, failure)
		return fmt.Errorf(
			"restore failed and could not be rolled back: %v; data may be split between %s and %s; recover manually, then remove %s",
			cause, filepath.Join(dataDir, filepath.Base(state.Old)), filepath.Join(dataDir, filepath.Base(state.Stage)), restoreFailedPath(dataDir))
	}
	_ = clearRestoreState(dataDir)
	if safeRestoreDir(state.Old) {
		_ = os.RemoveAll(filepath.Join(dataDir, state.Old))
	}
	return fmt.Errorf("restore failed and was rolled back: %v; restart to retry", cause)
}

// rollbackRestore reverses the journaled moves. It is idempotent: an entry
// whose source is gone but whose destination exists counts as done.
func rollbackRestore(dataDir string, state RestoreState) error {
	stage := filepath.Join(dataDir, filepath.Base(state.Stage))
	old := filepath.Join(dataDir, filepath.Base(state.Old))
	var failures []string

	remainingNew := make([]string, 0, len(state.MovedNew))
	for _, name := range state.MovedNew {
		if err := moveRestoreEntry(filepath.Join(dataDir, name), filepath.Join(stage, name)); err != nil {
			failures = append(failures, "new "+name+": "+err.Error())
			remainingNew = append(remainingNew, name)
		}
	}
	state.MovedNew = remainingNew
	remainingOld := make([]string, 0, len(state.MovedOld))
	for _, name := range state.MovedOld {
		if err := moveRestoreEntry(filepath.Join(old, name), filepath.Join(dataDir, name)); err != nil {
			failures = append(failures, "old "+name+": "+err.Error())
			remainingOld = append(remainingOld, name)
		}
	}
	state.MovedOld = remainingOld
	_ = writeRestoreState(dataDir, state)
	if len(failures) > 0 {
		return errors.New(strings.Join(failures, "; "))
	}
	return nil
}

// moveRestoreEntry renames one entry and verifies both sides. A missing
// source with an existing destination is treated as already moved.
func moveRestoreEntry(src, dst string) error {
	if _, err := os.Stat(dst); err == nil {
		if _, srcErr := os.Stat(src); srcErr == nil {
			return fmt.Errorf("both %s and %s exist", src, dst)
		} else if !errors.Is(srcErr, os.ErrNotExist) {
			return srcErr
		}
		return nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if _, err := os.Stat(src); err != nil {
		return err
	}
	if err := os.Rename(src, dst); err != nil {
		return err
	}
	if _, err := os.Stat(dst); err != nil {
		return fmt.Errorf("target missing after rename: %w", err)
	}
	if _, err := os.Stat(src); err == nil {
		return fmt.Errorf("source still exists after rename")
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

func cleanupRestore(dataDir string, state RestoreState) {
	_ = os.Remove(filepath.Join(dataDir, pendingName))
	_ = clearRestoreState(dataDir)
	if safeRestoreDir(state.Stage) {
		_ = os.RemoveAll(filepath.Join(dataDir, state.Stage))
	}
	if safeRestoreDir(state.Old) {
		_ = os.RemoveAll(filepath.Join(dataDir, state.Old))
	}
}

func skipRestoreEntry(name, stageName, oldName string) bool {
	switch name {
	case backupsDirName, pendingName, stagingName, restoreStateName, restoreFailedName, oldName, stageName:
		return true
	}
	return strings.HasPrefix(name, oldPrefix)
}

// safeRestoreDir rejects path-like generated directory names.
func safeRestoreDir(name string) bool {
	return name != "" && name != "." && name != ".." && filepath.Base(name) == name
}

func readRestoreState(dataDir string) (RestoreState, bool, error) {
	raw, err := os.ReadFile(restoreStatePath(dataDir))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return RestoreState{}, false, nil
		}
		return RestoreState{}, false, err
	}
	var state RestoreState
	if err := json.Unmarshal(raw, &state); err != nil {
		return RestoreState{}, false, fmt.Errorf("decode %s: %w", restoreStatePath(dataDir), err)
	}
	if !safeRestoreDir(state.Stage) || !safeRestoreDir(state.Old) {
		return RestoreState{}, false, fmt.Errorf("invalid restore state directories")
	}
	return state, true, nil
}

func writeRestoreState(dataDir string, state RestoreState) error {
	raw, err := json.MarshalIndent(state, "", "  ")
	if err != nil {
		return err
	}
	return writeAtomic(restoreStatePath(dataDir), append(raw, '\n'))
}

func clearRestoreState(dataDir string) error {
	err := os.Remove(restoreStatePath(dataDir))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

func writeRestoreFailure(dataDir string, failure RestoreFailure) error {
	raw, err := json.MarshalIndent(failure, "", "  ")
	if err != nil {
		return err
	}
	return writeAtomic(restoreFailedPath(dataDir), append(raw, '\n'))
}

func checkRestoreFailure(dataDir string) error {
	raw, err := os.ReadFile(restoreFailedPath(dataDir))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	var failure RestoreFailure
	if err := json.Unmarshal(raw, &failure); err != nil {
		return fmt.Errorf("restore: %s is unreadable: %w", restoreFailedPath(dataDir), err)
	}
	old := filepath.Join(dataDir, filepath.Base(failure.State.Old))
	stage := filepath.Join(dataDir, filepath.Base(failure.State.Stage))
	return fmt.Errorf(
		"restore: a previous restore failed at %s: %s; data may be split between %s and %s; recover manually, then remove %s",
		failure.At, failure.Error, old, stage, restoreFailedPath(dataDir))
}

// writeAtomic writes one small marker through a temp file and rename.
func writeAtomic(path string, data []byte) error {
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		// Windows does not replace an existing target with Rename.
		_ = os.Remove(path)
		if retry := os.Rename(tmp, path); retry != nil {
			_ = os.Remove(tmp)
			return retry
		}
	}
	return nil
}
