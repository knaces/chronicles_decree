package httpapi

import (
	"context"
	"net/http"

	"chronicles-decree/server/src/universe"
)

// universeCharacterResponse pairs the updated universe card with the card
// that was written. The client learns the allocated key and canonical name
// without guessing from the folder listing.
type universeCharacterResponse struct {
	Universe  universe.Universe      `json:"universe"`
	Character universe.CharacterCard `json:"character"`
}

// createUniverseCharacter appends one card to <folder>/characters/.
func (h *handlers) createUniverseCharacter(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	route(w, r, http.StatusCreated, func(_ context.Context, card universe.CharacterCard) (any, error) {
		updated, saved, err := h.deps.Universes.CreateCharacter(name, card)
		if err != nil {
			return nil, err
		}
		return universeCharacterResponse{Universe: updated, Character: saved}, nil
	})
}

// putUniverseCharacter rewrites one existing card. The key is stable; the
// display name may change and a dotted version is bumped on save.
func (h *handlers) putUniverseCharacter(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	key := r.PathValue("key")
	route(w, r, http.StatusOK, func(_ context.Context, card universe.CharacterCard) (any, error) {
		updated, saved, err := h.deps.Universes.UpdateCharacter(name, key, card)
		if err != nil {
			return nil, err
		}
		return universeCharacterResponse{Universe: updated, Character: saved}, nil
	})
}

type copyUniverseCharacterRequest struct {
	Name string `json:"name"`
}

// copyUniverseCharacter duplicates one card under a fresh identity. An
// empty name allocates the next identity slot automatically.
func (h *handlers) copyUniverseCharacter(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	key := r.PathValue("key")
	route(w, r, http.StatusCreated, func(_ context.Context, req copyUniverseCharacterRequest) (any, error) {
		updated, saved, err := h.deps.Universes.CopyCharacter(name, key, req.Name)
		if err != nil {
			return nil, err
		}
		return universeCharacterResponse{Universe: updated, Character: saved}, nil
	})
}

// deleteUniverseCharacter removes one card file.
func (h *handlers) deleteUniverseCharacter(w http.ResponseWriter, r *http.Request) {
	if _, err := h.deps.Universes.DeleteCharacter(r.PathValue("name"), r.PathValue("key")); handleErr(w, err) {
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
