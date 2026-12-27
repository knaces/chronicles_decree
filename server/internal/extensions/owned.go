package extensions

import (
	"encoding/json"
	"slices"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/pictures"
)

// Owner is the character that brought a definition into the chat. The zero
// value is the universe card.
type Owner struct {
	CharacterID string `json:"character_id"`
	Name        string `json:"name"`
}

// OwnedBy turns the definitions of a character into those of a chat. Two cards
// may use the same ext_uid, so the chat's one ends in the character's id.
func OwnedBy(defs []Definition, owner Owner) ([]Definition, error) {
	out := make([]Definition, 0, len(defs))
	for _, def := range defs {
		var raw map[string]json.RawMessage
		if err := json.Unmarshal(def.Raw, &raw); err != nil {
			return nil, apperr.Internal(err)
		}
		def.Owner, def.CardUID = owner, def.ExtUID
		def.ExtUID += "@" + owner.CharacterID
		uid, err := json.Marshal(def.ExtUID)
		if err != nil {
			return nil, apperr.Internal(err)
		}
		raw["ext_uid"] = uid
		if def.Raw, err = json.Marshal(raw); err != nil {
			return nil, apperr.Internal(err)
		}
		out = append(out, def)
	}
	return out, nil
}

// named is the ext_uid as people write it for a character: "stats@Mira Vale".
func (d Definition) named() string { return d.CardUID + "@" + d.Owner.Name }

func (d Definition) owned() bool { return d.Owner.CharacterID != "" }

// pictureEntry names whose pictures the tags in an entry mean first: the
// character's own, else those of the character the entry is named after.
func (d Definition) pictureEntry(entry string) string {
	if d.owned() {
		return d.Owner.Name
	}
	return entry
}

// galleriesFor puts the gallery of the character a definition belongs to first:
// the ids it names mean its own pictures, which came in the same file.
func (d Definition) galleriesFor(galleries []pictures.Gallery) []pictures.Gallery {
	return ownGalleryFirst(galleries, d.Owner.CharacterID)
}

// ownFirst orders the definitions for a text of character: its own, the
// universe's, then those of the others in party order.
func ownFirst(defs []Definition, character string) []Definition {
	rank := func(d Definition) int {
		switch {
		case d.owned() && d.Owner.CharacterID == character:
			return 0
		case !d.owned():
			return 1
		}
		return 2
	}
	out := slices.Clone(defs)
	slices.SortStableFunc(out, func(a, b Definition) int { return rank(a) - rank(b) })
	return out
}

// pick returns the definition that a text of character means, among those that
// fit: its own, else the universe's, else the only one of another character.
func pick(defs []Definition, character, what string, fits func(Definition) bool) (Definition, bool, error) {
	var found []Definition
	for _, def := range ownFirst(defs, character) {
		if fits(def) {
			found = append(found, def)
		}
	}
	if len(found) == 0 {
		return Definition{}, false, nil
	}
	first := found[0]
	if first.owned() && first.Owner.CharacterID != character &&
		slices.ContainsFunc(found, func(d Definition) bool { return d.Owner != first.Owner }) {
		names := make([]string, len(found))
		for i, def := range found {
			names[i] = `"` + def.named() + `"`
		}
		return Definition{}, false, apperr.Validation("several characters have "+what,
			"name one with /store: "+strings.Join(names, ", "))
	}
	return first, true, nil
}

// resolveUID finds the definition an ext_uid names: the chat's own form, the
// form with a character's name, or the one on the card.
func resolveUID(defs []Definition, character, uid string) (Definition, error) {
	uid = strings.TrimSpace(uid)
	for _, def := range defs {
		if def.owned() && (def.ExtUID == uid || strings.EqualFold(def.named(), uid)) {
			return def, nil
		}
	}
	def, ok, err := pick(defs, character, uid, func(d Definition) bool { return d.CardUID == uid })
	if err != nil {
		return Definition{}, err
	}
	if !ok {
		return Definition{}, apperr.NotFound("extension definition not found")
	}
	return def, nil
}

// ownGalleryFirst puts the pictures of character before the others.
func ownGalleryFirst(galleries []pictures.Gallery, character string) []pictures.Gallery {
	at := slices.IndexFunc(galleries, func(g pictures.Gallery) bool {
		return character != "" && g.Kind == "character" && g.ID == character
	})
	if at <= 0 {
		return galleries
	}
	return slices.Concat(galleries[at:at+1], galleries[:at], galleries[at+1:])
}

// WithoutAbsent leaves out the records of characters that are not in the party.
// They stay stored and count again when the character is back.
func WithoutAbsent(defs []Definition, records []Record) []Record {
	return slices.DeleteFunc(slices.Clone(records), func(rec Record) bool {
		_, owner, owned := strings.Cut(rec.ExtUID, "@")
		return owned && !slices.ContainsFunc(defs, func(d Definition) bool { return d.Owner.CharacterID == owner })
	})
}
