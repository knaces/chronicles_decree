package httpapi

import (
	"context"
	"net/http"

	"chronicles-decree/server/src/chat"
)

// --- Chat sessions ---

// createChatRequest creates a session from a universe card:
//
//	{"universe":"CYOA","scenario":"pokemon","greeting_index":0,"connection_id":3}
type createChatRequest struct {
	Universe      string   `json:"universe"`
	Name          string   `json:"name,omitempty"`
	Scenario      string   `json:"scenario,omitempty"`
	GreetingIndex *int     `json:"greeting_index,omitempty"` // nil = -1 (no greeting)
	ConnectionID  int64    `json:"connection_id,omitempty"`
	Promptbook    []string `json:"promptbook,omitempty"` // chat-scoped extra refs
}

func (h *handlers) createChat(w http.ResponseWriter, r *http.Request) {
	route(w, r, http.StatusCreated, func(ctx context.Context, req createChatRequest) (any, error) {
		greeting := -1
		if req.GreetingIndex != nil {
			greeting = *req.GreetingIndex
		}
		return h.deps.Chats.CreateSession(ctx, chat.CreateSessionOpts{
			UniverseName:  req.Universe,
			Name:          req.Name,
			ScenarioName:  req.Scenario,
			GreetingIndex: greeting,
			ConnectionID:  req.ConnectionID,
			Promptbook:    req.Promptbook,
		})
	})
}

func (h *handlers) getChat(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	info, err := h.deps.Chats.SessionInfo(r.Context(), id)
	if handleErr(w, err) {
		return
	}
	turns, err := h.deps.Chats.CountTurns(r.Context(), id)
	if handleErr(w, err) {
		return
	}
	writeJSON(w, http.StatusOK, sessionResource{SessionInfo: info, Turns: turns})
}

// patchChat updates scenario/connection/instruction toggles.
func (h *handlers) patchChat(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	route(w, r, http.StatusOK, func(ctx context.Context, patch chat.SettingsPatch) (any, error) {
		return h.deps.Chats.UpdateSettings(ctx, id, patch)
	})
}

// deleteChat permanently removes a session (file + scroll engine).
func (h *handlers) deleteChat(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	if handleErr(w, h.deps.Chats.DeleteSession(r.Context(), id)) {
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// getContext pulls the stitched scroll payload (chat proxies it).
func (h *handlers) getContext(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	payload, err := h.deps.Chats.ContextWindow(r.Context(), id)
	if handleErr(w, err) {
		return
	}
	writeJSON(w, http.StatusOK, payload)
}

// branchChat copies a chat through one turn into a new named chat.
func (h *handlers) branchChat(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	route(w, r, http.StatusCreated, func(ctx context.Context, req struct {
		TurnID int64  `json:"turn_id"`
		Name   string `json:"name,omitempty"`
	}) (any, error) {
		return h.deps.Chats.BranchSession(ctx, chatID, chat.BranchSessionOpts{
			TurnID: req.TurnID, Name: req.Name,
		})
	})
}

// previewPayload builds the next provider request without sending or
// persisting a turn.
func (h *handlers) previewPayload(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	route(w, r, http.StatusOK, func(ctx context.Context, req struct {
		Text string `json:"text"`
	}) (any, error) {
		return h.deps.Chats.PreviewPayload(ctx, id, req.Text)
	})
}

// keepAlive bumps chat activity and refreshes the scroll session clock.
func (h *handlers) keepAlive(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	activity, err := h.deps.Chats.KeepAlive(r.Context(), id)
	if handleErr(w, err) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"last_activity": activity})
}

// closeChat finalizes drafts and marks the chat's ScrollCache stale.
func (h *handlers) closeChat(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	if err := h.deps.Chats.CloseSession(r.Context(), id); err != nil {
		handleErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"closed": id})
}

// clearPayloads removes stored debug request bodies from a chat.
func (h *handlers) clearPayloads(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	cleared, err := h.deps.Chats.ClearPayloads(r.Context(), id)
	if handleErr(w, err) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"cleared": cleared})
}

func (h *handlers) listChats(w http.ResponseWriter, r *http.Request) {
	sessions, err := h.deps.Chats.ListSessions(r.Context())
	if handleErr(w, err) {
		return
	}
	out := make([]chatResource, 0, len(sessions))
	for _, s := range sessions {
		out = append(out, chatResource{
			ID: s.ID, Name: s.Name, Universe: s.Universe, Scenario: s.Scenario,
			CreatedAt: s.CreatedAt, LastActivity: s.LastActivity, Turns: s.Turns,
			BranchOf: s.BranchOf,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"chats": out})
}

// sessionResource is the session view plus a cheap turn count.
type sessionResource struct {
	chat.SessionInfo
	Turns int `json:"turns"`
}

type chatResource struct {
	ID           int64  `json:"id"`
	Name         string `json:"name,omitempty"`
	Universe     string `json:"universe,omitempty"`
	Scenario     string `json:"scenario,omitempty"`
	CreatedAt    int64  `json:"created_at,omitempty"`
	LastActivity int64  `json:"last_activity,omitempty"`
	Turns        int    `json:"turns"`
	BranchOf     int64  `json:"branch_of,omitempty"`
}
