# Prompting lore

## Status

current

## Scope

Lorebook entry normalization, trigger evaluation, placement, rendering, and budget participation.
Home selection, book CRUD, and sharing are library concerns; the Scroll consumes the resolved entries.

## Owners

`lorebooks` (spec, evaluate, render), `textmatch` (keyword, fuzzy, and BM25 primitives).

## Overview

`lorebooks` is a pure trigger engine: it receives normalized entries and a context, then returns matches with placements.
An entry is gated by `enabled` and then triggers if any configured method fires; methods are OR'd, not selected.
A fully unconfigured entry is always-on, while an explicit method that misses never falls through to that default.

## Precedence

Trigger order is turn cadence -> keyword -> score -> probability; the first success wins.
Cadence uses `on_turn_count` against the zero-based universe main-response index; the greeting is turn 0.
Keyword scope comes from `scope.chat`, `instructions`, `active_party`, and `lorebooks`, bounded by `match_turns` and `match_token_window`.
Optional fields default to `priority=1000`, `match_turns=4`, `match_token_window=2000`, `turn_type=user`, `transient=false`, and `ignore_budget=false`; `description` is required.
Score is BM25 over the same scoped text and runs only in pass 0; `score_match.enabled` gates it.
Probability runs last for a non-transient entry and makes the match transient; a transient entry rolls first because its placement cannot change; an explicit `0` disables the method.
Recursion is keyword-only; pass 0 evaluates every method and later passes scan text activated by earlier passes.

## Ownership

| Concern | Owner | Contract |
|---|---|---|
| Spec and defaults | `lorebooks.Spec.Normalize` / `Validate` | required description, bounded values, matcher defaults |
| Trigger evaluation | `lorebooks.Entry.trigger` / `Evaluate` | method order, recursion, probability rolls |
| Placement | `lorebooks.Evaluate` | static, scroll, or transient match |
| Rendering | `RenderBaked`, `RenderAppend`, `RenderUpdate`, `RenderTransient` | one reference shape for every placement |
| Selection | `SelectBaked`, `SelectTransient`, `RenderBakedLimit`, `RenderTransientLimit` | ignore-budget first, then priority fill |
| Matching | `textmatch.Prepare` | substring, fuzzy, BM25 |
| Scroll consumption | `scroll.contributeLorebook`, `appendTriggers`, `refreshTransient` | bake, append, re-roll |

## Invariants

- `enabled: false` is absolute; no method is evaluated for a disabled entry.
- Cadence, keyword, score, and probability are OR'd; the first satisfied method triggers and later methods are skipped.
- An entry with no turn count, no keywords, and no probability setting is always-on.
- An explicit `probability: 0` is a configured method that misses; it does not activate the always-on default.
- Probability is rolled at most once per entry per pull and never in a recursion pass.
- A probability-fired reference is always transient; an entry marked `transient: true` always places transient.
- Recursion re-tests keywords only; a matched entry is never re-tested and score never runs in later passes.
- `recursion_only` waits for a pass fed by another reference, requires keywords, and cannot combine with probability or cadence.
- Static matches bake into one consolidated block at rebuild; new matches append to scroll; transient matches render last.
- Baked and appended tags never repeat in the transient section on the same scroll.
- `EffectiveText` uses the compressed rendering when present; trigger matching still uses the original description.
- Universe-authored and character-authored text expands `{{self}}`; chat and user books leave it literal.
- Tags are `[G#,R#]`; baked order is group, priority, id; transient order is priority, tag.
- `ignore_budget` entries are hard inserts in baked, transient, and append selection; they may exceed the lore ceiling.
- Regular entries fill the remaining budget in priority order; an over-cap append is deferred and may trigger later.
- An `(Updated)` directive always appends, even over the append cap, so an edit is visible immediately.

## Interface

- `lorebooks.Evaluate(entries, context, rand)`, `Entry.Triggered`, `Spec.Normalize`, `Entry.Spec`, `Validate`.
- `lorebooks.RenderBaked`, `RenderAppend`, `RenderUpdate`, `RenderTransient`, `SelectBaked`, `SelectTransient`.
- `scroll.loadLoreEntries`, `contributeLorebook`, `appendTriggers`, `refreshTransient`, `rerenderLore`.
- Matcher input is the nested `match` spec: `match_turns`, `match_token_window`, `keyword`, and `score_match`.

## Failure modes

- Missing or blank `description` fails validation and the entry is not stored.
- `turn_type` outside `user|universe|any`, probability outside `0..100`, or negative match values fail validation.
- `recursion_only` above `recursion_max`, without keywords, or combined with probability/cadence fails validation.
- `score_match.enabled: false` disables BM25; a keyword miss does not fall through to score.
- `vector` settings are parsed and validated but not evaluated; BM25 is the only score method.
- A malformed stored entry is skipped by the owning manager instead of breaking the prompt.
- Transient and probability references re-roll on every pull; regeneration can therefore change the transient block.
