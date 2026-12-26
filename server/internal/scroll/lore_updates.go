package scroll

import (
	"reflect"
	"sort"
	"strconv"

	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/promptscope"
)

// sentLore is one entry the prompt already carries: the number it was sent
// under, the text it was first sent with, and the text the model last saw.
type sentLore struct {
	id    string
	home  string
	first string
	text  string
}

// loreRef identifies an entry across reads. Entry numbers follow list order, so
// only Ref survives an added or removed neighbor.
func loreRef(e lore.Entry) string {
	if e.Ref != "" {
		return e.Ref
	}
	return e.Home + ":" + e.ID
}

func (e *entryState) recordSentLore(entry lore.Entry) {
	if e.sentLore == nil {
		e.sentLore = map[string]sentLore{}
	}
	text := lore.RenderEntryText(entry)
	e.sentLore[loreRef(entry)] = sentLore{id: entry.ID, home: entry.Home, first: text, text: text}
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
	// The number and place in the list move with the entry's neighbors.
	old.ID, old.Order = entry.ID, entry.Order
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
// edited entry keeps the text first sent and has one update after it: a later
// edit replaces that update, and going back to the first text removes it. It reports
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
		if text == sent.text {
			continue
		}
		e.removeLoreUpdate(cur.Tag())
		if text != sent.first {
			block := makeAppendBlock(cur, lore.RenderUpdate(cur), anchor, count)
			block.update = true
			e.addLoreAppend(block, loreEntryName(cur), cur.IgnoreBudget)
		}
		sent.text = text
		e.sentLore[ref] = sent
	}
	return false
}
