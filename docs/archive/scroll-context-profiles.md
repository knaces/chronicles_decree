# Context Window Profiles & Scroll Allocation

> **Superseded (2026-11-19):** the allocator/budget model here (MT/AW split,
> fixed min/max profiles, VB/CB branches) is replaced by
> [scroll-budget.md](../plans/scroll-budget.md): hard requirements (INSTRUCT/CT/MRT/LB)
> first, then a context-scaled AT split (V/C/R/S) with Simple/Traditional/
> Advanced modes and `min_window` removal. Kept as the design record; the
> profile catalog survives only as historical input (the new model auto-scales
> instead of shipping per-size profiles). `volatile_turns: continuous` and the
> Traditional idea carry over.

Status: **archived / superseded** (was: proposed for review 2026-11-19).

This document replaces the ad-hoc `user.config.scroll.blocks` defaults with
**context window profiles** — complete, coherent window configurations — and
aligns the Scroll allocator with the reviewed design (MAX branch fills, MT/AW
partition, no summary floor, no compression in Traditional).

Related: [scrollcache-identity.md](../plans/scrollcache-identity.md) (cache identity and
lifecycle), `templates/defines/` (new empty folder for shipped definitions),
`docs/systems.md` § Scroll.

---

## 1. Why

The current implementation budgets everything (static block, history, and the
volatile tail) against one `min_window` number, fills each bucket to the
**smaller** of its token/turn caps, and has no way to express "token-only" or
"verbatim-only" modes. The hand-tuned `scroll.blocks` defaults also cannot
scale: the same 4k/12k numbers are used for an 8K model and a 200K model.

The goal is a small set of **profiles** that preset the whole window
configuration, so the common user picks one name and gets a coherent system.
Custom editing stays available for people who want to tune it.

---

## 2. Profile model

A profile is a **complete context / max-window configuration**: working
context size, MT/AW split, rebuild cadence, volatile tail, verbatim and middle
bucket limits, and the lore budget. It is not a sampling preset.

- **Default profile: 32K.**
- **Profile / Custom** is the connection-level mode.
  - Profile stores only the alias (`scroll.profile: "32k"`) so the UI knows a
    shipped profile is active and can re-read it after an update.
  - Custom stores every value and sets `scroll.profile: "custom"`.
- Profiles are shipped as JSON in `templates/defines/` (see §10).
- **Only profiles whose `context` fits the model's max are offered.** A
  disabled profile is still listed with a reason (e.g. "needs 48K, model is
  32K") rather than silently hidden.
- **Long (>64K)** and **Traditional** are the only profiles with a variable
  context range; they show a working-window slider (default: the model max,
  clamped to the profile minimum).
- The model's hard max (`context_size`) is separate from the profile's working
  context. A profile may use less than the model allows; it may never exceed it.

---

## 3. Profile catalog

Working context values are decimal approximations (8,000 … 64,000) and are
editable in the JSON. MT = 75% of context for every tier; planned AW = 25%.

| Profile | Context | MT | AW (planned) | RBT | VT | VB_min / VB_max | CT | CB_min / CB_max |
|---|---:|---:|---:|---:|---:|---|---:|---|
| 8K | 8,000 | 6,000 | 2,000 | 12 | 3 / 8 | 1,500 / 2,500 | 6 / 12 | 1,000 / 1,500 |
| 16K | 16,000 | 12,000 | 4,000 | 16 | 4 / 12 | 3,000 / 4,500 | 8 / 16 | 1,500 / 3,000 |
| 24K | 24,000 | 18,000 | 6,000 | 16 | 4 / 12 | 5,000 / 8,000 | 8 / 16 | 2,500 / 5,000 |
| 32K **(default)** | 32,000 | 24,000 | 8,000 | 20 | 5 / 14 | 6,000 / 10,000 | 10 / 20 | 3,000 / 6,000 |
| 48K | 48,000 | 36,000 | 12,000 | 22 | 6 / 16 | 9,000 / 14,000 | 12 / 22 | 4,500 / 9,000 |
| 64K | 64,000 | 48,000 | 16,000 | 24 | 6 / 18 | 12,000 / 18,000 | 14 / 24 | 6,000 / 12,000 |
| Long (>64K) | variable | 75% | 25% | 0 (off) | 8 / 24 | 18% / 28% | 16 / 32 | 9% / 18% |
| Traditional | variable | 75% | 25% | 0 (off) | ∞ | 100% of SB_total | 0 | 0 |

Notation kept from the reviewed design:

- **VT**: verbatim turn cap, two branch values (`VT_min` = turn-bound branch,
  `VT_max` = token-bound turn ceiling).
- **VB_min**: token target for the token-bound branch; **VB_max**: token
  ceiling for the turn-bound branch.
- **CT / CB**: the same pair for the compressed middle bucket.
- **RBT**: rebuild turns. `0` = rebuild trigger off (token/AW only).
- **Long/Traditional** use percentages of the resolved working context.

Common profile fields (all profiles):

- `volatile_turns: { turns: 4, type: "continuous" }`
  - `continuous`: a user prompt plus the party/universe replies it produces
    count as one turn (the current `full_round` concept).
  - `rows`: every chatlog row is a turn.
- `grouping`: allocation grouping (`continuous` default; `rows` for one-row
  turns). Party payloads keep their own party grouping.
- `lore: { max_tokens: 12000, max_percent: 25 }` — the effective cap is the
  smaller non-zero side, now interpreted as a percentage **of MT**.

### Turn pairs (confirmed)

The review initially misread the column: `min / max` pairs stay exactly as
designed. `VT_min` / `CT_min` are the turn-bound branch caps; `VT_max` /
`CT_max` are the turn ceilings for the token-bound branch. The allocator takes
the MAX span of the two branches, which is why both numbers are needed.

---

## 4. Allocation algorithm

### Definitions

| Symbol | Meaning |
|---|---|
| `C` | Working context (profile/custom), never above the model max. |
| `MT` | Prefix target (profile/custom). |
| `AW_planned` | `C - MT` — information only. |
| `prefix_used` | Rendered static block + baked lore (+ grouping) tokens. |
| `SB_total` | `max(0, MT - prefix_used)` — the history budget for A + B + C. |
| `volatile` | Newest `volatile_turns` logical turns, excluded from the scroll. |
| `remainder_effective` | `C - (prefix_used + A + B + C)` = `AW_planned + unused MT`. |
| `tail_used` | Appends + transient references + state writer + volatile + post. |

`remainder_effective` is the real safe runway for the tail. It is **not
configurable**; it is reported for tracking and for the future segmented budget
bar (D-080).

### Pre-pass

```
prefix_used = static + baked_lore
SB_total    = max(0, MT - prefix_used)
```

There is **no protected summary floor** (SB_min removed). Summaries are small,
and VB/CB fills stop before the whole budget in practice.

### Bucket C — Verbatim (uncompressed)

```
VB_cap = min(VB_max, SB_total)

A = fill_back(from T-(volatile+1),
              maxTurns = VT_min,
              stop if tokens > VB_cap)

B = fill_back(from T-(volatile+1),
              maxTokens = min(VB_min, VB_cap),
              stop if turns > VT_max)

VB = the branch with the larger turn span (A on a tie)
VB_actual = tokens(VB)
```

### Bucket B — Middle (LLMLingua-2 preferred text)

```
CB_cap = min(CB_max, max(0, SB_total - VB_actual))

A = fill_back(older turns,
              maxTurns = CT_min,
              stop if tokens > CB_cap)

B = fill_back(older turns,
              maxTokens = min(CB_min, CB_cap),
              stop if turns > CT_max)

CB = the branch with the larger turn span (A on a tie)
CB_actual = tokens(CB)
```

### Bucket A — Summary head

```
head_budget = max(0, SB_total - VB_actual - CB_actual)
```

Filled newest-first so the most recent summaries survive, then serialized
chronologically. Each entry uses `<preplan>` if present, then compressed text,
then the original turn (reviewed fallback).

### Serialization order (oldest → newest)

```
[ static + baked lore ]
[ Bucket A summaries ]
[ Bucket B middle ]
[ Bucket C verbatim (starts at T-(volatile+1)) ]
[ new appends ]
[ transient references ]
[ state writer + volatile state notes ]
[ volatile tail ]
[ post instructions ]
```

### Trimming (tail-aware)

Buckets are filled against `SB_total` (the MT prefix target). `tail_used`
(volatile + appends + transient + state writer + post) is **not** part of MT.
MT is a soft prefix target: unused MT is real runway for the tail.

After filling, if

```
prefix_used + VB + CB + head + tail_used > C
```

trim in this order:

1. summary head (it is already the remainder, so it is usually the only trim),
2. middle buffer (oldest first),
3. verbatim base (oldest first),
4. never (by default): static, instructions, post, or the volatile tail.

When the bucket trims cannot free enough (for example `prefix + tail > C` on its
own), report `over_budget` and stop rebuilding. As a documented last resort —
only when static + instructions + post + the volatile tail exceed `C` — drop the
oldest volatile turns. The alternative is a provider-side context rejection.
This should be rare and must be surfaced in the payload, not silent.

`ignore_budget` lore is always kept. If it (plus instructions) exceeds MT,
`SB_total` becomes 0, history collapses to the volatile tail, and the payload
reports the condition. This is the documented behavior for unbudgeted entries;
their names also appear in `lore_dropped` only when they are actually dropped
(never for `ignore_budget`).

---

## 5. Rebuild triggers

Rebuild when any of:

- the engine is not built, or dirty (`AppendTurn`/edits/settings/party changes),
- a new session starts (activity gap > 5 minutes),
- `turnsSinceRebuild >= RBT` **and `RBT > 0`**,
- the tail is exhausted: `tail_used >= remainder_effective` (the reviewed "AW
  exhausted" trigger; this is independent of RBT). `remainder_effective` is
  measured against the last build, so crossing it means the whole payload is
  over `C` and a rebuild can trim history,
- cache TTL/death.

RBT = 0 is **only** the turn trigger being off. Rebuilds still happen for the
reasons above; the UI tooltip will say so. No 9999 sentinel is needed.

The chat-level override must distinguish “unset” from `0`. Store
`context.settings.rebuild_turns` as a nullable value (`null`/absent = use the
profile, `0` = off, `N` = turns).

**Rebuild-storm guard:** the AW trigger only fires when a rebuild can free
space — i.e. when `SB_total > 0` and at least one of middle/verbatim/summary is
non-empty. When static + `ignore_budget` lore alone exceed the context, the
engine reports `over_budget` and skips the AW rebuild instead of rebuilding on
every pull. This is the permanent-overhead case, not a runway case.

`grouping` affects both allocation and `turnsSinceRebuild` counting.

---

## 6. Traditional and Long

- **Traditional**: `CB = 0`, `CT = 0`, `VT = ∞`, verbatim fills `SB_total`,
  RBT = 0. Compression is disabled for the allocator.
  - The context slider runs from the smallest supported window (8K) to the
    model max; Traditional is the right mode for small models too.
  - Stage 2: skip background compressor/summarizer work for chats whose
    connection is in Traditional (avoids wasted queue entries).
- **Long (>64K)**: percentage buckets, RBT = 0, context slider (minimum 64K,
  maximum = model max; offered only when the model max is above 64K).
  Percentages resolve against the chosen context.

---

## 7. Settings schema

`ConnectionConfig` gains a `scroll` section (JSON blob; no schema migration):

```jsonc
"scroll": {
  "profile": "32k",              // shipped alias, or "custom"
  // Custom only:
  "context": 32000,              // working window (<= model max)
  "mt": 24000,
  "rebuild_turns": 20,           // 0 = turn trigger off
  "volatile_turns": { "turns": 4, "type": "continuous" },
  "grouping": "continuous",      // continuous | rows
  "verbatim": { "turns_min": 5, "turns_max": 14, "min_tokens": 6000, "max_tokens": 10000 },
  "middle":   { "turns_min": 10, "turns_max": 20, "min_tokens": 3000, "max_tokens": 6000 },
  "lore":     { "max_tokens": 12000, "max_percent": 25 }
}
```

Resolution precedence:

1. shipped profile defaults (`templates/defines/scroll-profiles.json`),
2. connection `scroll.profile` (re-reads the profile on every resolve, so app
   updates tune it),
3. connection `scroll` custom overrides when `profile = "custom"`,
4. chat `context.settings` (`max_tokens`, `min_tokens`, `rebuild_turns`) as the
   per-chat escape hatch.

Alias rules:

- `profile` names a shipped profile → custom fields are ignored (Optionally
  kept for a future “switch back”, but never applied).
- `profile = "custom"` → every field is read from the connection.
- Saved alias no longer exists after an update → fall back to `custom` using the
  last applied values, and warn in the UI rather than silently picking 32K.
- Switching Profile → Custom seeds the fields from the currently resolved
  profile, so the numbers never jump.

`context_size` on the connection remains the model's hard max and is used to
filter profiles and clamp custom contexts. `min_window` is retired as a
separate knob (the profile's MT replaces it); the migration maps an existing
`min_window` to a custom MT once, then leaves it editable only in Custom.

### Removing `blocks`

`defaults.json user.scroll.blocks` and its Go types/UI are deleted. Stored
`blocks` values are ignored (breakage is allowed; the profiles supersede
them). `min_history_turns` is folded into `volatile_turns.turns`.

---

## 8. UI

### Connection → Chat options → **Context window**

A segmented **Profile | Custom** control scopes only this section.

**Profile** (default)
- Profile cards/select: `8K, 16K, 24K, 32K, 48K, 64K, Long, Traditional`.
  - Profiles above the model max are disabled with the reason.
  - Default 32K.
  - Long/Traditional show a working-context slider when selected.
- Read-only summary:
  `32K · MT 24k · AW 8k · RBT 20 · volatile 4 (continuous) · verbatim 5–14 · middle 10–20 · lore ≤25% MT`
- No bucket fields; no `blocks` fields.

**Custom**
- Working context, MT (with AW shown read-only as `C − MT`), RBT (with "off"),
  volatile turns + type, grouping, VT/VB, CT/CB, lore budget.
- Every profile value appears prefilled, so switching Profile → Custom does not
  jump.

Toggle persistence: UI-only (localStorage). Choosing Custom sets
`scroll.profile = "custom"` and saves the current fields. Re-selecting a
profile discards custom values (they are re-derived from the profile).

Other connection fields (model, sampling, max response) are unchanged and stay
visible in both modes. If we later want Basic to hide sampling too, that is a
separate pass.

### Settings → Profile → Scroll cache

Keep only the profile-level defaults that make sense outside a connection
(cache TTLs, prompt-cache key, previous-response-id). The bucket/volatile
editors move to the connection Custom section. A note points to the connection
profile.

---

## 9. Payload / tracking metadata

`GET /chats/{id}/context` and the debug preview should report:

- `context_size`, `mt`, `prefix_used`, `sb_total`, `aw_planned`,
- `remainder_effective`, `tail_used`, `over_budget` (bool/reason),
- `volatile_turns`, `rbt`,
- per-bucket tokens and turn counts (`summary`, `middle`, `verbatim`),
- `lore_tokens`, `lore_cap`, `lore_dropped`, `lore_ignore_budget`.

This feeds the context inspector and the deferred segmented bar (D-080).

---

## 10. Files and packaging

- `defaults/defines/scroll-profiles.json` would ship profile defaults and be
  copied into `builds/<target>/defaults/`.
- Loader: a small `profiles`/`defaults` loader with the same JSONC rules as the
  shipped defaults; missing folder = built-in 32K fallback, never a boot error.
- **Follow-up (landed 2026-11-20):** `templates/` became `defaults/` with
  `defines/` (prompt text) and `configs/` (active settings), merged by
  `defaults.LoadDir`; see `docs/plans/data-structure.md`. The runtime `data/`
  directory was deliberately left alone.

---

## 11. Implementation plan

| Phase | Work | Files |
|---|---|---|
| **1. Profiles + schema** | `ScrollProfile` types, JSON loader, `ConnectionConfig.Scroll`, resolver (profile/custom/chat), defaults removal | `server/src/api/types.go`, `server/src/defaults/*` or new `server/src/profiles`, `server/src/scroll/refs.go`, `templates/defines/scroll-profiles.json`, `templates/defaults.json` |
| **2. Allocator** | Replace `BlockLimits`/`AllocationSettings` with the profile model; MAX branches; clamp caps by `SB_total`; no summary floor; volatile turns/type; RBT 0; Traditional | `server/src/scroll/allocate.go`, `engine.go`, `rebuild.go` |
| **3. Rebuild + payload** | AW-exhaustion trigger; budget metadata in `Payload`; context route/preview | `server/src/scroll/rebuild.go`, `types.go`, `server/src/httpapi/chat_routes.go` |
| **4. UI** | Context window section (Profile/Custom), profile filtering/summary/slider, remove blocks UI | `webui/app/src/components/settings/connection-form-views.ts`, `settings-connections.ts`, `chat-options-editor.ts`, `settings-profile.ts`, `api/types.ts`, `api/client.ts` |
| **5. Docs + tests** | Golden tests per profile, MAX branch cases, clamp/trim order, RBT 0, Traditional, volatile grouping, precedence; update AGENTS/systems/history/roadmap | `server/src/scroll/*_test.go`, `docs/*` |

### Tests to add

- Golden allocation for 8K/24K/32K/64K profiles with known token counts.
- MAX branch: a case where the token-bound branch returns more turns than the
  turn-bound branch.
- Clamp: large lore shrinks `SB_total`; middle clamps before verbatim; summary
  is the remainder.
- `ignore_budget` lore starving history yields `SB_total = 0` and a warning.
- Volatile `continuous` vs `rows` counts and the `volatile_turns` exclusion.
- RBT = 0 (no turn trigger) still rebuilds on dirty/session/AW exhaustion.
- Traditional: no middle, verbatim fills, compression flag off.
- Profile resolution: profile alias, custom, chat overrides, model-max
  filtering/clamping.
- UI: profile list filtering and Profile → Custom prefill.

---

## 12. Decisions recorded from review

- Profiles are complete context/window presets; default **32K**.
- Only Long and Traditional expose a context slider.
- Profile alias is stored per connection; Custom is a stored profile value too.
- Branch fills use **MAX**, not min. The `min / max` turn pairs stay as
  originally designed (the review note was a misread of the RB column).
- Bucket caps clamp to available `SB_total`; trimming still happens after.
- Summary floor (`SB_min`) is **removed**.
- RBT `0` means the turn trigger is off.
- Volatile turns are configurable, default 4 with `continuous` grouping.
- Traditional disables compression (background work off in stage 2).
- Summary fallback: `<preplan>` → compressed → original.
- AW is tracking-only: `remainder_effective = C − prefix_used`.
- `blocks` are deleted.
- Follow-ups: custom profile saving; split `defaults.json` into
  `defines/`/`config/`; rename `templates/` → `data/`; D-080 segmented budget
  bar.

---

## 13. Recommendations for review

These are engineering suggestions, not decisions taken:

1. **Treat MT as a soft prefix target and enforce the hard limit at `C`.**
   Buckets fill to `MT`, then trim only when `prefix + buckets + tail > C`.
   Otherwise a chat with a small tail wastes the unused MT runway.
2. **Keep a last-resort volatile trim.** If static + instructions + post +
   volatile alone exceed `C`, drop the oldest volatile turns and report it;
   a provider rejection is worse. (Rare edge case, not a behavior change for
   normal chats.)
3. **Guard rebuild storms.** If the permanent prefix exceeds `C`, report
   `over_budget` and stop the AW-triggered rebuild; it cannot free space.
4. **Let 8K use 2 volatile turns.** Four rounds at 8K consume most of the 2k
   runway. Profiles are complete configs, so this can be a per-profile value.
5. **Cap the Long summary head.** With `VB_max + CB_max = 46%`, the summary
   remainder can reach ~29% of 200K. That is fine, but a `summary_max_percent`
   (e.g. 20% of MT) would keep it from dominating and keep the oldest-arc
   cutoff predictable.
6. **Show profile fit in the UI.** “32K (fits 128K model)” / “48K needs 48K,
   model is 32K” makes the disabled state self-explanatory.
7. **Add a profile revision marker.** Since aliases re-read on update, show a
   small “profile updated” note when a shipped profile's resolved numbers
   change, so behavior changes are visible.
8. **Define token-target granularity.** Both branches should add a turn only if
   it fits under the target (`tokens + next <= limit`), so `VB_min`/`CB_min`
   are targets, not guarantees; note that exact values are approximate because
   turns are indivisible.
9. **Party payloads are unaffected.** `party_specialized` windows and
   `party_turn_grouping` are separate; only the main scroll payload uses this
   profile. Confirm that is intended (it is the current behavior).
10. **Do not reuse `context_size` as the working window.** Keep model max and
    profile context separate so profile filtering/clamping stays simple.
11. **Make the chat `rebuild_turns` override tri-state** (absent = profile,
    `0` = off, `N` = turns); a plain int cannot express “off” today.
12. **Consider an “Auto” profile later** (largest tier ≤ model max) instead of
    hard-defaulting every new connection to 32K. It is a one-line resolver
    addition and avoids shrinking a 200K model by default.
