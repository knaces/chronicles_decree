# ScrollCache engine

**Status: implemented; this is the authoritative current description (2026-11-23).**
Detailed companion to [subsystems/prompting.md](subsystems/prompting.md); it
folds into that page at its verification pass (D-154).
Design records: [plans/scroll-budget.md](plans/scroll-budget.md) (budget
arithmetic), [plans/scrollcache-identity.md](plans/scrollcache-identity.md)
(cache identities), [plans/party-generation.md](plans/party-generation.md)
(party/universe prompts). Those plans are historical records; where they and
this page differ, this page describes the code.

## Model in one paragraph

The Scroll is a **read-only** context engine. Chat writes turns, the background
compressor writes `compressed_text`, and the engine composes the provider
payload on each pull (`GET /chats/{id}/context`, and the reply pipeline). It
never writes chat state. A pull is either a **rebuild** (everything re-derived)
or an **append** (the fixed prefix is kept and new content is added). The
payload is ordered for KV-cache reuse: static → scroll → transient → volatile.

## Terms

| Term | Meaning |
|---|---|
| **MCW** | Max Context Window. `context.settings.max_tokens` → connection `context_size` → 48000. 0 means unset. It is a hard ceiling: the emitted payload never exceeds it. |
| **INSTRUCT** | All fixed prompt text: card instructions, promptbook, scenario, chat defines, party cast, post instructions, action writer, grouping delimiters. |
| **CT** | Current turn: the measured current exchange (the newest user prompt and its replies so far). A configured buffer is only the cache-build reserve before it exists. |
| **MRT** | Most Recent Turns: `recent_rounds` logical groups, verbatim, newest. |
| **LB** | Lore usage: the actual lorebook tokens included in this payload (baked + transient), never the ceiling. |
| **AT** | `max(0, MCW − INSTRUCT − CT − MRT − LB)`, the history budget. |
| **R** | Append headroom reserved inside AT. |
| **V / C / S** | Verbatim history / compressed middle / summary head, filled from AT − R. |
| **LORE_BUDGET** | The lore ceiling (`lore_tokens` and/or `lore_percent` of MCW). A trimming budget, not a hard block. |
| **Append budget** | A separate cap for references added between rebuilds (`lore_append_tokens` / `lore_append_percent`). |
| **RBT** | Rebuild Turns: `context.settings.rebuild_turns` → `scroll.budget.rebuild_turns` → `clamp(round(MCW/4000), 4, 32)`. |
| **TTL / death** | `scroll.cache.ttl_secs` (idle: rebuild and start a new provider chain) and `death_secs` (evict the cache entry). |

## Rebuild vs append

### Rebuild (full)

Triggered by any of:

- the cache is not built, or marked dirty (edits, settings, lorebook deletes);
- a **new session**: more than 5 minutes since the last activity, keepalives included;
- `turnsSinceRebuild >= RBT`;
- `total_tokens + pending > MCW` — `total_tokens` is the last composed payload
  and `pending` counts every turn newer than the last pull, **including the new
  user message**.

A rebuild re-derives everything: static contributors, lore evaluation
(baked/append/transient), MCW/RBT, the V/C/S allocation, and the fit policy. It
clears the living appends and deferred list, so references are re-planned from
the current state. This is the only place where content is recomputed from
scratch and where history is reorganized.

### Append (no rebuild)

When no rebuild trigger fires, the static prefix stays as built. The engine:

- re-rolls transient references (they are re-evaluated every pull);
- evaluates normal lore triggers for the new turns only;
- appends references that fit the **append budget**;
- recomposes the scroll/volatile blocks from the DB turns (buckets are
  recalculated, but static content is not re-derived).

Deferred references, a lore overage, or an over-budget append **never cause a
rebuild**. Deferred simply means "not in this turn": it may trigger again next
turn, be picked up by the next scheduled rebuild if it fits there, or never
make it because the lore set is too large. This is what makes lore a
nice-to-have rather than a hard requirement.

### The window check

`total_tokens + pending > MCW` is the one content check that the new message can
trigger. It is the honest signal that the current scene no longer fits the
window; the rebuild then applies the fit policy below.

## Budget and fit policy

Hard blocks are subtracted in priority order:

```
AT = max(0, MCW − INSTRUCT − CT − MRT − LB)
R  = (0.15 + 0.05 s) · AT
V  = (0.55 − 0.10 s) · AT
C  = (0.20 + 0.05 s) · AT
S  = AT − R − V − C
s  = clamp((MCW − 8192) / (65536 − 8192), 0, 1)
```

`user.scroll.budget` picks Simple (formula), Traditional (verbatim only), or
Advanced (explicit shares; 0 disables a bucket). S is the residual.

**When the hard blocks do not fit** (rebuild only):

1. `INSTRUCT + CT > MCW` → hard error. Nothing can be trimmed.
2. Otherwise LB is soft and goes first: non-`ignore_budget` lore is trimmed to
   the room left after INSTRUCT + CT + MRT (baked and transient).
3. If it still does not fit, the oldest recent rounds are dropped, at most
   **half** the configured `recent_rounds` (`floor(N/2)`).
4. If it still does not fit, the error names the protected minimum plus
   untrimmable `ignore_budget` lore; only that configuration fails.

`AT = 0` or a very small AT is a **warning**, not an error: there is no room for
history or appends and every new turn rebuilds. `allow_lore_overage` relaxes
the lore budget only; it never lifts MCW.

## Lore at runtime

Lore is soft except for entries marked `ignore_budget`.

**Placements**

- **Baked** (`SourceLorebookBaked`, static): matched at rebuild, cached with the
  prefix.
- **Append** (`SourceLorebookAppend`, scroll section): matched by new turns
  between rebuilds, bounded by the append budget.
- **Transient** (`SourceLorebookTransient`, late section): `transient: true` or
  probability-fired references, re-rolled every pull, ordered by priority.
- **G5**: character `description`/`notes`/`entries` enter the same pipeline.

**Rendering**

An accepted `compressed` form replaces the description in the prompt;
matching still uses the original description. Universe and character-sheet
renderings expand `{{self}}` in both forms, and a character entry keeps its
`Name:` / `Name / entry:` line in the compressed form. Chat and user books
leave `{{self}}` literal (it is authored for the entity, not the chat).

**Trigger methods** (per entry, first success wins): turn cadence → keyword →
score → probability.

- **Cadence** counts universe main responses (greeting = turn 0); `1` fires
  every turn, `2` on 0/2/4, `0` disables.
- **Keyword** is substring/fuzzy matching over the scoped text (chat window,
  instructions, active party, or the lore corpus).
- **Score** (BM25) is a pass-0 method only; it is not re-run during recursion.
- **Probability** is rolled at most **once per entry per pull**, never in a
  recursion pass. It is evaluated last for a non-transient entry (success makes
  it transient); an already-transient entry rolls first, because placement
  cannot change and a hit skips keyword/score work.
- **Recursion** is keyword-only and SillyTavern-style: pass 0 evaluates every
  method; pass N re-tests keyword matches against the text activated in
  **earlier** passes (a pass's matches feed the next, so results do not depend
  on entry order). `recursion_max` counts extra passes (0 disables), and
  `recursion_only` waits for a pass. Score is not recursed; a matched entry is
  never re-tested. `recursion_only` requires keywords, cannot exceed
  `recursion_max`, and cannot be combined with probability or `on_turn_count`.

**Budgets**

- `LORE_BUDGET` is a ceiling shared by baked and transient lore. Baked is
  selected first in priority order; transient uses the remainder (the
  `lore_transient_percent` value is a soft split). `ignore_budget` entries are
  always kept and may exceed the ceiling.
- **Appends** have their own cap: `min(lore_append_tokens,
  lore_append_percent × LORE_BUDGET, remaining ceiling)`. With an explicitly
  uncapped lore ceiling (0/0) the percentage applies to MCW, so the append
  budget always exists. `ignore_budget` references are inserted first and may
  exceed the cap; the rest fill the budget in priority order. `(Updated)`
  directives always append.
- The ceiling has **one implementation**, `LoreBudgetFor`: `lore_tokens` is
  clamped to 0–64000, `lore_percent` to 0–80, the percent side is rounded to
  the nearest token, and both zero means uncapped. The engine and the
  Settings / `/scroll/preview` number share it, so they cannot drift.
- The **window fit** above still applies to `ignore_budget` lore: it may exceed
  the lore budget, not MCW.

## Identity caches

Each chat owns one cache per **identity** = resolved base URL + secret account
+ model. Party short-format payloads use a separate `\x00party` entry. A
different model always starts a different cache.

Each entry carries `prefixHash`, `promptCacheKey`, `previousResponseID`,
`lastTurnID`, activity/TTL/death timestamps. The provider request gets
`prompt_cache_key` (derived from chat + identity + prefix hash) and, when
usable, `previous_response_id`.

**Response-id gate.** An id is stored with the prefix hash that produced it and
is reused only while that hash still matches the payload being sent. A rebuild
or any prefix change drops it. TTL expiry also drops it even if the rebuilt
prefix is identical: the provider has likely evicted the response. Closing a
chat marks entries stale; `death_secs` evicts them. Once `death_secs` passes
with no pull, the next pull drops the whole engine (a manager-level sweep runs
at most once a minute) and rebuilds from the database; `death_secs = 0` keeps
engines until the chat is forgotten.

**Piggyback vs specialized.** A party or universe reaction on the chat identity
with `party_specialized` off shares the main prefix and uses the main entry. A
specialized reaction (different identity, or `party_specialized` on) uses the
party payload and therefore neither reads nor writes a provider id: its short
prompt is not the tracked prefix. Image textgen never touches provider ids.

## Invalidation

Managers publish after a committed write on the space change bus
(`server/src/notify`); the Scroll subscribes once:

- chat-scoped lorebook entry edits keep the append/update path;
- character, promptbook, universe, profile, and whole-book writes invalidate
  every open engine;
- `PUT /user` invalidates the static prefix;
- deleting or disabling a baked reference forces a rebuild (the only lorebook
  change that does).

Route handlers never decide what to invalidate.

## Prompt order and grouping

The block order is cache-critical and owned by one ordered contributor slice
(`scroll/contributors.go`); it is never sorted at runtime and a golden test
pins it.

1. **Static:** card instructions → card example → promptbook `instruction`
   entries (profile then chat) → scenario instruction → chat defines → party
   cast (names only) → baked references.
2. **Scroll:** summary head → compressed middle → verbatim base → living
   appends.
3. **Transient:** transient and probability references.
4. **Volatile:** action writer → newest turns (CT/MRT) → post instructions
   (card/scenario/promptbook post) → final instruction.

`chat/prompt.Messages` is the only block→message transform (macros,
request-side regex, party speaker tags, role clamping, same-role merge, and the
configurable final-instruction role). Instruction grouping wraps the four core
groups in `user.config.instruct_grouping` delimiters.

## Diagnostics

`GET /chats/{id}/context` returns the payload plus the `budget` report: MCW,
scale, `hard` (instruct/current/recent/lore), `lore_budget`, `lore_overage`,
`at`, `targets` (R/V/C/S), `used`, `summary_on`, and `warnings`. Warnings are
non-fatal:

- hard blocks use all tokens / history has no room;
- lore trimmed to fit the window;
- recent rounds trimmed to fit the window;
- an append was deferred by the append budget;
- AT below 10% of MCW.

The context inspector renders this report; the UI never recomputes the budget.
The debug payload preview additionally reports `tail_tokens`,
`budget_trimmed`, and `budget_over` for the final provider body.

## Configuration

| Key | Where | Effect |
|---|---|---|
| `context_size` | connection chat params | MCW for calls on that connection |
| `context.settings.max_tokens` | chat settings | per-chat MCW override |
| `context.settings.rebuild_turns` | chat settings | per-chat RBT |
| `scroll.budget.mode` / `preset` / `compression` | profile | allocation mode, preset, compression level |
| `scroll.budget.shares` | profile | Advanced V/C/R/S weights |
| `scroll.budget.recent_rounds` | profile | MRT size |
| `scroll.budget.lore_percent` / `lore_tokens` | profile | LORE_BUDGET (0/0 = uncapped) |
| `scroll.budget.lore_transient_percent` | profile | transient soft split |
| `scroll.budget.lore_append_percent` / `lore_append_tokens` | profile | append budget |
| `scroll.budget.allow_lore_overage` | profile | lore may exceed LORE_BUDGET, never MCW |
| `scroll.budget.rebuild_turns` | profile | profile RBT default |
| `scroll.cache.ttl_secs` / `death_secs` | profile | idle rebuild / eviction |
| `scroll.cache.previous_response_id` / `prompt_cache_key` | profile | cache-hint modes (`auto|on|off`) |

Profile budgets are sparse: Settings → Scroll stores only overridden fields plus
`mode`. The server overlays present fields on the merged base (shipped plus
deployment overrides) and treats a present `0` as literal for the lore sides,
`allow_lore_overage`, and `rebuild_turns`; omitted fields inherit.

## Not part of the engine

- No state-note table and no STATE bucket: note-like text is an ordinary
  lorebook entry (starred entries are a shortlist of references).
- No separate target window; MCW is the only window.
- No lore "cooldown" field; transient pacing is a future deferral (D-124).
- No per-turn payload reordering: the contributor order is fixed.

## Code map

| File | Responsibility |
|---|---|
| `scroll/engine.go` | manager, engine lifecycle, cache entries, prompt-cache key/response-id state, payload snapshot |
| `scroll/rebuild.go` | pull decision, rebuild, append roll, compose, fit policy |
| `scroll/allocate.go`, `scroll/allocate_budget.go` | window arithmetic, turn grouping, V/C/S allocation |
| `scroll/budget.go` | budget math, shares, targets, warnings |
| `scroll/lore.go`, `scroll/characters.go`, `scroll/refs.go` | lore triggers, appends, transient, G5, settings refs |
| `scroll/contributors.go` | the ordered static/volatile contributor list |
| `lorebooks/` | pure trigger engine (spec, evaluate, render) |
| `chat/prompt/` | block→message transform and tail budget |
