package cardparts

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/lore"
)

// LoreEntry is one entry of the lorebook inside a card.
type LoreEntry struct {
	// ID is what chats know the entry by. It is the first name the entry had, so
	// it is left out until the entry is renamed.
	ID       string          `json:"id,omitempty"`
	Key      string          `json:"key"`
	Position int             `json:"position"`
	Spec     json.RawMessage `json:"spec"`
}

// Ident is the entry's id, which is its name until it is renamed.
func (e LoreEntry) Ident() string {
	if e.ID != "" {
		return e.ID
	}
	return e.Key
}

// ValidateLore trims and checks the entries in place; normalize is the owner's
// check of a spec.
func ValidateLore(entries []LoreEntry, field string, normalize func(key string, spec json.RawMessage) (json.RawMessage, error)) error {
	seen := map[string]bool{}
	for i := range entries {
		entry := &entries[i]
		entry.ID, entry.Key = strings.TrimSpace(entry.ID), strings.TrimSpace(entry.Key)
		if entry.Key == "" {
			return apperr.Validation("lore entry key is required", fmt.Sprintf("%s[%d].key", field, i))
		}
		if seen[entry.Key] {
			return apperr.Validation("duplicate lore entry key", entry.Key)
		}
		seen[entry.Key] = true
		spec, err := normalize(entry.Key, entry.Spec)
		if err != nil {
			return err
		}
		entry.Spec = spec
	}
	return nil
}

// WithoutLoreIDs is what a fingerprint counts: ids say nothing about the
// content, and an older file of the same card has none.
func WithoutLoreIDs(entries []LoreEntry) []LoreEntry {
	out := slices.Clone(entries)
	for i := range out {
		out[i].ID = ""
	}
	return out
}

// SettleLoreIDs gives every entry one id of its own: the one it has in the card
// as stored, else its own, else its name. A new entry never takes the id of one
// the card has or just lost, since chats may have removed that one.
func SettleLoreIDs(stored, entries []LoreEntry) []LoreEntry {
	named := func(list []LoreEntry, id func(LoreEntry) string) []lore.Named {
		out := make([]lore.Named, len(list))
		for i, entry := range list {
			out[i] = lore.Named{ID: id(entry), Key: entry.Key, Spec: entry.Spec}
		}
		return out
	}
	out := slices.Clone(entries)
	same := lore.SameEntries(named(stored, LoreEntry.Ident), named(entries, func(e LoreEntry) string { return e.ID }))
	taken := map[string]bool{}
	for _, entry := range stored {
		taken[entry.Ident()] = true
	}
	for i := range out {
		if same[i] == "" && out[i].ID != "" && !taken[out[i].ID] {
			same[i] = out[i].ID
			taken[same[i]] = true
		}
	}
	for i := range out {
		id := same[i]
		for n := 2; id == ""; n++ {
			if !taken[out[i].Key] {
				id = out[i].Key
			} else if next := fmt.Sprintf("%s (%d)", out[i].Key, n); !taken[next] {
				id = next
			}
		}
		taken[id] = true
		if out[i].ID = id; id == out[i].Key {
			out[i].ID = ""
		}
	}
	return out
}
