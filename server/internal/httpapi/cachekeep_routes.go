package httpapi

import (
	"errors"
	"net/http"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/cachekeep"
)

// maxCacheIntentWindowID bounds the reported window id.
const maxCacheIntentWindowID = 64

// RegisterCachekeepRoutes registers the ephemeral cache-intent route. The
// report is fire-and-forget: it writes no row, emits no event, and never
// queues work.
func RegisterCachekeepRoutes(reg *Registry, deps Deps) {
	h := &handlers{deps: deps}

	Register[CacheIntentRequest, CacheIntentResponse](reg, http.MethodPost, "/chats/{id}/cache/intent",
		"Report one window's cache-warm activity intent for a chat", AccessSession, h.recordCacheIntent)
}

func (h *handlers) recordCacheIntent(c *Call, req CacheIntentRequest) (CacheIntentResponse, error) {
	chatID := strings.TrimSpace(c.Params["id"])
	if chatID == "" {
		return CacheIntentResponse{}, apperr.Validation("invalid chat id", "chat id is required")
	}
	windowID, interaction, err := validateCacheIntent(req)
	if err != nil {
		return CacheIntentResponse{}, err
	}
	if c.Space == nil {
		return CacheIntentResponse{}, apperr.Internal(errors.New("httpapi: space is not available"))
	}
	if c.Space.Chat == nil {
		return CacheIntentResponse{}, apperr.Internal(errors.New("httpapi: chat manager is not configured"))
	}
	if _, err := c.Space.Chat.Get(c.Context, chatID); err != nil {
		return CacheIntentResponse{}, err
	}
	c.Space.RecordCacheIntent(chatID, windowID, req.Visible, interaction)
	return CacheIntentResponse{}, nil
}

// validateCacheIntent validates one presence report and returns its normalized
// window id and interaction kind.
func validateCacheIntent(req CacheIntentRequest) (string, string, error) {
	windowID := strings.TrimSpace(req.WindowID)
	if windowID == "" {
		return "", "", apperr.Validation("invalid window id", "window_id is required")
	}
	if len(windowID) > maxCacheIntentWindowID {
		return "", "", apperr.Validation("invalid window id", "window_id must be at most 64 characters")
	}
	interaction := strings.ToLower(strings.TrimSpace(req.Interaction))
	switch interaction {
	case cachekeep.InteractionNone, cachekeep.InteractionTyping, cachekeep.InteractionScroll,
		cachekeep.InteractionWheel, cachekeep.InteractionPointer, cachekeep.InteractionKey,
		cachekeep.InteractionComposerFocus:
	default:
		return "", "", apperr.Validation("invalid interaction",
			"interaction must be one of none|typing|scroll|wheel|pointer|key|composer-focus")
	}
	return windowID, interaction, nil
}
