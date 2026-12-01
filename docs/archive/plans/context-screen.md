# Plan — Context screen (tabs + budget & compression settings)

> **Status:** archived 2026-11-27. Landed/superseded record: frozen history,
> not current behavior. Any `Remaining`, `Open questions`, `Gaps`, unchecked
> box, or deferred list below is closed or carried in [PLAN.md](../../plans/PLAN.md);
> never read it as pending work.

**Status:** Landed 2026-11-17. Frozen record; see the banner above.

**Implementation notes**

- `chat-menu` has a **Context** button next to **Chat settings**; the Global
  dropdown no longer carries the item. `?window=context` still works from
  the panel's pop-out.
- `context-inspector` uses `ui-tabs` (Settings / Static / Volatile). Static
  = `static` + `scroll`; Volatile = `transient` + `volatile`; the host
  scrolls.
- New chat settings keys `context.settings` and `compressor.settings`
  (`chatsettings`), written by `PATCH /chats/{id}` through
  `ContextSettingsPatch` / `CompressorSettingsPatch` (validated, sparse
  `clear`), exposed raw in `SessionInfo.context` / `.compressor`.
- Scroll resolves the budget per pull: chat max tokens → connection
  `context_size` → manager window; chat rebuild turns → manager RB. The
  engine stores the resolved RB so pull checks, compose, and payload
  metadata agree.
- The browser compressor merges the chat override over the profile config
  (`effectiveCompressorConfig`); `CompressorRuntime` subscribes to the store
  and restarts/updates the loop when the effective config changes.
- Tests: chat settings round-trip/clear/validation, scroll budget override,
  context tab split, effective compressor merge, menu/inspector DOM tests.

## Goal

Promote the context inspector from a Global-dropdown/child-window
diagnostic to a first-class chat surface next to **Chat settings**, and
let the user tune the window from it.

- **Menu:** a **Context** button sits next to **Chat settings** in the
  chat bar. The Global dropdown no longer carries "Context window"; the
  `?window=context` child window stays available from the panel's pop-out.
- **Tabs:** `Context` screen has three tabs (shared `ui-tabs`):
  - **Settings** — budget and compression overrides.
  - **Static** — `static` + `scroll` blocks (cached prefix + history).
  - **Volatile** — `transient` + `volatile` blocks (dynamic refs,
    latest turns, post instructions).
  Each tab scrolls independently (the host keeps `min-height: 0`,
  `overflow: auto`).
- **Settings tab:**
  - **Max context window** — per-chat MCW override (blank inherits the
    connection's `chat.context_size`, else the 48k default).
  - **Max turns for rebuild** — per-chat RBT override (blank inherits
    `scroll.budget.rebuild_turns`, then auto by MCW).
  - **Chat compression** — chat-scoped override of the browser
    compressor: enabled (inherit/on/off), rate, keep-newest turns,
    minimum characters, model. Blank = inherit the profile setting.
  - Reset actions return each block to inherited values.
  Effective values shown as placeholders come from the pulled payload
  (`max_window`, `rebuild_turns`).

## Server

- `chatsettings` keys: `context.settings` (JSON `{max_tokens,
  rebuild_turns}`) and `compressor.settings` (opaque sparse object).
- `chat.SettingsPatch` gains `context` and `compressor` patches
  (pointer fields + `clear`); validated (max tokens ≥ 0, rebuild turns
  1..256) and written with the existing single-transaction settings
  write.
- `SessionInfo` exposes the raw overrides (`context`, `compressor`) so
  the UI can prefill and offer reset; effective budget values stay in
  the Scroll payload.
- `scroll` resolves the budget per pull:
  `effective_max = chat context.max_tokens → connection context_size →
  manager MaxWindow`; `effective_rb = chat rebuild_turns → manager
  RebuildTurns`. The engine stores the resolved RB so `snapshot`,
  rebuild checks, and roll-append all agree.
- Compression is client-side (the browser worker) plus an optional per-profile
  server worker; the chat override and the profile default
  (`user.config.compressor`) persist the settings.

## WebUI

- `chat-menu.ts`: Context button next to Chat settings; drop the Global
  entry (the command `open-context` already exists).
- `context-inspector.ts`: `ui-tabs` (settings/static/volatile), the
  settings form, per-tab block lists (reuse the existing row rendering),
  refresh/pop-out/close in the header.
- `api/client.ts`: `updateChat` settings patch method (context +
  compressor) if not already exposed.
- `state/compressor.ts` / `compressor-runtime.ts`: an
  `effectiveCompressorConfig(profile, chatOverride)` merge, and the
  runtime re-applies it when the active chat or its override changes.
- `api/types.ts`: `ContextSettings`, `CompressorSettings` (chat raw
  overrides + patch), `SessionInfo` fields.

## Tests

- Go: settings patch validation/round-trip; scroll budget resolution
  (chat override beats connection; cleared override inherits); payload
  metadata reports the effective RB.
- WebUI: effective compressor merge (profile-only, chat override, clear);
  context tab block splitting helper.
- Manual: open Context from the bar, edit max tokens/RB, save, refresh
  the payload and see the new budget; compression toggle at chat level
  leaves the profile untouched.

## Related investigation — trigger evaluation cost

Lorebook evaluation re-runs `textmatch.Keywords` per entry per pull.
Today every check calls `strings.ToLower` on the scoped text (and
`words()`/Levenshtein for fuzzy/BM25), so N entries mean N lowercased
copies of the same context text.

Findings and direction:

- Persisting a lowercase copy **per entry** is the wrong trade (space
  scales with entries × context size, and the context changes every
  pull).
- A **rolling per-pull cache** is the right shape: prepare each distinct
  scoped text once per evaluation (key: scope flags + match window +
  turn type + recursion corpus) and reuse the lowercased text/token
  view across entries.
- Keep it optional/behind the pure `textmatch.Prepared` seam so retrieval
  (D-031) can reuse it; existing `Keywords`/`BM25` stay as the simple
  entry points.
- Measure before adding bounded-window truncation: the common case is
  entries sharing defaults, where one prepared text replaces N copies
  with no extra retained space.

**Landed 2026-11-17:** `textmatch.Prepared` (lowercase + lazy token view)
and `lorebooks.Evaluate`'s per-pull `map[scopeKey]*Prepared` cache, with
one-shot `Keywords`/`BM25` delegating to `Prepare`. `Entry.Triggered`
still prepares once per call for the single-entry paths (append/update
scan), so behavior is unchanged. Tests pin Prepared == one-shot results.
