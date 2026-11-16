package httpapi

import (
	"net/http"

	"chronicles-decree/server/src/chat"
)

// stateResource is the GET /chats/{id}/state response.
type stateResource struct {
	Entries []chat.StateEntry `json:"entries"`
	Enabled bool              `json:"enabled"`
}

// putStateRequest replaces the whole note list.
type putStateRequest struct {
	Entries []chat.StateEntry `json:"entries"`
}

// getState returns the chat's state notes and the chat-level toggle.
func (h *handlers) getState(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	entries, err := h.deps.Chats.ListState(r.Context(), chatID)
	if err != nil {
		writeError(w, err)
		return
	}
	if entries == nil {
		entries = []chat.StateEntry{}
	}
	enabled, err := h.deps.Chats.StateEnabled(r.Context(), chatID)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, stateResource{Entries: entries, Enabled: enabled})
}

// putState replaces the chat's state notes.
func (h *handlers) putState(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	var req putStateRequest
	if !decodeBody(w, r, &req) {
		return
	}
	entries, err := h.deps.Chats.PutState(r.Context(), chatID, req.Entries)
	if err != nil {
		writeError(w, err)
		return
	}
	if entries == nil {
		entries = []chat.StateEntry{}
	}
	writeJSON(w, http.StatusOK, stateResource{Entries: entries})
}
