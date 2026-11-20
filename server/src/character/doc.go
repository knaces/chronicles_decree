// Package character owns the character manager: the global
// definitional system for personas and NPCs mixed together (spec
// §6 LLM Party participants).
//
// Contract:
//   - One definitional system: a "character" is a character sheet —
//     persona (user-side) and NPC (universe-side) are the same shape,
//     distinguished by usage not schema.
//   - Definitions live globally here; *membership* lives per-chat
//     (the party table in Chat_[ID].db) — chat owns the roster,
//     this package owns the sheets.
//   - Universe folders may ship character cards; they are imported
//     into this library on activation (source = "universe:<Name>").
//
// Dependency rule: referenced by universe (cards), chat (party
// membership) and scroll (party cast block).
package character
