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

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/auth"
	"chronicles-decree/server/internal/publiclink"
	"chronicles-decree/server/internal/storage"
)

const (
	restorePhaseMovingOld = "moving_old"
	restorePhaseMovingNew = "moving_new"
	restorePhaseVerifying = "verifying"
	restorePhaseDone      = "done"
)

// RestoreState is the durable journal for one restore swap. MovedOld and
// MovedNew list the top-level entries that were moved so a later start can
// reverse exactly what moved.
type RestoreState struct {
	Stage    string   `json:"stage"`
	Old      string   `json:"old"`
	Phase    string   `json:"phase"`
	MovedOld []string `json:"moved_old,omitempty"`
	MovedNew []string `json:"moved_new,omitempty"`
}

// RestoreFailure records a swap whose rollback could not complete. The server
// refuses to start while the failure marker exists.
type RestoreFailure struct {
	State RestoreState `json:"state"`
	Error string       `json:"error"`
	At    int64        `json:"at"`
}

// UnmarshalJSON accepts at as unix milliseconds (current format) or an
// RFC3339 string (legacy marker form).
func (f *RestoreFailure) UnmarshalJSON(data []byte) error {
	var raw struct {
		State RestoreState    `json:"state"`
		Error string          `json:"error"`
		At    json.RawMessage `json:"at"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	f.State = raw.State
	f.Error = raw.Error
	f.At = 0
	if len(raw.At) == 0 || string(raw.At) == "null" {
		return nil
	}
	var ms int64
	if err := json.Unmarshal(raw.At, &ms); err == nil {
		f.At = ms
		return nil
	}
	var text string
	if err := json.Unmarshal(raw.At, &text); err == nil {
		if t, err := time.Parse(time.RFC3339, text); err == nil {
			f.At = t.UnixMilli()
			return nil
		}
	}
	return errors.New("invalid restore failure timestamp")
}

func restoreStatePath(dataDir string) string {
	return filepath.Join(dataDir, restoreStateName)
}

func restoreFailedPath(dataDir string) string {
	return filepath.Join(dataDir, restoreFailedName)
}

func (m *Manager) checkStageAllowed() error {
	if m.dataDir == "" {
		return internalErr(errors.New("backup: data directory is empty"))
	}
	if _, err := os.Lstat(restoreStatePath(m.dataDir)); err == nil {
		return apperr.Conflict("restore swap state is present; restart the server to finish recovery", nil)
	} else if !errors.Is(err, os.ErrNotExist) {
		return internalErr(err)
	}
	if _, err := os.Lstat(restoreFailedPath(m.dataDir)); err == nil {
		return apperr.Conflict("a previous restore failed; recover manually before staging another restore", nil)
	} else if !errors.Is(err, os.ErrNotExist) {
		return internalErr(err)
	}
	return nil
}

// StageRestore validates one backup and stages it under <dataDir>/.restore-staging
// with a pending marker. It never swaps live data; the swap runs on the next
// startup through ApplyPending.
func (m *Manager) StageRestore(ctx context.Context, name string) (PendingRestore, error) {
	if !validName(name) {
		return PendingRestore{}, errInvalidName()
	}
	if err := ctx.Err(); err != nil {
		return PendingRestore{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()

	if err := m.checkStageAllowed(); err != nil {
		return PendingRestore{}, err
	}

	src := filepath.Join(m.root, name)
	info, err := os.Stat(src)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return PendingRestore{}, errNotFound()
		}
		return PendingRestore{}, internalErr(err)
	}
	if !info.IsDir() {
		return PendingRestore{}, errNotFound()
	}
	manifest, err := readManifest(src)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return PendingRestore{}, errNotFound()
		}
		return PendingRestore{}, err
	}
	if err := validateStageFiles(src, manifest); err != nil {
		return PendingRestore{}, err
	}

	// Build the new staging tree beside the final location, validate it, then
	// replace the old staging directory and marker atomically.
	tmpStage := filepath.Join(m.dataDir, stagingTempName)
	if err := os.RemoveAll(tmpStage); err != nil {
		return PendingRestore{}, internalErr(err)
	}
	if err := copyTreeSafe(ctx, src, tmpStage); err != nil {
		_ = os.RemoveAll(tmpStage)
		return PendingRestore{}, internalErr(err)
	}
	removeSQLiteSidecars(tmpStage)
	if err := validateStageCompat(ctx, tmpStage, manifest); err != nil {
		_ = os.RemoveAll(tmpStage)
		return PendingRestore{}, err
	}
	removeSQLiteSidecars(tmpStage)

	if err := os.Remove(filepath.Join(m.dataDir, pendingName)); err != nil && !errors.Is(err, os.ErrNotExist) {
		_ = os.RemoveAll(tmpStage)
		return PendingRestore{}, internalErr(err)
	}
	stage := filepath.Join(m.dataDir, stagingName)
	if err := os.RemoveAll(stage); err != nil {
		_ = os.RemoveAll(tmpStage)
		return PendingRestore{}, internalErr(err)
	}
	if err := os.Rename(tmpStage, stage); err != nil {
		_ = os.RemoveAll(tmpStage)
		return PendingRestore{}, internalErr(err)
	}
	pending := PendingRestore{
		Source:    name,
		Staged:    stagingName,
		CreatedAt: m.clock().UTC().UnixMilli(),
	}
	if err := writePendingMarker(m.dataDir, pending); err != nil {
		_ = os.RemoveAll(stage)
		return PendingRestore{}, internalErr(err)
	}
	return pending, nil
}

// CancelRestore drops a staged restore before the startup that would apply it:
// the pending marker first, then the staging tree. It never touches live data
// and refuses while swap state from a started apply is present.
func (m *Manager) CancelRestore() error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.checkStageAllowed(); err != nil {
		return err
	}
	if err := os.Remove(filepath.Join(m.dataDir, pendingName)); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return apperr.NotFound("no staged restore")
		}
		return internalErr(err)
	}
	if err := os.RemoveAll(filepath.Join(m.dataDir, stagingName)); err != nil {
		return internalErr(err)
	}
	return nil
}

func writePendingMarker(dataDir string, pending PendingRestore) error {
	raw, err := json.MarshalIndent(pending, "", "  ")
	if err != nil {
		return err
	}
	return writeAtomic(filepath.Join(dataDir, pendingName), append(raw, '\n'))
}

// ApplyPending applies a staged restore at startup, before any storage handle
// is opened. It is a journaled state machine: a failed or interrupted swap is
// rolled back, or blocked with restore.failed.json when rollback cannot finish.
func ApplyPending(ctx context.Context, dataDir string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := checkRestoreFailure(dataDir); err != nil {
		return err
	}
	state, hasState, err := readRestoreState(dataDir)
	if err != nil {
		return err
	}
	if hasState {
		if state.Phase == restorePhaseDone {
			return cleanupRestore(dataDir, state)
		}
		if err := rollbackRestore(dataDir, &state); err != nil {
			return recordRestoreFailure(dataDir, state, fmt.Errorf("interrupted swap rollback: %w", err))
		}
		if cerr := clearRestoreState(dataDir); cerr != nil {
			// The journal still exists; a restart re-runs the idempotent
			// rollback, so the retry instruction stays actionable.
			return fmt.Errorf("restore: an interrupted swap was rolled back; restart to retry (clearing %s failed: %v)", restoreStateName, cerr)
		}
		if safeOldName(state.Old) {
			// Remove only an empty old directory: any remaining entry was not
			// journaled and must never be deleted by crash recovery.
			_ = os.Remove(filepath.Join(dataDir, state.Old))
		}
		return fmt.Errorf("restore: an interrupted swap was rolled back; restart to retry")
	}

	pending, ok, err := readPendingMarker(dataDir)
	if err != nil {
		return err
	}
	if !ok {
		return nil
	}
	stage := filepath.Join(dataDir, pending.Staged)
	manifest, err := readManifest(stage)
	if err != nil {
		return rejectStage(dataDir, err)
	}
	if err := validateStageFiles(stage, manifest); err != nil {
		return rejectStage(dataDir, err)
	}
	removeSQLiteSidecars(stage)
	if err := validateStageCompat(ctx, stage, manifest); err != nil {
		return rejectStage(dataDir, err)
	}
	removeSQLiteSidecars(stage)

	oldName := pickOldName(dataDir)
	oldDir := filepath.Join(dataDir, oldName)
	if err := os.MkdirAll(oldDir, 0o755); err != nil {
		return internalErr(err)
	}
	state = RestoreState{Stage: pending.Staged, Old: oldName, Phase: restorePhaseMovingOld}
	if err := writeRestoreState(dataDir, state); err != nil {
		_ = os.RemoveAll(oldDir)
		return fmt.Errorf("restore state: %w", err)
	}

	entries, err := os.ReadDir(dataDir)
	if err != nil {
		return failRestore(dataDir, &state, err)
	}
	for _, entry := range entries {
		name := entry.Name()
		if skipLiveEntry(name, state.Stage, state.Old) {
			continue
		}
		// Journal the move intent before renaming so a crash after the rename
		// cannot leave an unjournaled live entry in the old directory.
		state.MovedOld = append(state.MovedOld, name)
		if err := writeRestoreState(dataDir, state); err != nil {
			return failRestore(dataDir, &state, err)
		}
		if err := moveRestoreEntry(filepath.Join(dataDir, name), filepath.Join(oldDir, name)); err != nil {
			return failRestore(dataDir, &state, fmt.Errorf("stage live %s: %w", name, err))
		}
	}

	state.Phase = restorePhaseMovingNew
	if err := writeRestoreState(dataDir, state); err != nil {
		return failRestore(dataDir, &state, err)
	}
	stagedEntries, err := os.ReadDir(stage)
	if err != nil {
		return failRestore(dataDir, &state, err)
	}
	for _, entry := range stagedEntries {
		name := entry.Name()
		if name == manifestName || skipLiveEntry(name, state.Stage, state.Old) {
			continue
		}
		// Journal the move intent before renaming (see the moving_old loop).
		state.MovedNew = append(state.MovedNew, name)
		if err := writeRestoreState(dataDir, state); err != nil {
			return failRestore(dataDir, &state, err)
		}
		if err := moveRestoreEntry(filepath.Join(stage, name), filepath.Join(dataDir, name)); err != nil {
			return failRestore(dataDir, &state, fmt.Errorf("apply restore %s: %w", name, err))
		}
	}

	state.Phase = restorePhaseVerifying
	if err := writeRestoreState(dataDir, state); err != nil {
		return failRestore(dataDir, &state, err)
	}
	if err := verifyRestored(ctx, dataDir, manifest); err != nil {
		return failRestore(dataDir, &state, fmt.Errorf("verify restored data: %w", err))
	}
	if err := endRestoredSessions(ctx, dataDir); err != nil {
		return failRestore(dataDir, &state, fmt.Errorf("end restored sessions: %w", err))
	}
	state.Phase = restorePhaseDone
	if err := writeRestoreState(dataDir, state); err != nil {
		return failRestore(dataDir, &state, err)
	}
	return cleanupRestore(dataDir, state)
}

// LiveDataIntact reports whether a failed ApplyPending left the data it found
// in place: the staged files were refused, or the swap was rolled back.
func LiveDataIntact(dataDir string) bool {
	for _, path := range []string{restoreStatePath(dataDir), restoreFailedPath(dataDir)} {
		if _, err := os.Lstat(path); !errors.Is(err, os.ErrNotExist) {
			return false
		}
	}
	return true
}

func endRestoredSessions(ctx context.Context, dataDir string) error {
	db, err := storage.Open(ctx, filepath.Join(dataDir, systemFile), storage.System)
	if err != nil {
		return err
	}
	return errors.Join(auth.EndRestoredSessions(ctx, db, time.Now()), publiclink.RevokeRestored(ctx, db), db.Close())
}

// rejectPathRemove removes one path for cleanup, recording real failures (a
// missing path is fine: cleanup is idempotent) into failures.
func rejectPathRemove(path string, failures *[]string) {
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		*failures = append(*failures, fmt.Sprintf("remove %s: %v", path, err))
	}
}

// rejectPathRemoveAll removes one path tree for cleanup, recording real
// failures (a missing path is fine: cleanup is idempotent) into failures.
func rejectPathRemoveAll(path string, failures *[]string) {
	if err := os.RemoveAll(path); err != nil {
		*failures = append(*failures, fmt.Sprintf("remove %s: %v", path, err))
	}
}

// joinCleanupFailures wraps cause with the recorded cleanup failures, or
// returns cause unchanged when cleanup fully succeeded.
func joinCleanupFailures(cause error, failures []string) error {
	if len(failures) == 0 {
		return cause
	}
	return fmt.Errorf("%w (cleanup failed: %s)", cause, strings.Join(failures, "; "))
}

func rejectStage(dataDir string, cause error) error {
	var failures []string
	rejectPathRemove(filepath.Join(dataDir, pendingName), &failures)
	rejectPathRemoveAll(filepath.Join(dataDir, stagingName), &failures)
	rejectPathRemoveAll(filepath.Join(dataDir, stagingTempName), &failures)
	return joinCleanupFailures(fmt.Errorf("staged restore rejected: %w", cause), failures)
}

func verifyRestored(ctx context.Context, dataDir string, manifest Manifest) error {
	for _, entry := range manifest.Files {
		p, err := joinUnder(dataDir, entry.Path)
		if err != nil {
			return validationErr("restored path is invalid", err)
		}
		info, err := os.Lstat(p)
		if err != nil {
			return fmt.Errorf("%s: %w", entry.Path, err)
		}
		if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
			return fmt.Errorf("%s is not a regular file", entry.Path)
		}
		if info.Size() != entry.Size {
			return fmt.Errorf("%s size mismatch", entry.Path)
		}
		_, sum, err := hashFile(p)
		if err != nil {
			return err
		}
		if !strings.EqualFold(sum, entry.SHA256) {
			return fmt.Errorf("%s checksum mismatch", entry.Path)
		}
	}
	if err := validateStageCompat(ctx, dataDir, manifest); err != nil {
		return err
	}
	removeManifestSidecars(dataDir, manifest)
	return nil
}

func pickOldName(dataDir string) string {
	base := fmt.Sprintf("%s%d", oldPrefix, time.Now().UnixNano())
	name := base
	for i := 2; ; i++ {
		if _, err := os.Lstat(filepath.Join(dataDir, name)); errors.Is(err, os.ErrNotExist) {
			return name
		}
		name = fmt.Sprintf("%s-%d", base, i)
	}
}

// failRestore attempts a verified rollback of a failed swap. A successful
// rollback keeps the pending marker so the restore can be retried; a failed
// rollback writes the failure marker and blocks subsequent starts.
func failRestore(dataDir string, state *RestoreState, cause error) error {
	rollbackErr := rollbackRestore(dataDir, state)
	if rollbackErr != nil {
		return recordRestoreFailure(dataDir, *state, fmt.Errorf("%s; rollback: %w", cause.Error(), rollbackErr))
	}
	if cerr := clearRestoreState(dataDir); cerr != nil {
		// The journal still exists; a restart re-runs the idempotent rollback
		// and then reports the same retry instruction.
		return fmt.Errorf("restore failed and was rolled back: %v; restart to retry (clearing %s failed: %v)",
			cause, restoreStateName, cerr)
	}
	if safeOldName(state.Old) {
		// Remove only an empty old directory; never delete unjournaled data.
		_ = os.Remove(filepath.Join(dataDir, state.Old))
	}
	return fmt.Errorf("restore failed and was rolled back: %v; restart to retry", cause)
}

func recordRestoreFailure(dataDir string, state RestoreState, cause error) error {
	failure := RestoreFailure{
		State: state,
		Error: cause.Error(),
		At:    time.Now().UTC().UnixMilli(),
	}
	writeErr := writeRestoreFailure(dataDir, failure)
	oldPath := filepath.Join(dataDir, filepath.Base(state.Old))
	stagePath := filepath.Join(dataDir, filepath.Base(state.Stage))
	failedPath := restoreFailedPath(dataDir)
	msg := fmt.Errorf(
		"restore failed and could not be rolled back: %v; data may be split between %s and %s; recover manually, then remove %s",
		cause, oldPath, stagePath, failedPath)
	if writeErr != nil {
		return fmt.Errorf("%w (writing %s failed: %v)", msg, restoreFailedName, writeErr)
	}
	return msg
}

// rollbackRestore reverses the journaled moves. It is idempotent: an entry
// whose source is gone but whose destination exists counts as done.
func rollbackRestore(dataDir string, state *RestoreState) error {
	stage := filepath.Join(dataDir, filepath.Base(state.Stage))
	old := filepath.Join(dataDir, filepath.Base(state.Old))
	var failures []string

	// Adopt any entry already moved into the old directory but absent from the
	// journal (for example an older binary crash after rename before journal).
	adoptOrphanedOld(dataDir, state)

	remainingNew := make([]string, 0, len(state.MovedNew))
	for i := len(state.MovedNew) - 1; i >= 0; i-- {
		name := state.MovedNew[i]
		if !safeDirName(name) {
			failures = append(failures, "new "+name+": invalid journal entry")
			remainingNew = append(remainingNew, name)
			continue
		}
		if err := moveRestoreEntry(filepath.Join(dataDir, name), filepath.Join(stage, name)); err != nil {
			failures = append(failures, "new "+name+": "+err.Error())
			remainingNew = append(remainingNew, name)
		}
	}
	for i, j := 0, len(remainingNew)-1; i < j; i, j = i+1, j-1 {
		remainingNew[i], remainingNew[j] = remainingNew[j], remainingNew[i]
	}
	state.MovedNew = remainingNew

	remainingOld := make([]string, 0, len(state.MovedOld))
	for i := len(state.MovedOld) - 1; i >= 0; i-- {
		name := state.MovedOld[i]
		if !safeDirName(name) {
			failures = append(failures, "old "+name+": invalid journal entry")
			remainingOld = append(remainingOld, name)
			continue
		}
		if err := moveRestoreEntry(filepath.Join(old, name), filepath.Join(dataDir, name)); err != nil {
			failures = append(failures, "old "+name+": "+err.Error())
			remainingOld = append(remainingOld, name)
		}
	}
	for i, j := 0, len(remainingOld)-1; i < j; i, j = i+1, j-1 {
		remainingOld[i], remainingOld[j] = remainingOld[j], remainingOld[i]
	}
	state.MovedOld = remainingOld
	if werr := writeRestoreState(dataDir, *state); werr != nil {
		failures = append(failures, fmt.Sprintf("journal rewrite: %v", werr))
	}
	if len(failures) > 0 {
		return errors.New(strings.Join(failures, "; "))
	}
	return nil
}

// adoptOrphanedOld appends safe entries present in the old directory but not
// in MovedOld to the journal so rollback restores them instead of deleting
// them. Entries already journaled keep their recorded reverse order.
func adoptOrphanedOld(dataDir string, state *RestoreState) {
	old := filepath.Join(dataDir, filepath.Base(state.Old))
	entries, err := os.ReadDir(old)
	if err != nil {
		return
	}
	journaled := make(map[string]bool, len(state.MovedOld))
	for _, name := range state.MovedOld {
		journaled[name] = true
	}
	for _, entry := range entries {
		name := entry.Name()
		if journaled[name] || !safeDirName(name) || skipLiveEntry(name, state.Stage, state.Old) {
			continue
		}
		state.MovedOld = append(state.MovedOld, name)
		journaled[name] = true
	}
}

// moveRestoreEntry renames one entry and verifies both sides. A missing
// source with an existing destination counts as already moved.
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

// cleanupRestore removes the pending/stage/old/temp leftovers of a completed
// or done-journaled restore. Missing paths are fine (idempotent); real removal
// failures are aggregated into the returned error so the caller never reports
// a successful restore over a degraded filesystem.
func cleanupRestore(dataDir string, state RestoreState) error {
	var failures []string
	rejectPathRemove(filepath.Join(dataDir, pendingName), &failures)
	if cerr := clearRestoreState(dataDir); cerr != nil {
		failures = append(failures, fmt.Sprintf("clear %s: %v", restoreStateName, cerr))
	}
	if state.Stage == stagingName {
		rejectPathRemoveAll(filepath.Join(dataDir, state.Stage), &failures)
	}
	if safeOldName(state.Old) {
		rejectPathRemoveAll(filepath.Join(dataDir, state.Old), &failures)
	}
	rejectPathRemoveAll(filepath.Join(dataDir, stagingTempName), &failures)
	if len(failures) > 0 {
		return errors.New(strings.Join(failures, "; "))
	}
	return nil
}

func readRestoreState(dataDir string) (RestoreState, bool, error) {
	raw, err := os.ReadFile(restoreStatePath(dataDir))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return RestoreState{}, false, nil
		}
		return RestoreState{}, false, internalErr(err)
	}
	var state RestoreState
	if err := json.Unmarshal(raw, &state); err != nil {
		return RestoreState{}, false, fmt.Errorf("restore state: decode %s: %w", restoreStateName, err)
	}
	if !safeDirName(state.Stage) || state.Stage != stagingName {
		return RestoreState{}, false, fmt.Errorf("restore state: %s has an invalid staged directory", restoreStateName)
	}
	if !safeOldName(state.Old) {
		return RestoreState{}, false, fmt.Errorf("restore state: %s has an invalid old directory", restoreStateName)
	}
	for _, name := range state.MovedNew {
		if !safeDirName(name) || skipLiveEntry(name, state.Stage, state.Old) {
			return RestoreState{}, false, fmt.Errorf("restore state: %s has an invalid new journal entry %q", restoreStateName, name)
		}
	}
	for _, name := range state.MovedOld {
		if !safeDirName(name) || skipLiveEntry(name, state.Stage, state.Old) {
			return RestoreState{}, false, fmt.Errorf("restore state: %s has an invalid old journal entry %q", restoreStateName, name)
		}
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
	path := restoreFailedPath(dataDir)
	raw, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return internalErr(err)
	}
	var failure RestoreFailure
	if err := json.Unmarshal(raw, &failure); err != nil {
		return fmt.Errorf("restore: previous restore failed; %s is unreadable: %w", restoreFailedName, err)
	}
	old := filepath.Join(dataDir, filepath.Base(failure.State.Old))
	stage := filepath.Join(dataDir, filepath.Base(failure.State.Stage))
	at := "unknown time"
	if failure.At > 0 {
		at = time.UnixMilli(failure.At).UTC().Format(time.RFC3339)
	}
	return fmt.Errorf(
		"restore: previous restore failed at %s: %s; data may be split between %s and %s; recover manually, then remove %s",
		at, failure.Error, old, stage, path)
}

// writeAtomic writes one small marker through a temp file and rename.
func writeAtomic(path string, data []byte) error {
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		// Windows does not replace an existing target with Rename.
		if removeErr := os.Remove(path); removeErr != nil && !errors.Is(removeErr, os.ErrNotExist) {
			_ = os.Remove(tmp)
			return err
		}
		if retryErr := os.Rename(tmp, path); retryErr != nil {
			_ = os.Remove(tmp)
			return retryErr
		}
	}
	return nil
}
