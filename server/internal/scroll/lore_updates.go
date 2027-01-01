package scroll

import (
	"reflect"
	"sort"
	"strconv"

	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/promptscope"
)

// sentLore is one entry the prompt already carries: the number it was sent
// under and every text the model has for it, the newest last.
type sentLore struct {
	id    string
	home  string
	texts []string
}

// loreRef identifies an entry across reads. Entry numbers follow list order, so
// only Ref survives an added or removed neighbor.
func loreRef(e lore.Entry) string {
	if e.Ref != "" {
		return e.Ref
	}
	return e.Home + ":" + e.ID
}

func loreRefs(entries []lore.Entry) map[string]bool {
	out := make(map[string]bool, len(entries))
	for _, entry := range entries {
		out[loreRef(entry)] = true
	}
	return out
}

// holdsLore reports whether the prompt has the entry as lore, wherever it was
// placed.
func (e *entryState) holdsLore(ref string) bool {
	if e == nil {
		return false
	}
	_, sent := e.sentLore[ref]
	return sent || e.loreTransientRefs[ref]
}

// DescriptionLore is the lore identity of the sheet's description for a call on
// this surface; alone says that the call writes this character and no one else.
// ok is false when the description is empty, switched off, or not for that call.
func (c CharacterSheet) DescriptionLore(surface promptscope.Surface, alone bool) (ref string, ok bool) {
	entry := c.DescriptionEntry
	if entry == nil || !entry.Enabled || !entry.Surfaces.Includes(surface) || entry.Private && !alone {
		return "", false
	}
	return loreRef(*entry), true
}

func (e *entryState) recordSentLore(entry lore.Entry) {
	if e.sentLore == nil {
		e.sentLore = map[string]sentLore{}
	}
	e.sentLore[loreRef(entry)] = sentLore{id: entry.ID, home: entry.Home, texts: []string{lore.RenderEntryText(entry)}}
}

// recordPassedOver remembers the regular entries a build had no room for. They
// wait for the next build, so the room for appends stays free for lore that
// newly triggers.
func (e *entryState) recordPassedOver(candidates, baked []lore.Entry) {
	placed := tagsOfLore(baked)
	e.passedOver = map[string]lore.Entry{}
	for _, entry := range candidates {
		if !placed[entry.Tag()] {
			e.passedOver[loreRef(entry)] = entry
		}
	}
}

// dropFadedPassedOver forgets passed-over entries that no longer trigger: when
// they trigger again, that is new.
func (e *entryState) dropFadedPassedOver(matches []lore.Match) {
	if len(e.passedOver) == 0 {
		return
	}
	active := make(map[string]bool, len(matches))
	for _, match := range matches {
		active[loreRef(match.Entry)] = true
	}
	for ref := range e.passedOver {
		if !active[ref] {
			delete(e.passedOver, ref)
		}
	}
}

// waitsForRebuild reports whether the last build passed the entry over and it
// is still as it was then. An edited entry may join before the next build.
func (e *entryState) waitsForRebuild(entry lore.Entry) bool {
	old, ok := e.passedOver[loreRef(entry)]
	if !ok {
		return false
	}
	// The number and place in the list move with the entry's neighbors, and a
	// star is not part of the entry.
	old.ID, old.Order, old.Note = entry.ID, entry.Order, entry.Note
	old.Rank, old.Staying = entry.Rank, entry.Staying
	return reflect.DeepEqual(old, entry)
}

// keepSentNumbers gives every entry already in the prompt the number it was
// sent under, and moves any other entry that now has that number to a free one.
// An update then names the entry it replaces, and a new entry never passes for
// one already placed.
func (e *entryState) keepSentNumbers(entries []lore.Entry) []lore.Entry {
	highest := 0
	note := func(id string) {
		if n, err := strconv.Atoi(id); err == nil && n > highest {
			highest = n
		}
	}
	taken := map[string]bool{}
	for _, s := range e.sentLore {
		taken[lore.Tag(s.home, s.id)] = true
		note(s.id)
	}
	for _, entry := range entries {
		note(entry.ID)
	}
	var moved []int
	for i := range entries {
		if s, ok := e.sentLore[loreRef(entries[i])]; ok {
			entries[i].ID = s.id
		} else if taken[entries[i].Tag()] {
			moved = append(moved, i)
		}
	}
	for _, i := range moved {
		highest++
		entries[i].ID = strconv.Itoa(highest)
	}
	return entries
}

// updateSentLore compares what the prompt carries with the live entries. An
// edited entry is appended as an update, and what was sent stays where it is:
// taking an older copy out would change everything after it for the provider's
// cache. Only an update that no turn has followed yet is replaced. It reports
// true when an entry was deleted or switched off: its text then has to leave
// the prompt, which takes a rebuild.
func (e *entryState) updateSentLore(entries []lore.Entry, surface promptscope.Surface, anchor string, count func(string) int) bool {
	byRef := make(map[string]lore.Entry, len(entries))
	for _, en := range entries {
		byRef[loreRef(en)] = en
	}
	refs := make([]string, 0, len(e.sentLore))
	for ref := range e.sentLore {
		cur, ok := byRef[ref]
		if !ok || !cur.Enabled || cur.Transient || !cur.Surfaces.Includes(surface) ||
			lore.RenderEntryText(cur) == "" {
			return true
		}
		refs = append(refs, ref)
	}
	sort.Slice(refs, func(i, j int) bool {
		a, _ := strconv.Atoi(e.sentLore[refs[i]].id)
		b, _ := strconv.Atoi(e.sentLore[refs[j]].id)
		if a != b {
			return a < b
		}
		return refs[i] < refs[j]
	})
	for _, ref := range refs {
		cur := byRef[ref]
		sent, text := e.sentLore[ref], lore.RenderEntryText(cur)
		newest := len(sent.texts) - 1
		if text == sent.texts[newest] {
			continue
		}
		if e.removeLoreUpdateAt(cur.Tag(), anchor) {
			sent.texts = sent.texts[:newest]
			newest--
		}
		if text != sent.texts[newest] {
			block := makeAppendBlock(cur, lore.RenderUpdate(cur, newest+1), anchor, count)
			block.update = true
			e.addLoreAppend(block, loreEntryName(cur), cur.IgnoreBudget)
			// A copied entry state may share the slice, so it is never grown in place.
			sent.texts = append(sent.texts[:newest+1:newest+1], text)
		}
		e.sentLore[ref] = sent
	}
	return false
}
