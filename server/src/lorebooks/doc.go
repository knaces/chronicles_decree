// Package lorebooks owns the lorebook engine.
//
// One engine, four homes: global (G3) and user (G4) in App_Core.db,
// universe-loaded (G2) in the card, and per-chat (G1) in Chat_[ID].db.
// Same shape everywhere; lorebookmgr owns cross-home CRUD.
//
// Entries are keyed by name. Every field except description has a
// documented default (see Spec.Normalize); a missing keyword block means
// an empty keyword list.
// Conditions are OR'd in priority order: turn-count cadence → keyword/BM25
// → probability. The first satisfied condition triggers; an entry with no
// configured conditions is always-on (the deliberate default — a silent
// entry is more error-prone; on_turn_count: 1 spells it explicitly).
// Enabled, scope text, the match window/cooldown, turn type, and recursion
// bound what a condition scans or when it may fire, not whether a match is
// required. Probability is a trigger path (last priority) and always places
// the reference in the transient block.
//
// Tags ([G#,R#]) are short LLM anchors: G = home group, R = the entry's
// table id (universe: 1-based card index).
//
// Dependency rule: consumed by scroll for reference placement. Pure
// package: no storage/scroll imports.
package lorebooks
