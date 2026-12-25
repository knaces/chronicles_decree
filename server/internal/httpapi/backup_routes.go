package httpapi

import (
	"errors"
	"net/http"
	"strconv"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/auth"
	"chronicles-decree/server/internal/backup"
)

// RegisterBackupRoutes registers the W6 admin backup and staged-restore
// routes. Admin restore stages only; the live swap runs at the next startup.
func RegisterBackupRoutes(reg *Registry, deps Deps) {
	h := &handlers{deps: deps}

	Register[NoRequest, BackupsResponse](reg, http.MethodGet, "/admin/backups",
		"List valid backups, newest first", AccessAdmin, h.listBackups)

	Register[Empty, BackupResponse](reg, http.MethodPost, "/admin/backups",
		"Create a new data backup snapshot", AccessAdmin, h.createBackup)

	// /admin/backups/pending must be registered before /admin/backups/{name}
	// so the literal segment wins for GET.
	Register[NoRequest, PendingBackupResponse](reg, http.MethodGet, "/admin/backups/pending",
		"Read the staged restore pending marker", AccessAdmin, h.getPendingBackup)

	// Like pending, the literal segment wins over a backup name.
	Register[NoRequest, backup.DatabaseSummary](reg, http.MethodGet, "/admin/backups/databases",
		"Live database sizes; check=true adds an integrity check", AccessAdmin, h.getDatabases)

	Register[NoRequest, BackupDetailResponse](reg, http.MethodGet, "/admin/backups/{name}",
		"Get one backup summary and manifest", AccessAdmin, h.getBackup)

	Register[Empty, Empty](reg, http.MethodDelete, "/admin/backups/pending",
		"Cancel the staged restore", AccessAdmin, h.cancelBackupRestore)

	Register[Empty, AdminOpsAcceptedResponse](reg, http.MethodPost, "/admin/backups/pending/apply",
		"Apply the staged restore now: the server reloads itself and everyone signs in again", AccessAdmin, h.applyBackupRestore)

	Register[Empty, Empty](reg, http.MethodDelete, "/admin/backups/{name}",
		"Delete one backup directory", AccessAdmin, h.deleteBackup)

	Register[Empty, RestoreStagedResponse](reg, http.MethodPost, "/admin/backups/{name}/restore",
		"Stage a backup restore to apply on the next server start", AccessAdmin, h.stageBackupRestore)
}

func (h *handlers) listBackups(c *Call, _ NoRequest) (BackupsResponse, error) {
	if h.deps.Backup == nil {
		return BackupsResponse{}, apperr.Internal(errors.New("httpapi: backup manager is not configured"))
	}
	backups, err := h.deps.Backup.List()
	if err != nil {
		return BackupsResponse{}, mapBackupError(err)
	}
	if backups == nil {
		backups = []backup.Backup{}
	}
	return BackupsResponse{Backups: backups}, nil
}

func (h *handlers) createBackup(c *Call, _ Empty) (BackupResponse, error) {
	if h.deps.Backup == nil {
		return BackupResponse{}, apperr.Internal(errors.New("httpapi: backup manager is not configured"))
	}
	created, err := h.deps.Backup.Create(c.Context)
	if err != nil {
		return BackupResponse{}, mapBackupError(err)
	}
	h.recordAdminAudit(c, auth.AuditEventBackupCreated, map[string]any{
		"name":  created.Name,
		"files": created.Files,
		"bytes": created.Bytes,
	})
	return BackupResponse{Backup: created}, nil
}

func (h *handlers) getPendingBackup(c *Call, _ NoRequest) (PendingBackupResponse, error) {
	if h.deps.Backup == nil {
		return PendingBackupResponse{}, apperr.Internal(errors.New("httpapi: backup manager is not configured"))
	}
	pending, ok, err := h.deps.Backup.Pending()
	if err != nil {
		return PendingBackupResponse{}, mapBackupError(err)
	}
	if !ok {
		return PendingBackupResponse{Pending: false}, nil
	}
	return PendingBackupResponse{Pending: true, Restore: &pending}, nil
}

func (h *handlers) getDatabases(c *Call, _ NoRequest) (backup.DatabaseSummary, error) {
	if h.deps.Backup == nil {
		return backup.DatabaseSummary{}, apperr.Internal(errors.New("httpapi: backup manager is not configured"))
	}
	check := false
	if raw := c.Request.URL.Query().Get("check"); raw != "" {
		var err error
		if check, err = strconv.ParseBool(raw); err != nil {
			return backup.DatabaseSummary{}, apperr.Validation("invalid check", "check must be true or false")
		}
	}
	summary, err := h.deps.Backup.Databases(c.Context, check)
	if err != nil {
		return backup.DatabaseSummary{}, mapBackupError(err)
	}
	return summary, nil
}

func (h *handlers) getBackup(c *Call, _ NoRequest) (BackupDetailResponse, error) {
	if h.deps.Backup == nil {
		return BackupDetailResponse{}, apperr.Internal(errors.New("httpapi: backup manager is not configured"))
	}
	summary, manifest, err := h.deps.Backup.Get(c.Params["name"])
	if err != nil {
		return BackupDetailResponse{}, mapBackupError(err)
	}
	return BackupDetailResponse{Backup: summary, Manifest: manifest}, nil
}

func (h *handlers) deleteBackup(c *Call, _ Empty) (Empty, error) {
	if h.deps.Backup == nil {
		return Empty{}, apperr.Internal(errors.New("httpapi: backup manager is not configured"))
	}
	if err := h.deps.Backup.Delete(c.Params["name"]); err != nil {
		return Empty{}, mapBackupError(err)
	}
	h.recordAdminAudit(c, auth.AuditEventBackupDeleted, map[string]any{
		"name": c.Params["name"],
	})
	return Empty{}, nil
}

func (h *handlers) stageBackupRestore(c *Call, _ Empty) (RestoreStagedResponse, error) {
	if h.deps.Backup == nil {
		return RestoreStagedResponse{}, apperr.Internal(errors.New("httpapi: backup manager is not configured"))
	}
	pending, err := h.deps.Backup.StageRestore(c.Context, c.Params["name"])
	if err != nil {
		return RestoreStagedResponse{}, mapBackupError(err)
	}
	if h.deps.SysControl != nil {
		h.deps.SysControl.MarkRestartRequired("restore_pending")
	}
	h.recordAdminAudit(c, auth.AuditEventRestoreStaged, map[string]any{
		"name":   c.Params["name"],
		"source": pending.Source,
	})
	return RestoreStagedResponse{Pending: pending, RestartRequired: true}, nil
}

func (h *handlers) cancelBackupRestore(c *Call, _ Empty) (Empty, error) {
	if h.deps.Backup == nil {
		return Empty{}, apperr.Internal(errors.New("httpapi: backup manager is not configured"))
	}
	if err := h.deps.Backup.CancelRestore(); err != nil {
		return Empty{}, mapBackupError(err)
	}
	if h.deps.SysControl != nil {
		h.deps.SysControl.ClearRestartRequired("restore_pending")
	}
	h.recordAdminAudit(c, auth.AuditEventRestoreCancelled, nil)
	return Empty{}, nil
}

// applyBackupRestore reloads the server in place. The restore swaps every
// database, so it runs where a start applies it: with all of them closed.
func (h *handlers) applyBackupRestore(c *Call, _ Empty) (AdminOpsAcceptedResponse, error) {
	if h.deps.Backup == nil || h.deps.SysControl == nil {
		return AdminOpsAcceptedResponse{}, apperr.Internal(errors.New("httpapi: backup manager is not configured"))
	}
	pending, ok, err := h.deps.Backup.Pending()
	if err != nil {
		return AdminOpsAcceptedResponse{}, mapBackupError(err)
	}
	if !ok {
		return AdminOpsAcceptedResponse{}, apperr.Conflict("no restore is staged", nil)
	}
	h.recordAdminAudit(c, auth.AuditEventRestartRequested, map[string]any{"reason": "apply_restore", "source": pending.Source})
	h.deps.SysControl.RequestRestart()
	return AdminOpsAcceptedResponse{Accepted: true}, nil
}

func mapBackupError(err error) error {
	if err == nil {
		return nil
	}
	if _, ok := apperr.From(err); ok {
		return err
	}
	switch {
	case errors.Is(err, backup.ErrInvalidName):
		return apperr.Validation("invalid backup name", "")
	case errors.Is(err, backup.ErrNotFound):
		return apperr.NotFound("backup not found")
	default:
		return apperr.Internal(err)
	}
}
