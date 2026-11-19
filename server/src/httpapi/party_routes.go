package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"

	"chronicles-decree/server/src/storage"
)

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

type partyResource struct {
	ID      int64           `json:"id"`
	Persona int64           `json:"persona"`
	Config  json.RawMessage `json:"config,omitempty"`
}

type putPartyRequest struct {
	Persona int64           `json:"persona"`
	Config  json.RawMessage `json:"config,omitempty"`
}

type addPartyRequest struct {
	Persona int64           `json:"persona"`
	Config  json.RawMessage `json:"config,omitempty"`
}

// addPartyMember appends an NPC to the chat roster with the next id.
func (h *handlers) addPartyMember(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	route(w, r, http.StatusCreated, func(ctx context.Context, req addPartyRequest) (any, error) {
		member, err := h.deps.Chats.AddPartyMember(ctx, chatID, req.Persona, string(req.Config))
		if err != nil {
			return nil, err
		}
		return partyResource{
			ID: member.ID, Persona: member.Persona, Config: rawIfValid(member.Config),
		}, nil
	})
}

func (h *handlers) listParty(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	party, err := h.deps.Chats.ListParty(r.Context(), chatID)
	if handleErr(w, err) {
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
	route(w, r, http.StatusNoContent, func(ctx context.Context, req putPartyRequest) (any, error) {
		return nil, h.deps.Chats.PutPartyMember(ctx, chatID, storage.PartyMember{
			ID: memberID, Persona: req.Persona, Config: string(req.Config),
		})
	})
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
	if handleErr(w, h.deps.Chats.DeletePartyMember(r.Context(), chatID, memberID)) {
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
