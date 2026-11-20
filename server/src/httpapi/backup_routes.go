package httpapi

import (
	"fmt"
	"net/http"
)

// mountBackupRoutes registers admin-only data backup routes.
func mountBackupRoutes(mux *http.ServeMux, h *globalHandlers) {
	mux.HandleFunc("GET /system/backups", h.adminOnly(h.listBackups))
	mux.HandleFunc("POST /system/backups", h.adminOnly(h.createBackup))
	mux.HandleFunc("GET /system/backups/pending", h.adminOnly(h.getPendingRestore))
	mux.HandleFunc("GET /system/backups/{name}", h.adminOnly(h.getBackup))
	mux.HandleFunc("GET /system/backups/{name}/download", h.adminOnly(h.downloadBackup))
	mux.HandleFunc("DELETE /system/backups/{name}", h.adminOnly(h.deleteBackup))
	mux.HandleFunc("POST /system/backups/{name}/restore", h.adminOnly(h.restoreBackup))
}

func (h *globalHandlers) listBackups(w http.ResponseWriter, r *http.Request) {
	if h.deps.Backups == nil {
		writeJSON(w, http.StatusServiceUnavailable, errorBody{Error: "backup manager unavailable"})
		return
	}
	backups, err := h.deps.Backups.List()
	if handleErr(w, err) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"backups": backups})
}

func (h *globalHandlers) createBackup(w http.ResponseWriter, r *http.Request) {
	if h.deps.Backups == nil {
		writeJSON(w, http.StatusServiceUnavailable, errorBody{Error: "backup manager unavailable"})
		return
	}
	created, err := h.deps.Backups.Create(r.Context())
	if handleErr(w, err) {
		return
	}
	writeJSON(w, http.StatusCreated, created)
}

func (h *globalHandlers) getBackup(w http.ResponseWriter, r *http.Request) {
	if h.deps.Backups == nil {
		writeJSON(w, http.StatusServiceUnavailable, errorBody{Error: "backup manager unavailable"})
		return
	}
	summary, manifest, err := h.deps.Backups.Get(r.PathValue("name"))
	if handleErr(w, err) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"backup": summary, "manifest": manifest})
}

func (h *globalHandlers) downloadBackup(w http.ResponseWriter, r *http.Request) {
	if h.deps.Backups == nil {
		writeJSON(w, http.StatusServiceUnavailable, errorBody{Error: "backup manager unavailable"})
		return
	}
	name := r.PathValue("name")
	if _, _, err := h.deps.Backups.Get(name); handleErr(w, err) {
		return
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", "chronicles-backup-"+name+".zip"))
	w.Header().Set("Cache-Control", "no-store")
	if err := h.deps.Backups.WriteZip(w, name); err != nil {
		logError("backup download", err)
	}
}

func (h *globalHandlers) deleteBackup(w http.ResponseWriter, r *http.Request) {
	if h.deps.Backups == nil {
		writeJSON(w, http.StatusServiceUnavailable, errorBody{Error: "backup manager unavailable"})
		return
	}
	if handleErr(w, h.deps.Backups.Delete(r.PathValue("name"))) {
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *globalHandlers) restoreBackup(w http.ResponseWriter, r *http.Request) {
	if h.deps.Backups == nil {
		writeJSON(w, http.StatusServiceUnavailable, errorBody{Error: "backup manager unavailable"})
		return
	}
	pending, err := h.deps.Backups.StageRestore(r.Context(), r.PathValue("name"))
	if handleErr(w, err) {
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{
		"restart_required": true, "pending": pending,
	})
}

func (h *globalHandlers) getPendingRestore(w http.ResponseWriter, r *http.Request) {
	if h.deps.Backups == nil {
		writeJSON(w, http.StatusServiceUnavailable, errorBody{Error: "backup manager unavailable"})
		return
	}
	pending, ok, err := h.deps.Backups.Pending()
	if handleErr(w, err) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"pending": pending, "staged": ok})
}
