package httpapi

import (
	"context"
	"net/http"

	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/chatsettings"
)

// stateResource is the GET /chats/{id}/state response.
type stateResource struct {
	Entries []chat.StateEntry `json:"entries"`
	Enabled bool              `json:"enabled"`
	// DBAction is the chat-level <db> toggle (off by default).
	DBAction bool `json:"db_action"`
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
	res, err := h.stateAfter(r.Context(), chatID)
	if handleErr(w, err) {
		return
	}
	writeJSON(w, http.StatusOK, res)
}

// postStateEntry upserts one state note (the per-row tracker write path).
func (h *handlers) postStateEntry(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	route(w, r, http.StatusOK, func(ctx context.Context, entry chat.StateEntry) (any, error) {
		if _, err := h.deps.Chats.PutStateEntry(ctx, chatID, entry); err != nil {
			return nil, err
		}
		return h.stateAfter(ctx, chatID)
	})
}

// putStateEntry upserts the note named in the path.
func (h *handlers) putStateEntry(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	name := r.PathValue("name")
	route(w, r, http.StatusOK, func(ctx context.Context, entry chat.StateEntry) (any, error) {
		entry.Name = name
		if _, err := h.deps.Chats.PutStateEntry(ctx, chatID, entry); err != nil {
			return nil, err
		}
		return h.stateAfter(ctx, chatID)
	})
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
	res, err := h.stateAfter(r.Context(), chatID)
	if handleErr(w, err) {
		return
	}
	writeJSON(w, http.StatusOK, res)
}

// stateAfter reads the whole note list plus the chat-level toggle, the shared
// body of every state read and per-row mutation.
func (h *handlers) stateAfter(ctx context.Context, chatID int64) (stateResource, error) {
	entries, err := h.deps.Chats.ListState(ctx, chatID)
	if err != nil {
		return stateResource{}, err
	}
	if entries == nil {
		entries = []chat.StateEntry{}
	}
	enabled, err := h.deps.Chats.StateEnabled(ctx, chatID)
	if err != nil {
		return stateResource{}, err
	}
	dbAction, err := h.deps.Chats.ActionEnabled(ctx, chatID, chatsettings.ActionDB)
	if err != nil {
		return stateResource{}, err
	}
	return stateResource{Entries: entries, Enabled: enabled, DBAction: dbAction}, nil
}

// putState replaces the chat's state notes.
func (h *handlers) putState(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	route(w, r, http.StatusOK, func(ctx context.Context, req putStateRequest) (any, error) {
		if _, err := h.deps.Chats.PutState(ctx, chatID, req.Entries); err != nil {
			return nil, err
		}
		// Re-read so the response carries the chat-level toggles too; the
		// UI writes this body back into its state.
		return h.stateAfter(ctx, chatID)
	})
}
