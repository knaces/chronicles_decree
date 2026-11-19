package httpapi

import (
	"context"
	"math"
	"net/http"
	"strconv"
	"strings"

	"chronicles-decree/server/src/storage"
)

// --- Turns ---

type appendTurnRequest struct {
	Role   string `json:"role"`             // user | assistant | system
	Member *int64 `json:"member,omitempty"` // nil = internal system
	Text   string `json:"text"`
}

type editTurnRequest struct {
	Text string `json:"text"`
}

type compressedRequest struct {
	Text string `json:"text"`
}

type moveTurnRequest struct {
	Before int64 `json:"before"` // 0 = move to end
}

// turnResource is the API shape of one chatlog row.
type turnResource struct {
	ID             int64            `json:"id"`
	TS             int64            `json:"ts"`
	Role           string           `json:"role"`
	Member         *int64           `json:"member"`
	Text           string           `json:"text"`
	Summary        *string          `json:"summary,omitempty"`
	Compressed     bool             `json:"compressed"`
	CompressedText *string          `json:"compressed_text,omitempty"`
	Position       float64          `json:"position"`
	Origin         string           `json:"origin,omitempty"`
	Meta           storage.TurnMeta `json:"meta,omitempty"`
}

func turnFrom(t storage.ChatTurn) turnResource {
	return turnResource{
		ID: t.ID, TS: t.TS, Role: t.Role, Member: t.Member, Text: t.Text,
		Summary: t.Summary, Compressed: t.Compressed,
		CompressedText: t.CompressedText, Position: t.Position, Origin: t.Origin,
		Meta: t.Meta,
	}
}

func (h *handlers) listTurns(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	query, ok := turnWindowQuery(w, r)
	if !ok {
		return
	}
	h.writeTurnWindow(w, r, chatID, query, http.StatusOK)
}

// turnWindowQuery parses the pull-window cursor and history filters.
func turnWindowQuery(w http.ResponseWriter, r *http.Request) (storage.TurnWindowQuery, bool) {
	q := storage.TurnWindowQuery{}
	values := r.URL.Query()
	if raw := values.Get("before"); raw != "" {
		v, err := strconv.ParseFloat(raw, 64)
		if err != nil || math.IsNaN(v) || math.IsInf(v, 0) {
			writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid before"})
			return q, false
		}
		q.Before = v
		q.BeforeSet = true
	}
	if raw := values.Get("limit"); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v < 1 {
			writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid limit"})
			return q, false
		}
		q.Limit = v
	}
	if raw := values.Get("focus"); raw != "" {
		v, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || v < 1 {
			writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid focus"})
			return q, false
		}
		q.Focus = v
	}
	if raw := strings.TrimSpace(values.Get("role")); raw != "" && raw != "all" {
		if raw != "user" && raw != "assistant" && raw != "system" {
			writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid role"})
			return q, false
		}
		q.Role = raw
	}
	if raw := strings.TrimSpace(values.Get("member")); raw != "" && raw != "all" {
		if raw == "none" || raw == "internal" {
			q.MemberNone = true
		} else {
			v, err := strconv.ParseInt(raw, 10, 64)
			if err != nil || v < 0 {
				writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid member"})
				return q, false
			}
			q.Member = &v
		}
	}
	if raw := strings.TrimSpace(values.Get("origin")); raw != "" && raw != "all" {
		if raw == "normal" {
			raw = ""
		} else if raw != "party" && raw != "universe" {
			writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid origin"})
			return q, false
		}
		q.Origin = raw
	}
	q.Query = strings.TrimSpace(values.Get("q"))
	return q, true
}

func (h *handlers) writeTurnWindow(w http.ResponseWriter, r *http.Request, chatID int64, q storage.TurnWindowQuery, status int) {
	win, err := h.deps.Chats.ListTurnsWindow(r.Context(), chatID, q)
	if handleErr(w, err) {
		return
	}
	out := make([]turnResource, 0, len(win.Turns))
	for _, t := range win.Turns {
		out = append(out, turnFrom(t))
	}
	writeJSON(w, status, map[string]any{
		"turns":       out,
		"has_more":    win.HasMore,
		"next_before": win.NextBefore,
	})
}

// appendTurn persists one turn (greeting autofill runs inside) and
// returns the newest tail window so the caller sees the greeting too.
func (h *handlers) appendTurn(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	query, ok := turnWindowQuery(w, r)
	if !ok {
		return
	}
	var req appendTurnRequest
	if !decodeBody(w, r, &req) {
		return
	}
	if _, err := h.deps.Chats.AppendTurn(r.Context(), chatID, req.Role, req.Member, req.Text); handleErr(w, err) {
		return
	}
	h.writeTurnWindow(w, r, chatID, query, http.StatusCreated)
}

// getTurn returns one committed turn for the turn inspector.
func (h *handlers) getTurn(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	turnID, ok := pathMemberIDValue(w, r, "turnID")
	if !ok {
		return
	}
	turn, err := h.deps.Chats.GetTurn(r.Context(), chatID, turnID)
	if handleErr(w, err) {
		return
	}
	writeJSON(w, http.StatusOK, turnFrom(turn))
}

func (h *handlers) editTurn(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	turnID, ok := pathID(w, r, "turnID")
	if !ok {
		return
	}
	route(w, r, http.StatusNoContent, func(ctx context.Context, req editTurnRequest) (any, error) {
		return nil, h.deps.Chats.EditTurn(ctx, chatID, turnID, req.Text)
	})
}

func (h *handlers) deleteTurn(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	turnID, ok := pathID(w, r, "turnID")
	if !ok {
		return
	}
	if handleErr(w, h.deps.Chats.DeleteTurn(r.Context(), chatID, turnID)) {
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type deleteTurnsRequest struct {
	FromTurnID int64 `json:"from_turn_id"`
	Images     *bool `json:"images,omitempty"`
}

// deleteTurns removes a range from one post through the newest reply.
func (h *handlers) deleteTurns(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	route(w, r, http.StatusOK, func(ctx context.Context, req deleteTurnsRequest) (any, error) {
		includeImages := true
		if req.Images != nil {
			includeImages = *req.Images
		}
		deleted, images, err := h.deps.Chats.DeleteTurnsFrom(ctx, chatID, req.FromTurnID, includeImages)
		if err != nil {
			return nil, err
		}
		return map[string]int{"deleted": deleted, "images": images}, nil
	})
}

func (h *handlers) moveTurn(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	turnID, ok := pathID(w, r, "turnID")
	if !ok {
		return
	}
	route(w, r, http.StatusNoContent, func(ctx context.Context, req moveTurnRequest) (any, error) {
		return nil, h.deps.Chats.MoveTurn(ctx, chatID, turnID, req.Before)
	})
}

// putCompressed stores the background compressor's output for one turn
// (clientside LLMLingua-2 worker -> DB). No scroll notification: the
// engine reads compressed_text at its next rebuild.
func (h *handlers) putCompressed(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	turnID, ok := pathID(w, r, "turnID")
	if !ok {
		return
	}
	var req compressedRequest
	if !decodeBody(w, r, &req) {
		return
	}
	if strings.TrimSpace(req.Text) == "" {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "text is required"})
		return
	}
	if handleErr(w, h.deps.Store.SetCompressedText(r.Context(), chatID, turnID, req.Text)) {
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
