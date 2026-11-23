# Plan — Generic LLM instruction & parse framework

**Status:** first slice landed 2026-11-20 (FH-22, D-052); the regex/COT
command slice landed 2026-11-22. `server/src/action/` is the registry; `<db>`
and `<state>` are its built-in actions, and guided card generation landed
separately through `POST /guided/card` (D-053). The two-section rule model,
streamed block gating, `/db`/`/lastreply`, reply-context macros, and the COT
migration are live in [stream-actions-and-db.md](stream-actions-and-db.md).
Remaining work is additional actions (expressions D-056, trackers) and the
scripting seam.

## Motivation

Several features share one shape: **send instructions to a connection, get a
structured reply, parse it, and dispatch a side effect**:

- `<preplan>` history state tracking (bespoke at the time; now a seeded from-provider rule)
- `<state>` model-written chat notes (rank 29, bespoke)
- future character expressions (`<expression name="angry"/>`)
- inventory/scene/quest trackers
- dice/roll declarations
- guided universe/character generation (D-053)

Today each is its own regex + handler. A generic framework avoids a fourth
and fifth bespoke parser and gives user-extensible behavior later.

## Shape

- A registered **action** describes one instruction:
  - `Tag` (e.g. `state`, `expression`, `inventory`)
  - `Instruction` builder (prompt block text; may depend on chat/entity state)
  - `Parse(block string) (payload, error)` (strict, bounded)
  - `Apply(ctx, chatID, payload) error` (handler; may emit events)
  - `Scope` (main reply only / party reactions / own connection)
- After the main stream, the pipeline strips known blocks in a fixed order,
  records extracted metadata, then applies handlers that are enabled for the
  chat. The `<preplan>` anchor is a separate from-provider rule today; `<state>`
  and `<db>` are the built-in actions.
- Registry + per-action enable/toggle in chat settings; unknown/disabled
  actions are stripped or left visible by policy (decide per action).
- The first slice wrapped the two existing blocks (`preplan`, `state`) as
  built-in actions without changing wire output, proving the seam; `preplan`
  later moved to the seeded rule.

### Landed slice

`action.Action{Tag, MainOnly, Parse, Apply}` + `action.Run(ctx, text, actions,
req) → {Visible, Blocks, Errors}`. Blocks are stripped only for registered
tags (unknown tags stay visible), in slice order, and a parse/handler failure
is collected instead of discarding the reply. `chat/actions.go` holds the
ordered built-ins: `<db>` is strip-only (its command bodies run after the draft
exists, gated by the chat `actions.db` toggle) and `<state>` is `MainOnly`
(parses `## Name` sections through `chatsettings.ParseStateSections`, writes
enabled writable notes). The syntax lives once in `action.Pattern`; the
`<preplan>` COT anchor is now a seeded from-provider rule, not an action.

Still open: a generic per-action instruction builder (the `<db>` text is the one
volatile action-writer contributor today), additional actions (expressions,
trackers, guided generation), and the Risor seam. Per-chat action toggles are
live (`actions.db`).

## Scripting seam (future)

Risor (or a comparable embedded script engine) can implement user-defined
actions: the prompt instruction, parser, and handler are script functions with
a small capability API (select an expression image,
append a log event). Keep the Go registry authoritative: scripts register
actions, not replace the pipeline. This is deliberately deferred until the
built-in action shape is stable.

## Non-goals

- Not a general agent/tool-calling protocol in this plan; it is a bounded
  reply-block contract around one generation.
- Not a reason to make every prompt block an action: static instructions,
  lorebooks, and history stay on the Scroll contributor path.

## Related

- Expressions: [entity-images.md](entity-images.md) (tagged galleries + a
  selection hook) and D-056.
- Lorebook entries: tracking text is an ordinary entry now (the former
  model-written state-note `<state>` action was removed with D-125).
- `<db>` is the only built-in action remaining.
