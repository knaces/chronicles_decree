package scroll

import (
	"slices"

	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/promptscope"
)

// cooldownScope separates cooldown state per chat and surface.
type cooldownScope struct {
	chatID  string
	surface promptscope.Surface
}

// cooldownState holds the pulls that placed each entry that stays or rests, by
// its cooldown key. Placements count replies, and replies names the rows that
// were counted, so follow can count again when the chat lost or moved some.
type cooldownState struct {
	replies []string
	placed  map[string][]placement
}

// placement is one pull that placed an entry.
type placement struct {
	// reply is the index of the main response whose turn the pull belongs to,
	// -1 before the first one.
	reply int
	// endsTurn is set when the pull asked for that response itself. A party
	// reply comes after the response it belongs to.
	endsTurn bool
}

// turn is the number of replies before the pull, as lore.Context counts them.
func (p placement) turn() int {
	if p.endsTurn {
		return p.reply
	}
	return p.reply + 1
}

// placementOf says for which reply a pull is.
func placementOf(res pullContext, main Main) placement {
	turns := loreTurns(loreRows(res.snap.Rows, main), nil)
	replies := lore.UniverseReplyCount(turns)
	p := placement{reply: replies - 1}
	next := lore.Turn{Role: "assistant"}
	if res.surface != promptscope.User {
		next.Origin = string(res.surface)
	}
	if lore.UniverseReplyCount(append(turns, next)) > replies {
		p.reply, p.endsTurn = replies, true
	}
	return p
}

// follow counts again for the rows as they are now. A placement stays with its
// reply through deletions and moves elsewhere in the chat, and is forgotten
// when that reply is gone. The receiver stays as it is.
func (c cooldownState) follow(rows []Row) cooldownState {
	out := cooldownState{replies: lore.UniverseReplyIDs(loreTurns(rows, nil)), placed: c.placed}
	if len(c.placed) == 0 || slices.Equal(c.replies, out.replies) {
		return out
	}
	known := make(map[string]bool, len(c.replies))
	for _, id := range c.replies {
		known[id] = true
	}
	index := make(map[string]int, len(out.replies))
	written := -1 // the reply the last pull asked for had no row then
	for i, id := range out.replies {
		index[id] = i
		if written < 0 && !known[id] {
			written = i
		}
	}
	out.placed = make(map[string][]placement, len(c.placed))
	for key, list := range c.placed {
		for _, p := range list {
			if p.reply >= len(c.replies) {
				p.reply = written
				if written < 0 {
					continue
				}
			} else if p.reply >= 0 {
				var ok bool
				if p.reply, ok = index[c.replies[p.reply]]; !ok {
					continue
				}
			}
			out.placed[key] = append(out.placed[key], p)
		}
	}
	return out
}

// lastPlaced returns for each entry the last turn that placed it before the
// turn being pulled, so writing a turn again starts from the same state.
func (c cooldownState) lastPlaced() map[string]int {
	out := make(map[string]int, len(c.placed))
	for key, list := range c.placed {
		for _, p := range list {
			turn := p.turn()
			if last, ok := out[key]; turn < len(c.replies) && (!ok || turn > last) {
				out[key] = turn
			}
		}
	}
	return out
}

// record stores the entries a pull placed.
func (c *cooldownState) record(at placement, entries []string) {
	if c.placed == nil {
		c.placed = make(map[string][]placement, len(entries))
	}
	for _, key := range entries {
		if !slices.Contains(c.placed[key], at) {
			c.placed[key] = append(c.placed[key], at)
		}
	}
}
