# Prompt scroll: budgets, rebuild, compression

**Purpose.** Fit the prompt into the connection's context window by allocating tokens across instructions, current turn, recent rounds, lore, and older history (verbatim, compressed, summary), while keeping a stable prefix for rebuilds and provider caching. Scroll is read-only context assembly.

Cache identity, profiles, prefix hash, prompt cache key, and response-id chains are owned by [prompting-cache.md](prompting-cache.md); this page owns the windowing that feeds them.

## Context window and budget

- `MCW` = chat context setting or connection context size; it must resolve to a positive number. Blank/zero is rejected at the API or filled by explicit user action, never by a hidden constant.
- Budget order is fixed: `INSTRUCT -> CT -> MRT -> LB`. Available `AT = MCW - INSTRUCT - CT - MRT - LB`. If `INSTRUCT + CT > MCW`, hard error; instructions are never silently truncated.
- Share presets allocate `AT` across recent rounds (R), verbatim (V), compressed (C), summary (S): Simple uses ramp-based shares changing with MCW; Traditional has no compressed bucket; Advanced requires all three explicit shares summing <= 100% or falls back to Simple with a warning; compression `off` zeroes C and disables summary.
- Allocation fills V with the newest older groups, then C with the next older groups (compressed text), then S with the residual summary; overflow collapses the oldest V/C into summary. Hard safety trims lore first (re-render living lore), then recent rounds down to a floor; remaining overflow is a hard error.
- Final trim protects the stable prefix and the newest main/user message; over-budget is reported, not hidden.
- `CT` is the explicit main (passed text, turn refs, or the continue tail) measured after that row and everything after it are stripped from history; a configured buffer is only a cache-build reserve when no main exists. `MRT` is `recent_rounds` groups, retaining at least `floor(N/2)` under pressure.

## Rebuild and rolling append

- Rebuild triggers: never built, dirty, TTL expiry, activity gap (>300s), turns-since-rebuild reached (RBT), or total+pending exceeding MCW. Otherwise rolling append reuses the entry's static+scroll prefix.
- RBT = chat rebuild setting -> connection scroll setting -> auto function of MCW (`clamp((MCW+2000)/4000, 4, 32)`; `rebuild_turns: 0` means auto).
- Rebuild recomputes all buckets, lore baking, and the entry's prefix hash; append evaluates triggers for new turns and appends living lore. Pending counts committed turns newer than the entry's last seen row; the new user row does not exist yet.
- Cache TTL expiry rebuilds and drops the response id; death TTL resets the entry; chat reset/forget drops entries. `ttl_secs:0` disables idle chain reset; `death_secs:0` keeps entries until forgotten.

## Cache invalidation

- Invalidation: chat append is a no-op; chat lorebook edits pending/update; baked lore delete/disable or compression change forces rebuild; broader edits (settings/profile/promptbook/characters/connections) mark affected entries dirty after commit through the notify bus.
- Connection scroll config is not part of provider identity and has a shipped fallback when absent. Provider cache modes `PromptCacheKey=off` / `PreviousResponseID=off` disable hints; hints fail closed.

## Tokenizer

- Connection tokenizer -> model-name encoding inference -> default BPE encoding -> rune-count fallback. Exact BPE for supported encodings; rune counts are conservative stand-ins. Counts are connection-specific.

## Compression

- Two distinct concepts: chat `compressed_text` (middle bucket fallback and summary) and lore `Compressed` (rendering only; triggers use original text). Text edits clear compressed state.
- Backend: browser worker primary (profile-owned knobs) or server fallback (system-owned policy, D-170); profile `off` disables. The server fallback scans oldest-first, skips newest turns, short turns, and leased turns, re-checks the source before writing, and writes with compare-and-swap on source. One lease protocol owner; browser and server workers never both win.
- Rates (light/balanced/strong/custom) and heuristic fallback when the companion is unhealthy. Leased turns are skipped; a stale write is a no-op.

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Window, rebuild/append, trim, budgets, compression scheduling | scroll | read-only over rows; compressor is the only compressed_text writer |
| Cache entries, prefix hash, prompt cache key, response chains | scroll | per [prompting-cache.md](prompting-cache.md) |
| Tokenizer | tokenizer | per-connection counter |
| Compression backend | compressor/companion | lease + compare-and-swap |

## Invariants

- Budget order is fixed; over-budget is explicit; instructions are never silently truncated.
- Same state and inputs -> same payload, prefix hash, and decision.
- The prefix hash covers static + scroll blocks (including lore appends) + request-rule revision; transient lore, action writer, volatile turns, post instructions, and main are excluded.
- Scroll never writes chat rows or provider state; only the compression backend writes `compressed_text`, under lease + CAS.
- Ignore-budget lore is exempt from the lore ceiling but never from MCW.

## Failure modes

- MCW unresolved -> typed configuration error at admission.
- Budget arithmetic impossible -> hard validation error naming the overrun.
- Rebuild thrash -> TTL/activity/RBT bounds rebuilds; append path otherwise.
- Cache miss or response-id mismatch -> new provider request; never reuse across a stale prefix.
- Compression race -> CAS rejects the stale write; source edit clears compression.

## Future hooks

- **D-119/D-031** retrieval scoring/vector/RRF supply candidate corpora for score triggers; **D-161** per-surface budgets and engine keys; **D-124** cooldown state; **D-162** context backfill resolves context size explicitly, never a hidden fallback.
- **D-134** image textgen may reuse the chat prefix; **D-153** image stage hooks; **D-170** compression split (server policy system-owned, browser knobs profile-owned).

## Dropped legacy

- Legacy numeric context-size fallback; legacy compression aliases and config migrations; duplicate build-profile path; transient/post blocks hashed into prefix; unused placement enum; inert score/vector config without an engine.
