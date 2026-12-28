package lore

import (
	"encoding/json"
	"strings"
)

// Named is one stored entry of a card or library lorebook. ID is what chats know
// it by; its name can change.
type Named struct {
	ID   string
	Key  string
	Spec json.RawMessage
}

// SameEntries says which entry of `before` each entry of `after` is, as its id,
// or "" for a new one, so what chats changed or removed holds across a rename.
// The ids of `after` count first, then the same name, then a name that is an id.
// A list without ids, such as an edited file, can also have a new name for an
// entry whose text did not change; that counts only when the text is there once
// on both sides.
func SameEntries(before, after []Named) []string {
	ids, names := map[string]bool{}, map[string]string{}
	for _, entry := range before {
		ids[entry.ID] = true
		names[entry.Key] = entry.ID
	}
	out := make([]string, len(after))
	match := func(id func(Named) string) {
		for i, entry := range after {
			if out[i] != "" {
				continue
			}
			if found := id(entry); ids[found] {
				out[i] = found
				delete(ids, found)
			}
		}
	}
	match(func(e Named) string { return e.ID })
	match(func(e Named) string { return names[e.Key] })
	match(func(e Named) string { return e.Key })

	texts := map[string]string{}
	count := map[string]int{}
	for _, entry := range before {
		if text := entryText(entry.Spec); ids[entry.ID] {
			texts[text] = entry.ID
			count[text]++
		}
	}
	added := map[string]int{}
	for i, entry := range after {
		if out[i] == "" {
			added[entryText(entry.Spec)]++
		}
	}
	match(func(e Named) string {
		text := entryText(e.Spec)
		if text == "" || count[text] != 1 || added[text] != 1 {
			return ""
		}
		return texts[text]
	})
	return out
}

func entryText(raw json.RawMessage) string {
	var spec Spec
	if json.Unmarshal(raw, &spec) != nil {
		return ""
	}
	return strings.TrimSpace(spec.Description)
}
