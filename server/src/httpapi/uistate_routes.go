package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"

	"chronicles-decree/server/src/uistate"
)

// readUIStateRequest selects one UI's scopes plus an optional namespace map.
type readUIStateRequest struct {
	UI     string              `json:"ui"`
	Scopes []string            `json:"scopes"`
	Select map[string][]string `json:"select"`
}

// readUIStateResponse carries the selected rows plus the profile limits once.
type readUIStateResponse struct {
	UI     string         `json:"ui"`
	Limits uistate.Limits `json:"limits"`
	Rows   []uistate.Row  `json:"rows"`
}

// uiStateIndexResponse is the metadata view: rows without values plus usage.
type uiStateIndexResponse struct {
	UI     string             `json:"ui"`
	Limits uistate.Limits     `json:"limits"`
	Rows   []uistate.IndexRow `json:"rows"`
	Usage  uistate.Usage      `json:"usage"`
}

// putUIStateRequest is one value or patch write against a row address.
type putUIStateRequest struct {
	Revision      int64           `json:"revision"`
	SchemaVersion int64           `json:"schemaVersion"`
	Value         json.RawMessage `json:"value,omitempty"`
	Patch         json.RawMessage `json:"patch,omitempty"`
	Overwrite     bool            `json:"overwrite"`
}

// queryScope reads the scope query parameter, defaulting to the "ui" scope.
func queryScope(r *http.Request) string {
	if scope := strings.TrimSpace(r.URL.Query().Get("scope")); scope != "" {
		return scope
	}
	return "ui"
}

// readUIState returns the selected rows for one UI (batch value read).
func (h *handlers) readUIState(w http.ResponseWriter, r *http.Request) {
	route(w, r, http.StatusOK, func(ctx context.Context, req readUIStateRequest) (any, error) {
		result, err := h.deps.UIState.Read(ctx, req.UI, uistate.ReadRequest{
			Scopes: req.Scopes, Select: req.Select,
		})
		if err != nil {
			return nil, err
		}
		return readUIStateResponse{UI: req.UI, Limits: result.Limits, Rows: result.Rows}, nil
	})
}

// indexUIState lists row metadata for one UI, optionally narrowed by the
// ?scope= and ?namespace= query parameters. No body.
func (h *handlers) indexUIState(w http.ResponseWriter, r *http.Request) {
	ui := r.PathValue("ui")
	query := r.URL.Query()
	scope := strings.TrimSpace(query.Get("scope"))
	namespace := strings.TrimSpace(query.Get("namespace"))
	result, err := h.deps.UIState.Index(r.Context(), ui, scope, namespace)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, uiStateIndexResponse{
		UI: ui, Limits: result.Limits, Rows: result.Rows, Usage: result.Usage,
	})
}

// getUIStateRow returns one row by address (404 when absent).
func (h *handlers) getUIStateRow(w http.ResponseWriter, r *http.Request) {
	row, err := h.deps.UIState.Get(r.Context(), r.PathValue("ui"),
		r.PathValue("ns"), r.PathValue("key"), queryScope(r))
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, row)
}

// putUIStateRow creates or conditionally updates one row. It is hand-written
// because the status is 201 on create and 200 on update, which route cannot
// express (see route.go's documented exception list).
func (h *handlers) putUIStateRow(w http.ResponseWriter, r *http.Request) {
	ui, ns, key := r.PathValue("ui"), r.PathValue("ns"), r.PathValue("key")
	scope := queryScope(r)
	var req putUIStateRequest
	limit := h.deps.UIState.Limits().BytesPerUI + 4096
	if !decodeJSONBodyLimit(w, r, &req, true, limit, "ui_state_too_large") {
		return
	}
	row, created, err := h.deps.UIState.Put(r.Context(), ui, uistate.PutRequest{
		Namespace: ns, Key: key, Scope: scope,
		Value: req.Value, Patch: req.Patch,
		Revision: req.Revision, SchemaVersion: req.SchemaVersion, Overwrite: req.Overwrite,
	})
	if err != nil {
		writeError(w, err)
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	writeJSON(w, status, row)
}

// deleteUIStateRow removes one row; a missing row is not an error.
func (h *handlers) deleteUIStateRow(w http.ResponseWriter, r *http.Request) {
	if err := h.deps.UIState.Delete(r.Context(), r.PathValue("ui"),
		r.PathValue("ns"), r.PathValue("key"), queryScope(r)); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// deleteUIStateNamespace resets one namespace in one scope.
func (h *handlers) deleteUIStateNamespace(w http.ResponseWriter, r *http.Request) {
	if _, err := h.deps.UIState.DeleteNamespace(r.Context(), r.PathValue("ui"),
		r.PathValue("ns"), queryScope(r)); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// deleteUIStateUI removes every row of one UI across all scopes.
func (h *handlers) deleteUIStateUI(w http.ResponseWriter, r *http.Request) {
	if _, err := h.deps.UIState.DeleteUI(r.Context(), r.PathValue("ui")); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
