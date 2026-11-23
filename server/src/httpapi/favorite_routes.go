package httpapi

import (
	"context"
	"net/http"
)

// Chat favorites: the compact starred-lorebook list. The reference is
// per-chat; the entry itself stays in its owning book.

type favoriteRequest struct {
	Scope string `json:"scope"`
	Book  string `json:"book"`
	Entry string `json:"entry"`
}

type favoriteReorderRequest struct {
	IDs []int64 `json:"ids"`
}

func (h *handlers) listFavorites(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	favorites, err := h.deps.Chats.ListFavorites(r.Context(), chatID)
	if handleErr(w, err) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"favorites": favorites})
}

func (h *handlers) addFavorite(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	route(w, r, http.StatusCreated, func(ctx context.Context, req favoriteRequest) (any, error) {
		return h.deps.Chats.AddFavorite(ctx, chatID, req.Scope, req.Book, req.Entry)
	})
}

func (h *handlers) deleteFavorite(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	favoriteID, ok := pathID(w, r, "favoriteID")
	if !ok {
		return
	}
	if handleErr(w, h.deps.Chats.RemoveFavorite(r.Context(), chatID, favoriteID)) {
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handlers) reorderFavorites(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	route(w, r, http.StatusNoContent, func(ctx context.Context, req favoriteReorderRequest) (any, error) {
		return nil, h.deps.Chats.ReorderFavorites(ctx, chatID, req.IDs)
	})
}
