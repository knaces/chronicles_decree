package httpapi

import "chronicles-decree/server/internal/backup"

// BackupsResponse is GET /admin/backups.
type BackupsResponse struct {
	Backups []backup.Backup `json:"backups"`
}

// BackupResponse is POST /admin/backups.
type BackupResponse struct {
	Backup backup.Backup `json:"backup"`
}

// BackupDetailResponse is GET /admin/backups/{name}.
type BackupDetailResponse struct {
	Backup   backup.Backup   `json:"backup"`
	Manifest backup.Manifest `json:"manifest"`
}

// PendingBackupResponse is GET /admin/backups/pending.
type PendingBackupResponse struct {
	Pending bool                   `json:"pending"`
	Restore *backup.PendingRestore `json:"restore,omitempty"`
}

// RestoreStagedResponse is POST /admin/backups/{name}/restore.
type RestoreStagedResponse struct {
	Pending         backup.PendingRestore `json:"pending"`
	RestartRequired bool                  `json:"restart_required"`
}
