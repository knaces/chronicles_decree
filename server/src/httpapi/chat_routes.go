package httpapi

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"

	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/storage"
)

// --- Chat sessions ---

// createChatRequest creates a session from a universe card:
//
//	{"universe":"CYOA","scenario":"pokemon","greeting_index":0,"connection_id":3}
type createChatRequest struct {
	Universe      string   `json:"universe"`
	Scenario      string   `json:"scenario,omitempty"`
	GreetingIndex *int     `json:"greeting_index,omitempty"` // nil = -1 (no greeting)
	ConnectionID  int64    `json:"connection_id,omitempty"`
	Promptbook    []string `json:"promptbook,omitempty"` // chat-scoped extra refs
}

// pathMemberID parses a party member id; 0 is the user placeholder.
func pathMemberID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	raw := r.PathValue("memberID")
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || id < 0 {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid memberID"})
		return 0, false
	}
	return id, true
}

func (h *handlers) createChat(w http.ResponseWriter, r *http.Request) {
	var req createChatRequest
	if !decodeBody(w, r, &req) {
		return
	}
	greeting := -1
	if req.GreetingIndex != nil {
		greeting = *req.GreetingIndex
	}
	info, err := h.deps.Chats.CreateSession(r.Context(), chat.CreateSessionOpts{
		UniverseName:  req.Universe,
		ScenarioName:  req.Scenario,
		GreetingIndex: greeting,
		ConnectionID:  req.ConnectionID,
		Promptbook:    req.Promptbook,
	})
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, info)
}

func (h *handlers) getChat(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	info, err := h.deps.Chats.SessionInfo(r.Context(), id)
	if err != nil {
		writeError(w, err)
		return
	}
	turns, err := h.deps.Chats.ListTurns(r.Context(), id)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, sessionResource{SessionInfo: info, Turns: len(turns)})
}

// patchChat updates scenario/connection/instruction toggles.
func (h *handlers) patchChat(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	var patch chat.SettingsPatch
	if !decodeBody(w, r, &patch) {
		return
	}
	info, err := h.deps.Chats.UpdateSettings(r.Context(), id, patch)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, info)
}

// deleteChat permanently removes a session (file + scroll engine).
func (h *handlers) deleteChat(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	if err := h.deps.Chats.DeleteSession(r.Context(), id); err != nil {
		writeError(w, err)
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
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, payload)
}

// previewPayload builds the next provider request without sending or
// persisting a turn.
func (h *handlers) previewPayload(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	var req struct {
		Text string `json:"text"`
	}
	if !decodeBody(w, r, &req) {
		return
	}
	preview, err := h.deps.Chats.PreviewPayload(r.Context(), id, req.Text)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, preview)
}

// keepAlive bumps chat activity and refreshes the scroll session clock.
func (h *handlers) keepAlive(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	activity, err := h.deps.Chats.KeepAlive(r.Context(), id)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"last_activity": activity})
}

func (h *handlers) listChats(w http.ResponseWriter, r *http.Request) {
	sessions, err := h.deps.Chats.ListSessions(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	out := make([]chatResource, 0, len(sessions))
	for _, s := range sessions {
		out = append(out, chatResource{
			ID: s.ID, Universe: s.Universe, Scenario: s.Scenario,
			CreatedAt: s.CreatedAt, LastActivity: s.LastActivity, Turns: s.Turns,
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
	Universe     string `json:"universe,omitempty"`
	Scenario     string `json:"scenario,omitempty"`
	CreatedAt    int64  `json:"created_at,omitempty"`
	LastActivity int64  `json:"last_activity,omitempty"`
	Turns        int    `json:"turns"`
}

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
	ID             int64   `json:"id"`
	TS             int64   `json:"ts"`
	Role           string  `json:"role"`
	Member         *int64  `json:"member"`
	Text           string  `json:"text"`
	Summary        *string `json:"summary,omitempty"`
	Compressed     bool    `json:"compressed"`
	CompressedText *string `json:"compressed_text,omitempty"`
	Position       float64 `json:"position"`
	Origin         string  `json:"origin,omitempty"`
}

func turnFrom(t storage.ChatTurn) turnResource {
	return turnResource{
		ID: t.ID, TS: t.TS, Role: t.Role, Member: t.Member, Text: t.Text,
		Summary: t.Summary, Compressed: t.Compressed,
		CompressedText: t.CompressedText, Position: t.Position, Origin: t.Origin,
	}
}

func (h *handlers) listTurns(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	turns, err := h.deps.Chats.ListTurns(r.Context(), chatID)
	if err != nil {
		writeError(w, err)
		return
	}
	out := make([]turnResource, 0, len(turns))
	for _, t := range turns {
		out = append(out, turnFrom(t))
	}
	writeJSON(w, http.StatusOK, map[string]any{"turns": out})
}

// appendTurn persists one turn (greeting autofill runs inside) and
// returns the full ordered history so the caller sees the greeting too.
func (h *handlers) appendTurn(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	var req appendTurnRequest
	if !decodeBody(w, r, &req) {
		return
	}
	if _, err := h.deps.Chats.AppendTurn(r.Context(), chatID, req.Role, req.Member, req.Text); err != nil {
		writeError(w, err)
		return
	}
	turns, err := h.deps.Chats.ListTurns(r.Context(), chatID)
	if err != nil {
		writeError(w, err)
		return
	}
	out := make([]turnResource, 0, len(turns))
	for _, t := range turns {
		out = append(out, turnFrom(t))
	}
	writeJSON(w, http.StatusCreated, map[string]any{"turns": out})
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
	var req editTurnRequest
	if !decodeBody(w, r, &req) {
		return
	}
	if err := h.deps.Chats.EditTurn(r.Context(), chatID, turnID, req.Text); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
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
	if err := h.deps.Chats.DeleteTurn(r.Context(), chatID, turnID); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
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
	var req moveTurnRequest
	if !decodeBody(w, r, &req) {
		return
	}
	if err := h.deps.Chats.MoveTurn(r.Context(), chatID, turnID, req.Before); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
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
	if err := h.deps.Store.SetCompressedText(r.Context(), chatID, turnID, req.Text); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type partyResource struct {
	ID      int64           `json:"id"`
	Persona int64           `json:"persona"`
	Config  json.RawMessage `json:"config,omitempty"`
}

type putPartyRequest struct {
	Persona int64           `json:"persona"`
	Config  json.RawMessage `json:"config,omitempty"`
}

func (h *handlers) listParty(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	party, err := h.deps.Chats.ListParty(r.Context(), chatID)
	if err != nil {
		writeError(w, err)
		return
	}
	out := make([]partyResource, 0, len(party))
	for _, p := range party {
		out = append(out, partyResource{ID: p.ID, Persona: p.Persona, Config: rawIfValid(p.Config)})
	}
	writeJSON(w, http.StatusOK, map[string]any{"party": out})
}

func (h *handlers) putPartyMember(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	memberID, ok := pathMemberID(w, r)
	if !ok {
		return
	}
	var req putPartyRequest
	if !decodeBody(w, r, &req) {
		return
	}
	if err := h.deps.Chats.PutPartyMember(r.Context(), chatID, storage.PartyMember{
		ID: memberID, Persona: req.Persona, Config: string(req.Config),
	}); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handlers) deletePartyMember(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	memberID, ok := pathMemberID(w, r)
	if !ok {
		return
	}
	if err := h.deps.Chats.DeletePartyMember(r.Context(), chatID, memberID); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// rawIfValid emits stored JSON as a raw message (null when empty).
func rawIfValid(s string) json.RawMessage {
	if s == "" {
		return nil
	}
	if !json.Valid([]byte(s)) {
		return nil
	}
	return json.RawMessage(s)
}
