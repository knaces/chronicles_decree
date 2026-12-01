# Scroll budget redesign (Simple / Traditional / Advanced)

> **Status:** archived 2026-11-27. Landed/superseded record: frozen history,
> not current behavior. Any `Remaining`, `Open questions`, `Gaps`, unchecked
> box, or deferred list below is closed or carried in [PLAN.md](../../plans/PLAN.md);
> never read it as pending work.

**Status:** Landed. Frozen record; see the banner above.

**Current behavior is summarized in [../scrollcache.md](../legacy-2026-11/narratives/scrollcache.md).**
This plan remains the budget-arithmetic design record; where it and
`scrollcache.md` differ, `scrollcache.md` describes the code.

Related: [scrollcache-identity.md](scrollcache-identity.md) (identity, TTL,
cache hints), [party-generation.md](party-generation.md) (party vs universe
payloads), [context-screen.md](context-screen.md) (inspector),
D-080 (segmented context bar), D-081 (compression as a single topic).

## 1. Goals

1. One budget model that explains itself: **hard requirements first**, then a
   context-scaled split of the remainder.
2. Two user-facing modes:
   - **Simple** with a **Traditional** preset (verbatim only).
   - **Advanced** for manual control of every allocatable part; compression
     and summaries can be disabled by configuration.
3. Make the relationship and priority order visible in the UI, not inferred
   from a dozen min/max fields.
4. Remove `min_window` entirely: the effective **MCW** is the target.
5. Feed a segmented context bar (D-080) from the same numbers the engine uses.

Non-goals: changing prompt block *order* (cache-stable), changing the party
pipeline, redesigning compression internals (see D-081), provider-specific
window semantics beyond the MCW definition.

## 2. Vocabulary

| Term | Meaning |
|---|---|
| **MCW** | Max Context Window: the effective prompt/input budget for this call. |
| **RBT** | Rebuild Turns: logical turns between forced rebuilds. |
| **INSTRUCT** | Tokens for all fixed prompt text: instructions, scenario, promptbook, party cast, post instructions. |
| **CT** | Current Turn / primary payload: the measured current turn or exchange the call is built around. Always present once the chat is running; the configured buffer is only the cache-build safety allocation. |
| **MRT** | Most Recent Turns: the last N logical rounds (user + main + party replies = one round). Configurable, **uncapped**. |
| **LORE_BUDGET** | The configurable lore ceiling: `min(lore_tokens, lore_percent·MCW)`, split into baked and transient sub-caps. A ceiling used for trimming, never subtracted directly. |
| **LB** | Actual lorebook usage: resolved entry tokens **after** trimming to the budget, plus allowed overage entries, minus unused budget. This is the only lore number in the AT formula. |
| **AT** | Available Tokens = MCW − INSTRUCT − CT − MRT − LB (never negative). |
| **V** | Verbatim bucket (recent history after MRT). |
| **C** | Compression bucket (compressed middle). |
| **R** | Reserved append headroom (new turns / triggered references between rebuilds). |
| **S** | Summary bucket (oldest history, auto-fills the remainder). |
| **s** | Context scale: `clamp((MCW − ramp_min) / (ramp_max − ramp_min), 0, 1)`. |

Naming: the original sketch called MRT/CT/post the **"Sacrifice Block"**. This
plan calls them **hard blocks**: they are reserved up front (not sacrificed),
while LB is the one that actually absorbs a deficit.

## 3. Priority order (subtraction order)

```
1. INSTRUCT   fixed instructions + post
2. CT         current turn
3. MRT        recent rounds
4. LB         lore (baked + transient)
------------------------------------------
AT = max(0, MCW − INSTRUCT − CT − MRT − LB)
```

Earlier items are guaranteed; later items absorb a deficit. **LB is the first
thing sacrificed** (lowest priority): when the hard blocks would exceed MCW,
non-`ignore_budget` lore is trimmed to the room left after INSTRUCT + CT + MRT.
If that is not enough, the oldest recent rounds are dropped, at most half of
the configured `recent_rounds` (`floor(N/2)`), until the sum fits. Only then
does the pull fail: `INSTRUCT + CT` alone over MCW, or the protected minimum
plus untrimmable `ignore_budget` lore over MCW after the round concession. The
error names the components so the user can adjust. The payload never exceeds
MCW. Reaching `AT = 0` (or a very small AT) is a warning, not an error: there
is no room for history or appends and every new turn rebuilds.
`allow_lore_overage` relaxes the lore budget, never MCW. There is no
instruction-cap setting: instructions are never silently truncated.

## 4. Allocation of AT

```
s = clamp((MCW − ramp_min) / (ramp_max − ramp_min), 0, 1)   // default 8192 / 65536

R = (0.15 + 0.05·s) · AT      // reserved append headroom
V = (0.55 − 0.10·s) · AT      // verbatim
C = (0.20 + 0.05·s) · AT      // compressed middle
S = AT − R − V − C            // summary, 0.10·AT when V/C fill
```

Shares always sum to 1.0. S is a **residual**, not a reservation: the 10% in the
table is the planned remainder when V and C fill; if V or C cannot be filled
(few turns, no compressed text yet), the leftover is usable by S, and unused
capacity simply stays free (appends can consume it until R is exhausted).
MSB (max scroll block) = AT − R = V + C + S.

| MCW | s | R | V | C | S |
|---|---|---|---|---|---|
| 8k | 0.00 | 15% | 55% | 20% | 10% |
| 16k | 0.14 | 15.7% | 53.6% | 20.7% | 10% |
| 32k | 0.43 | 17.1% | 50.7% | 22.1% | 10% |
| 48k | 0.69 | 18.5% | 48.1% | 23.5% | 10% |
| 64k+ | 1.00 | 20% | 45% | 25% | 10% |

Worked example at MCW = 48k, INSTRUCT 12k, CT 2.4k, MRT 8k,
LB = 8k actual (LORE_BUDGET 10k, no overage):

```
AT = 48000 − 12000 − 2400 − 8000 − 8000 = 17,600
R = 3,250   V = 8,458   C = 4,130   S = 1,762
```

If the lorebook had used only 3k, LB is 3k and AT would be 22,600. AT is
charged only for the 3k used; the remaining 7k of the 10k budget is simply
outside AT (it is neither added nor spent). If 13k of allowed overage sits
**above** the 10k budget, LB is 23k and AT would be 2,600 — AT only sees the
final LB, not the budget or the overage separately.

### Fill rules

1. V fills from the newest group **older than the MRT block**, newest-first,
   capped by V.
2. C fills older groups, preferring `compressed_text`, capped by C.
3. S fills from the oldest remaining groups up to `AT − R − V_used − C_used`.
4. New turns are re-allocated inside AT; triggered lore appended between
   rebuilds draws on the append budget, not on history capacity.

The current fill priority (verbatim → compressed → summary) is unchanged; only
the caps become bucket-derived.

## 5. Hard-block definitions

### MCW

```
MCW = chat context.settings.max_tokens
      ?? connection context_size
      ?? 48000 (DefaultMCW)
```

`min_window` is removed. The model maximum is informational; the target is the
configured value. Advanced users derive the effective target from the
combination (documented in the UI).

Party short-format calls keep their explicit `party_specialized` target when
enabled; otherwise they use the same MCW resolution (no chat `min_window`
fallback).

### RBT

```
RBT = chat context.settings.rebuild_turns
      ?? profile scroll.rebuild_turns
      ?? clamp(round(MCW / 4000), 4, 32)
```

A chat override always wins. The auto value is the "never think about it"
default (8k→4, 32k→8, 48k→12, 64k→16, 128k→32).

### CT

CT is the **primary payload**: the current turn/exchange the call is built
around. It is always present once the chat is running, and it is measured with
the connection tokenizer and subtracted in full as a hard requirement.

```
CT = measured primary-payload tokens                  (normal calls, regeneration, party/universe)
     ?? profile scroll.budget.current_turn_tokens     (cache-build safety reserve)
     ?? min(4000, max(512, round(0.05·MCW)))          (cache-build safety reserve)
```

The configured `current_turn_tokens` / `current_turn_percent` values are not a
per-pull fallback and are never added to the measured payload. They are a
**safety allocation for the initial cache build** (or when the cache/payload has
been lost): a small reserved slot so the first real primary payload can fit when
it arrives. Once a payload exists, CT is the actual size.

If INSTRUCT + CT cannot fit, that is a **hard error** (extreme niche). Otherwise
LB yields first; the primary payload is never dropped and the reply cap is not
silently reduced.

### MRT

`scroll.budget.recent_rounds` (default **4**). No token cap by design: recent
history is the third priority after instructions and the current message. MRT
is measured with the connection tokenizer over the last N logical rounds
(`full_round` grouping by default; `party_rows` chats group party rows
together). If MRT + the other hard blocks exceed MCW, LB starves and the
warning fires.

### Lore budget and LB

Two different numbers; keep them apart:

- **LORE_BUDGET** is the soft allocation for **regular** entries. It decides
  which regular entries are trimmed. It is never subtracted from MCW.
- **LB** is actual usage (regular entries after trimming plus every
  `ignore_budget` entry). LB is what `AT = MCW − … − LB` subtracts.

```
LORE_BUDGET = min(configured sides)
  sides:
    scroll.budget.lore_tokens                 (0 = that side ignored)
    scroll.budget.lore_percent · MCW / 100    (0 = that side ignored)
  both 0 = uncapped

static_share    = LORE_BUDGET · (100 − lore_transient_percent) / 100
transient_share = LORE_BUDGET − static_share
```

**`ignore_budget` entries are hard inserts.** Pull them first on both
placements. They are always kept and their tokens count in LB. If the hard
inserts alone exceed the allocation, regular entries get nothing and the total
may exceed LORE_BUDGET; that is allowed.

**Regular entries share the remainder with a soft split.** Static (baked)
regular entries get up to `static_share` first. Transient regular entries then
get everything left (`LORE_BUDGET − bakedUsed`), so they may exceed their own
share when static is under. Any capacity still unused goes back to static
regular entries. The split is a guide, not a hard cap; unused capacity stays
free for history and appends.

**MCW is the real ceiling.** After the trim pass, if the protected minimum
(instructions + CT + MRT + `ignore_budget` lore) exceeds MCW, the pull fails
loudly instead of returning a payload the provider would reject. Regular lore
is trimmed before that check.

`allow_lore_overage` keeps regular entries above the allocation; the excess is
actual LB and shrinks AT. `ignore_budget` entries are always kept regardless of
this setting. Underuse is not charged: if the lorebook only uses 3k of a 10k
budget, LB is 3k and AT is computed from 3k.

Between rebuilds, newly triggered references append until the append cap.
Appends are their own soft block: a reference that does not fit the append
budget is simply skipped for this turn. Transient references are **lore (LB)**,
not appends: they re-render every pull, are bounded by the remaining global
lore budget, and are included in LB when `compose` recomputes AT, so growth
from edits or new triggers shrinks history (and is charged to AT) instead of
exceeding MCW. Neither an over-cap append nor transient growth causes a
rebuild; the next structural rebuild re-plans the larger set. With `allow_lore_overage`, only the configured
append cap applies (the already-full global room is not a second cap).

## 6. Lore entries (no separate state bucket)

There is no chat-state note system and no STATE bucket. Note-like text is an
ordinary lorebook entry (chat, universe, or attached user book) and is budgeted
like any other reference: `ignore_budget` entries are hard inserts pulled first
and never trimmed, exactly like other ignore-budget lore. A chat's starred list
is only a quick-edit shortlist of references; it does not change placement or
accounting. The optional `<db>` action-writer instruction remains volatile
prompt text counted in INSTRUCT.

## 7. Rebuild and append behavior

Normal appends do not recompute buckets. The engine checks:

```
needsRebuild =
     dirty
  || new session
  || turnsSinceRebuild >= RBT
  || total_tokens + pendingAppendTokens > MCW
```

`total_tokens` is the composed payload total (static + scroll + appends +
transient lore/notes + volatile turns + post), i.e. exactly what the rebuild
check needs: instructions, transient, and the sacrifice/volatile blocks are
already counted. `pendingAppendTokens` covers turn growth since the last pull
(the new user message included). Nothing else triggers a rebuild: an over-cap
append and a lore overage are soft outcomes handled in this turn (skip/warn).

R is headroom for the blocks that arrive between rebuilds, not a trigger. A
rebuild re-plans buckets, re-caps lore, and re-summarizes; it is never caused
by an append not fitting.

### Living append cap

Rebuild lore stays bounded by the soft `LORE_BUDGET` allocation (regular
entries). Living appends are bounded by a separate cap layered on the same
ceiling:

```
append_cap = min(
    lore_append_tokens              (0 = side ignored),
    lore_append_percent × LORE_BUDGET / 100,
    LORE_BUDGET - build_lore_used   (trim mode only)
)
```

- A new reference is appended only if it fits; otherwise it is skipped for this
  turn (deferred). A deferred reference may trigger again later or be picked up
  by the next structural rebuild if it fits there. It never causes a rebuild.
- Only `ignore_budget` appends may exceed the append cap. Regular appends use
  the append budget as fluctuation headroom until the cap is reached; it is not
  a hard per-turn limit.
- `ignore_budget` references are inserted first and always append; the rest
  fill the budget in priority order.
- `(Updated)` directives for active references are corrections and always
  append; they still count against the budget for later new references.
- `lore_append_tokens` and `lore_append_percent` are both 0 only when the global
  ceiling is also uncapped; otherwise the defaults reserve 10% of `LORE_BUDGET`
  (2.5% of MCW at the default 25% ceiling).
- With an explicitly uncapped ceiling (0/0), the append percentage applies to
  MCW, so the append budget always exists.
- With `allow_lore_overage`, the global-room term is not applied: only the
  configured sides limit appends.

**Operating guidance:** aim for the allocation to sit above typical usage. The
model intentionally stops at the hard-insert / soft-split stage; finer
tuning (per-placement quotas that fight each other, dynamic rebalancing) is
deferred until real usage shows it is needed.

#### Shared-pool invariant

`LORE_BUDGET` is one soft pool shared by regular baked references, regular
transient references, and living appends:

```
regular baked + regular transient + appends <= LORE_BUDGET
```

`ignore_budget` entries are hard inserts and may push the total over the pool;
they are never trimmed. In trim mode each regular side is capped against what
the other sides already hold:

- transient: `LORE_BUDGET - baked - appends` (it may exceed its soft share)
- append: `min(append_cap, LORE_BUDGET - baked - transient - appends)`

Transient yields to appends when the pool is tight because transient is
re-rolled on every pull and renders late, while appends are already part of the
scroll section. In overage mode the pool is not trimmed; the excess is actual
LB, shrinks AT at the next rebuild, and therefore reduces the append headroom.

#### Rebuild trigger vs append headroom

R is **headroom, not a hard cap**. A rebuild is triggered by dirty state, RBT,
a new session, or `total_tokens + pendingAppendTokens > MCW`; appends may also
consume unused V/C/S capacity, so the engine does not rebuild merely because R
was exceeded. The lore ceiling is a separate trimming budget; the two limits
meet only when the composed total reaches MCW.

Warnings (non-fatal, surfaced in payload and UI):

- `hard blocks exceed MCW` (no history room; every turn rebuilds)
- `lore trimmed by N tokens (entries: …)`
- `living lore append budget deferred N entries: …`
- `recent rounds alone exceed MCW` (reduce MRT or raise MCW)
- `INSTRUCT + CT exceed MCW` (hard error; extreme niche)
- `AT below 10% of MCW` (fragmented budget)

## 8. Modes and configuration

**Sparse profile budgets.** Settings → Scroll stores only the fields the user
overrode (`sparseScroll` strips values equal to the defaults) plus `mode`. The
server overlays the fields that are present onto the merged base (shipped
defaults plus deployment `user.scroll.budget.*` overrides); omitted fields
inherit. A present `0` stays literal for the lore sides (`0` = uncapped),
`allow_lore_overage`, and `rebuild_turns` (`0` = auto); an omitted field is
never turned into zero, so switching mode cannot silently disable the lore or
append budgets.

### Simple (default)

Controls:

1. Preset: **Balanced** | **Traditional**
2. Compression: **High (keep .5)** | **Middle (.65)** | **Low (.80)** | **Off**
3. Max context window (inherits the connection; per-chat override)
4. Lore cap (tokens; blank = 25% of MCW)
5. Recent rounds (default 4)
6. Rebuild turns (Auto | manual)

### Traditional preset

- `C = 0`, `S = 0`, compression off; `V = AT − R`.
- Only verbatim text is sent (no compressed middle, no summary head).
- R is kept so appends do not rebuild every turn.
- Switching presets is non-destructive; Advanced values survive.

### Advanced

Everything from Simple plus:

- `current_turn_tokens` and `current_turn_percent`
- `recent_rounds`
- `lore_tokens`, `lore_percent`, `lore_transient_percent`,
  `allow_lore_overage`
- AT shares: `verbatim`, `compression`, `reserved`, `summary`. A key that is
  **absent** uses the formula; an explicit `0` disables that bucket. The UI
  validates `verbatim + compression + reserved ≤ 100` (summary is the remainder).
- `ramp_min` / `ramp_max` for `s` (default 8192 / 65536)
- `rebuild_turns` manual
- Per-level keep rates

Advanced can disable compression (`compression: off`, `compression share 0`)
and summaries (`summary share 0`); the bucket then collapses and the bar shows
it empty.

### Config shape (additive, shipped as `user.scroll`)

```jsonc
"scroll": {
  "turn_grouping": "full_round",
  "party_turn_grouping": "party_rows",
  "cache": { /* ttl_secs, death_secs, previous_response_id, prompt_cache_key */ },
  "lore": { /* legacy cap + compress_rate; migrated into budget on load */ },
  "budget": {
    "mode": "simple",               // simple | advanced
    "preset": "balanced",           // balanced | traditional (simple)
    "compression": "middle",        // high | middle | low | off
    "rebuild_turns": 0,             // 0 = auto (MCW/4000, clamp 4..32)
    "current_turn_tokens": 0,
    "current_turn_percent": 5,
    "recent_rounds": 4,
    "lore_tokens": 0,              // LORE_BUDGET side; 0 = ignored
    "lore_percent": 25,            // LORE_BUDGET side; 0 = ignored
    "lore_transient_percent": 40,
    "lore_append_tokens": 0,       // per-append cap side; 0 = ignored
    "lore_append_percent": 20,     // per-append cap side; share of LORE_BUDGET
    "allow_lore_overage": false,
    "shares": { /* omit a key = formula; 0 = disabled */
      "verbatim": 0, "compression": 0, "reserved": 0, "summary": 0
    },
    "ramp_min": 8192,
    "ramp_max": 65536
  }
}
```

The pre-budget `scroll.blocks` and `scroll.min_history_turns` keys are gone and
ignored on load; `scroll.lore` is carried into `budget` only when the new lore
fields are absent. Older profiles that still carry them keep working.

Per-chat override stays `chatsettings.Context` (`max_tokens`, `rebuild_turns`);
`min_tokens` is removed. Shipped defaults live in
`defaults/configs/scroll.json user.scroll.budget` with Go fallbacks in
`defaults.EnsureUser`.

## 9. Payload and API

`Payload` loses `min_window`/`target_window`/`working_tokens` and gains:

```json
"budget": {
  "mode": "simple", "preset": "balanced", "compression": "middle",
  "mcw": 48000, "scale": 0.69,
  "hard": { "instruct": 12000, "current_turn": 2400,
            "recent": 8000, "lore": 8000, "lore_baked": 6000,
            "lore_transient": 2000 },
  "lore_budget": 10000, "lore_overage": 0,
  "at": 17600,
  "targets": { "reserved": 3250, "verbatim": 8458, "compression": 4130, "summary": 1762 },
  "used": { "verbatim": 7000, "compression": 3000, "summary": 900,
            "appends": 500, "transient_lore": 1200 },
  "warnings": ["lore trimmed by 1200 tokens (entries: …)"]
}
```

`GET /chats/{id}/context` and `POST /chats/{id}/payload` both carry it. The
eventual segmented bar (D-080) reads `budget` only; it must not recompute.
`hard.instruct` is the fixed instruction text. `hard.lore` is **LB: actual
usage**. `lore_budget`
is the ceiling used to trim (`0` = uncapped); `lore_overage` is the allowed
excess included in LB. `lore_baked`/`lore_transient` are the actual split.

## 10. UI plan

- **Settings → Scroll** (new tab; the Compression tab keeps the worker knobs
  and links here): Simple/Advanced switch, preset, compression level, MCW,
  lore cap, recent rounds, RBT, plus a live preview bar and the priority list
  (INSTRUCT → CT → MRT → LB → AT).
- **Chat Settings → Context**: MCW and RBT only (no `min_tokens`), with the
  budget preview against the live chat.
- **Connection form**: remove `min_window`; `context_size` remains the
  model-limit input.
- **Chat History header**: D-080 segmented bar (hard blocks + V/C/R/S with
  used/total, hover/click breakdown).
- **Warnings**: the context meter and History header show a persistent
  indicator when `budget.warnings` is non-empty.
- **Traditional**: selecting it hides compression/summary controls.

## 11. Implementation plan (clean, phased)

1. **Planner core** (`scroll/budget.go`, pure):
   - `Plan(mcw, s, hard, cfg) Budget` with clamped inputs, targets, warnings.
   - Unit tests at 8k/16k/32k/64k/128k, deficit, zero AT, traditional,
     advanced disables.
2. **Config + defaults**:
   - `defaults.User.Scroll.Budget`, `defaults/configs/scroll.json`, per-chat
     `chatsettings.Context` (drop `MinTokens`).
   - Remove `api.ChatOptions.MinWindow` + validation + `minWindowOf`.
3. **Wire the engine**:
   - `rebuild.go`: resolve MCW (chat → connection → default); drop min window.
   - `allocate.go`: bucket caps from `Plan`; V/C/S fill; R headroom.
   - `payload.go`: budget object, drop old window fields.
   - `engine.go`/`types.go`: remove `MinWindow`/`DefaultMinWindow`; rename
     `maxWindow` to `mcw`; RBT auto.
   - `chat/prompt.Budget` stays as the final hard-limit trimmer for
     party/universe/image payloads; it is not the scroll planner and keeps its
     own tests.
4. **Accounting + warnings**:
   - INSTRUCT/CT/MRT/LB measured once per rebuild.
   - Rebuild predicate with live totals; lore append policy; deficit warnings.
5. **Compression**:
   - Level → keep-rate; `off` disables the worker and `C`; worker targets the C
     budget. Revisit compression as its own topic (D-081).
6. **UI**:
   - Settings → Scroll, Chat Settings → Context, connection form cleanup,
     context inspector, D-080 bar, warnings.
7. **Docs + tests**:
   - Update `docs/systems.md`, `docs/plans/scrollcache-identity.md`,
     `party-generation.md`, `AGENTS.md`, `readme.md`, generated docs.
   - Remove stale min-window references and tests.

### File touchpoints

Server: `api/types.go` (MinWindow removal), `scroll/{types,engine,rebuild,allocate,refs,contributors,payload}.go`, `scroll/budget.go` (new), `chatsettings/context.go`, `defaults` types/loader, `defaults/configs/scroll.json`, `chat/prompt` budget callers, `httpapi` payload routes (no shape change beyond the payload), `docs` references.

UI: `settings-scroll` (new), `settings-compression` (link), the chat-bar **Context** button + `context-inspector` child window, `chat-connection`/connection form (remove min window), `state/context.ts` types, D-080 component.

Tests: `scroll/budget_test.go`, `scroll/allocate_test.go`, `scroll/engine` integration, `chatsettings`, `defaults`, `chat/prompt`, UI settings/bar tests.

## 12. Test matrix

- Planner math at each scale; shares sum to 1; S residual.
- Deficit: LB starts at 0 and AT stays 0; warning text; no panic.
- First turn: on a normal call or regeneration, CT is the measured primary
  payload and is subtracted as a hard requirement; the buffer only exists so
  the initial cache build can fit that payload when it arrives. LB yields
  first. If INSTRUCT + CT cannot fit, that is a hard error, not a soft warning.
- Traditional: no compressed/summary blocks even when data exists.
- Advanced: compression share 0, summary share 0, custom shares.
- Append vs rebuild: appends are bounded by the append budget; an over-cap
  reference is skipped until the next structural rebuild (R is headroom, not a
  trigger).
- Lore: baked/transient split, transient sub-cap, overage flag, dropped names,
  underuse is not charged (LB ≠ budget), and overage is LB **above** the budget.
- Starred lore: ordinary entries; `ignore_budget` keeps a note untrimmed, with
  no separate STATE bucket.
- Payload: exact budget keys; UI never recomputes.
- MCW resolution: chat override > connection > default; no `min_window` anywhere.

## 13. Decisions / open points

1. **MCW semantics:** assumed the prompt/input budget. If a provider's window
   is shared with the reply, the adapter should subtract the effective reply
   cap before planning (`MCW_effective`). Confirm.
2. **`party_specialized.min_window`:** a separate party payload window. Keep
   for now; rename to `target_window` later to avoid the word "min window".
3. **Compression levels:** High = keep 50%, Middle = 65%, Low = 80%; Off
   disables compression. Revisit as a single topic (D-081).
4. **Ramp bounds:** 8k–64k linear. Larger models pin at s=1; revisit if 128k+
   needs further scaling.
5. **No instruction cap.** Instructions and `ignore_budget` lore are never
   silently truncated. The protected-minimum error names the components when the
   prompt cannot fit, so the user can trim deliberately.
6. **CT is the primary payload, measured.** There is always a primary payload
   once the chat is running (reply, regeneration, party, universe). Measure it
   and subtract it in full. The configured buffer is only a safety allocation
   for the initial cache build (or a lost cache) before that payload exists; do
   not add it to the measured CT and do not grow a reserve. LB yields first. If
   INSTRUCT + CT cannot fit, that is a **hard error** (extreme niche), not a
   warning.

## 14. Deferred / follow-ups

- **D-081**: full compression topic (levels, chunking, browser vs server,
  LLMLingua, keep-rate vs C-bucket interplay).
- **D-080**: segmented context bar (uses the `budget` payload).
- **D-082 (resolved 2026-11-19)**: layered lore caps — the global
  `LORE_BUDGET` stays the build ceiling, and `lore_append_tokens` /
  `lore_append_percent` add a per-append cap; over-cap new appends defer to the
  next rebuild.
- **CT (resolved 2026-11-19)**: CT is the measured primary payload (newest user
  message); the configured buffer is only the cache-build safety reserve when
  no user turn exists. INSTRUCT + CT overflow is a hard validation error.
- D-079: About/version row.
