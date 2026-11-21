package httpapi

import (
	"context"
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

// postStateEntry upserts one state note (the per-row tracker write path).
func (h *handlers) postStateEntry(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	var entry chat.StateEntry
	if !decodeBody(w, r, &entry) {
		return
	}
	if _, err := h.deps.Chats.PutStateEntry(r.Context(), chatID, entry); err != nil {
		writeError(w, err)
		return
	}
	h.writeState(w, r, chatID)
}

// putStateEntry upserts the note named in the path.
func (h *handlers) putStateEntry(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	name := r.PathValue("name")
	var entry chat.StateEntry
	if !decodeBody(w, r, &entry) {
		return
	}
	entry.Name = name
	if _, err := h.deps.Chats.PutStateEntry(r.Context(), chatID, entry); err != nil {
		writeError(w, err)
		return
	}
	h.writeState(w, r, chatID)
}

// deleteStateEntry removes the note named in the path.
func (h *handlers) deleteStateEntry(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	if err := h.deps.Chats.DeleteStateEntry(r.Context(), chatID, r.PathValue("name")); err != nil {
		writeError(w, err)
		return
	}
	h.writeState(w, r, chatID)
}

// writeState returns the whole note list after a per-row mutation.
func (h *handlers) writeState(w http.ResponseWriter, r *http.Request, chatID int64) {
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
	route(w, r, http.StatusOK, func(ctx context.Context, req putStateRequest) (any, error) {
		entries, err := h.deps.Chats.PutState(ctx, chatID, req.Entries)
		if err != nil {
			return nil, err
		}
		if entries == nil {
			entries = []chat.StateEntry{}
		}
		return stateResource{Entries: entries}, nil
	})
}
