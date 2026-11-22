package httpapi

import (
	"net/http"
	"strconv"
	"strings"

	"chronicles-decree/server/src/chat"
)

// searchHistory serves ranked full-text search over committed turns. Filters
// apply before ranking; empty q lists recent turns.
func (h *handlers) searchHistory(w http.ResponseWriter, r *http.Request) {
	req, ok := parseSearchQuery(w, r)
	if !ok {
		return
	}
	out, err := h.deps.Chats.Search(r.Context(), req)
	if handleErr(w, err) {
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func parseSearchQuery(w http.ResponseWriter, r *http.Request) (chat.SearchRequest, bool) {
	values := r.URL.Query()
	req := chat.SearchRequest{
		Text:  strings.TrimSpace(values.Get("q")),
		Scope: strings.TrimSpace(values.Get("scope")),
		Role:  strings.TrimSpace(values.Get("role")),
	}
	if req.Scope == "" {
		req.Scope = "profile"
	}
	if req.Scope != "profile" && req.Scope != "chat" {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid scope"})
		return req, false
	}
	if raw := strings.TrimSpace(values.Get("chat")); raw != "" {
		v, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || v < 1 {
			writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid chat"})
			return req, false
		}
		req.ChatID = v
	}
	if req.Scope == "chat" && req.ChatID <= 0 {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "chat is required for chat scope"})
		return req, false
	}
	if req.Role != "" && req.Role != "all" && req.Role != "user" && req.Role != "assistant" && req.Role != "system" {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid role"})
		return req, false
	}
	if req.Role == "all" {
		req.Role = ""
	}
	if raw := strings.TrimSpace(values.Get("member")); raw != "" && raw != "all" {
		if raw == "none" || raw == "internal" {
			req.MemberNone = true
		} else {
			v, err := strconv.ParseInt(raw, 10, 64)
			if err != nil || v < 0 {
				writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid member"})
				return req, false
			}
			req.Member = &v
		}
	}
	if raw := strings.TrimSpace(values.Get("origin")); raw != "" && raw != "all" {
		if raw != "normal" && raw != "party" && raw != "universe" && raw != "greeting" {
			writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid origin"})
			return req, false
		}
		if raw != "normal" {
			req.Origin = raw
		}
	}
	if raw := strings.TrimSpace(values.Get("before")); raw != "" {
		v, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || v < 0 {
			writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid before"})
			return req, false
		}
		req.Before = v
	}
	if raw := strings.TrimSpace(values.Get("after")); raw != "" {
		v, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || v < 0 {
			writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid after"})
			return req, false
		}
		req.After = v
	}
	if raw := strings.TrimSpace(values.Get("limit")); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v < 1 || v > 100 {
			writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid limit"})
			return req, false
		}
		req.Limit = v
	}
	if raw := strings.TrimSpace(values.Get("offset")); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v < 0 {
			writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid offset"})
			return req, false
		}
		req.Offset = v
	}
	return req, true
}
