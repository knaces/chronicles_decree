package scroll

import (
	"reflect"
	"slices"

	"chronicles-decree/server/internal/lore"
)

// sharePrefix lets an entry that is about to rebuild take over the prefix that
// another call of the chat already sent to the same provider. A party member or
// a universe reaction then reads the scene's cached prompt instead of paying
// for its own. An entry whose own prefix is current keeps it. The caller holds
// the lock.
func (e *ScrollEngine) sharePrefix(entry *entryState, res pullContext, conn ConnectionSnapshot) {
	if !profileIncludesStaticPrefix(res.profile) {
		return
	}
	rows := res.snap.Rows
	budget := connectionBudgetConfig(conn)
	rbt := ResolveRebuildTurns(budget, res.mcw)
	groups := len(GroupRows(rows, res.grouping))
	current := func(s *entryState) bool {
		return s.built && !s.dirty && s.leadsRows(rows) && s.sameSizes(res.mcw, budget, encodingOf(conn)) && (rbt <= 0 || groups-s.groupsAtRebuild < rbt)
	}
	if current(entry) {
		return
	}
	var static []Block
	var entries []lore.Entry
	var source *entryState
	for key, s := range e.entries {
		if key == res.key || key.ChatID != res.key.ChatID || key.ProviderIdentity != res.key.ProviderIdentity ||
			key.Grouping != res.key.Grouping || !profileIncludesStaticPrefix(key.Profile) ||
			!current(s) ||
			(res.cacheCfg.TTLSecs > 0 && res.now-s.cacheActivity > int64(res.cacheCfg.TTLSecs)*1000) {
			continue
		}
		if source != nil && !newerPrefix(s, source) {
			continue
		}
		if entries == nil {
			static = buildStaticBeforeLore(res.snap, res.surface, res.count)
			entries = collectLoreEntries(res.snap, res.surface)
		}
		if s.sameStatic(static) && s.loreFits(entries, res) {
			source = s
		}
	}
	if source == nil {
		return
	}
	own := *entry
	*entry = *cloneEntry(source)
	entry.key = own.key
	entry.cacheActivity, entry.createdAt = own.cacheActivity, own.createdAt
	entry.deathAt, entry.deathSecs = own.deathAt, own.deathSecs
	entry.response = ResponseChain{}
}

// newerPrefix orders candidates: the latest build, then a fixed key order so
// the choice never depends on map iteration.
func newerPrefix(a, b *entryState) bool {
	if a.groupsAtRebuild != b.groupsAtRebuild {
		return a.groupsAtRebuild > b.groupsAtRebuild
	}
	if a.key.Profile != b.key.Profile {
		return a.key.Profile == ProfileScene || (b.key.Profile != ProfileScene && a.key.Profile < b.key.Profile)
	}
	return a.key.ScopeID < b.key.ScopeID
}

// sameSizes reports whether the entry was built for this context size and split,
// counted with the same tokenizer.
func (e *entryState) sameSizes(mcw int, budget ScrollBudgetConfig, encoding string) bool {
	return e.maxWindow == mcw && e.encoding == encoding && reflect.DeepEqual(e.budget, budget)
}

func encodingOf(conn ConnectionSnapshot) string {
	if conn.Tokenizer == nil {
		return ""
	}
	return conn.Tokenizer.Encoding()
}

// leadsRows reports whether the rows the scroll section covers still lead the
// chat and say what was placed. Derived text counts only where it was placed,
// as in ApplyChange.
func (e *entryState) leadsRows(rows []Row) bool {
	n := len(e.prefixRows)
	return n <= len(rows) && slices.EqualFunc(e.prefixRows, rows[:n], func(placed, now Row) bool {
		return placed.ID == now.ID && placed.Role == now.Role && placed.Text == now.Text &&
			(!e.derivedRowIDs[now.ID] || placed.Summary == now.Summary) &&
			(!e.compressedRowIDs[now.ID] || placed.CompressedText == now.CompressedText)
	})
}

// sameStatic compares the static section before the baked lore.
func (e *entryState) sameStatic(static []Block) bool {
	own := e.staticBlocks
	if n := len(own); n > 0 && own[n-1].Source == SourceLorebookBaked {
		own = own[:n-1]
	}
	return slices.EqualFunc(own, static, func(a, b Block) bool {
		return a.Source == b.Source && a.Role == b.Role && a.Text == b.Text
	})
}

// loreFits reports whether every lore entry already placed may appear on the
// pulled surface.
func (e *entryState) loreFits(entries []lore.Entry, res pullContext) bool {
	allowed := make(map[string]bool, len(entries))
	for _, entry := range entries {
		allowed[loreRef(entry)] = entry.Surfaces.Includes(res.surface)
	}
	for ref := range e.sentLore {
		if !allowed[ref] {
			return false
		}
	}
	return true
}
