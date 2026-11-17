package httpapi

import (
	"encoding/json"
	"net/http"
	"strings"

	"chronicles-decree/server/src/character"
)

// listCharacters returns every sheet ordered by name.
func (h *handlers) listCharacters(w http.ResponseWriter, r *http.Request) {
	chars, err := h.deps.Characters.List(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"characters": chars})
}

// createCharacter stores a new sheet (name required, unique).
func (h *handlers) createCharacter(w http.ResponseWriter, r *http.Request) {
	var req character.Character
	if !decodeBody(w, r, &req) {
		return
	}
	req.ID = 0
	saved, err := h.deps.Characters.Create(r.Context(), req)
	if err != nil {
		writeError(w, err)
		return
	}
	h.deps.Chats.InvalidateAll()
	writeJSON(w, http.StatusCreated, saved)
}

// getCharacter returns one sheet by id.
func (h *handlers) getCharacter(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	c, err := h.deps.Characters.Get(r.Context(), id)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, c)
}

// patchCharacter replaces one sheet's mutable fields.
func (h *handlers) patchCharacter(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	var req character.Character
	if !decodeBody(w, r, &req) {
		return
	}
	req.ID = id
	saved, err := h.deps.Characters.Update(r.Context(), req)
	if err != nil {
		writeError(w, err)
		return
	}
	h.deps.Chats.InvalidateAll()
	writeJSON(w, http.StatusOK, saved)
}

// deleteCharacter removes one sheet (dangling party refs are skipped).
func (h *handlers) deleteCharacter(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	if err := h.deps.Characters.Delete(r.Context(), id); err != nil {
		writeError(w, err)
		return
	}
	h.deps.Chats.InvalidateAll()
	w.WriteHeader(http.StatusNoContent)
}

type importCharacterRequest struct {
	Universe string `json:"universe"`
	Key      string `json:"key"`
}

// importCharacter activates a universe card into the global library
// (idempotent per universe/key).
func (h *handlers) importCharacter(w http.ResponseWriter, r *http.Request) {
	var req importCharacterRequest
	if !decodeBody(w, r, &req) {
		return
	}
	universeName := strings.TrimSpace(req.Universe)
	key := strings.TrimSpace(req.Key)
	if universeName == "" || key == "" {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "universe and key are required"})
		return
	}
	card, ok := h.deps.Universes.Get(universeName)
	if !ok {
		writeJSON(w, http.StatusNotFound, errorBody{Error: "universe not found"})
		return
	}
	sheet, ok := card.Character(key)
	if !ok {
		writeJSON(w, http.StatusNotFound, errorBody{Error: "character card not found"})
		return
	}
	saved, err := h.deps.Characters.Import(r.Context(),
		"universe:"+universeName, key, character.Character{
			Name: sheet.Name, Note: sheet.Note, Persona: sheet.Persona,
			Description: sheet.Description, Notes: sheet.Notes,
			DescriptionTrigger: sheet.DescriptionTrigger,
			NotesTrigger:       sheet.NotesTrigger,
			Entries:            sheet.Entries,
			Tags:               sheet.Tags, Config: sheet.Config,
		})
	if err != nil {
		writeError(w, err)
		return
	}
	h.deps.Chats.InvalidateAll()
	writeJSON(w, http.StatusOK, saved)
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
	var req addPartyRequest
	if !decodeBody(w, r, &req) {
		return
	}
	member, err := h.deps.Chats.AddPartyMember(r.Context(), chatID, req.Persona, string(req.Config))
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, partyResource{
		ID: member.ID, Persona: member.Persona, Config: rawIfValid(member.Config),
	})
}
