# Prompting scroll

## Status

current

## Scope

Scroll windowing: max context window, rebuild cadence, budget arithmetic, cache identity, invalidation, compression, and diagnostics.
Block order and the payload contract are [prompting.md](prompting.md); lore trigger evaluation is [prompting-lore.md](prompting-lore.md).

## Owners

`compressor` (background worker and provider seam), `companion` (sidecar health and restart policy). The engine contract is owned by [prompting.md](prompting.md).

## Overview

Each chat plus provider identity, surface, effective grouping, and profile shape owns one in-memory engine; it is read-only and can always be rebuilt from the DB.
A pull either rebuilds every derived value or rolls an append that keeps the static prefix.
Static plus scroll is one pinned prefix: append extends the same KV-cache prefix, a rebuild is the only amortized compaction, and async compression (browser primary, server/companion fallback) never blocks a pull.
The composed payload never exceeds MCW; the budget report explains each trim.

## Precedence

MCW: chat `context.settings.max_tokens` -> connection `ChatOptions.context_size`; the editor requires an explicit value and defaults it to the model catalog max, or 32768 when unknown. Legacy blank rows resolve to `48000` until the deferred backfill; remove that fallback with the backfill.
RBT: chat `context.settings.rebuild_turns` -> connection `config.scroll.budget.rebuild_turns` -> `AutoRebuildTurns(MCW)`.
`AutoRebuildTurns` is `clamp((MCW + 2000) / 4000, 4, 32)`; connection `rebuild_turns: 0` means auto on that budget.
Budget and cache: connection `config.scroll.budget` / `.cache` -> shipped `connection.scroll.*`; Simple is the default, Traditional keeps verbatim only, and Advanced requires all three explicit shares. Incomplete or over-100 Advanced data falls back to the stored Simple preset with a warning.
Compression: profile `user.config.compressor.profile` -> shipped `app.compression`; `off` zeroes the C share and is the master disable.
Lore and grouping: profile `user.config.scroll.*` -> shipped `user.scroll.*`; lore ceiling is the smaller non-zero side of `lore_tokens` and `lore_percent * MCW`; both zero means uncapped.

## Ownership

| Concern | Owner | Contract |
|---|---|---|
| Pull decision | `scroll.Engine.contextWindow` | rebuild or append, TTL and session gap |
| Rebuild | `scroll.Engine.rebuild` | contributors, grouping, compose, cache hints |
| Append roll | `scroll.Engine.rollAppend` | pending lore edits, new triggers, transient re-roll |
| Composition | `scroll.Engine.compose` | hard measurement, fit policy, final block order |
| Budget arithmetic | `PlanBudget` / `allocateBudget` | MCW -> hard blocks -> AT -> R/V/C/S |
| Identity and prefix | `identityFor` / `refreshPromptCache` | `CacheKey` identity, prefix hash, response-id gate |
| Cache lifecycle | `connectionScroll` / `refreshPromptCache` | connection TTLs, prompt-cache and response-id modes |
| Profile build | `scroll.Manager.RenderProfile` / `BuildProfile` | block order, trim, tokens, prefix hash, cache hints |
| Invalidation | `scroll.Manager.Subscribe` | notify bus incl. `KindConnections` -> append or global dirty |
| Compression | `compressor.Service` / WebUI worker | async scan; browser leader-elected writer; lease skip; stale-write guard |

## Invariants

- Rebuild fires when unbuilt, dirty, TTL expired, activity gap over 300 seconds, `turnsSinceRebuild >= RBT`, or `total + pending > MCW`.
- `pending` counts committed turns newer than `lastSeenID`; the composer's new user row does not exist yet, and its provisional boundary is client-only.
- Rebuild is the only path that reorganizes history and re-derives static content; append keeps the static prefix.
- Hard order is INSTRUCT -> CT -> MRT -> LB; `AT = max(0, MCW - INSTRUCT - CT - MRT - LB)`.
- Simple shares use `s = clamp((MCW - ramp_min) / (ramp_max - ramp_min), 0, 1)`, `R = 0.15 + 0.05s`, `V = 0.55 - 0.10s`, `C = 0.20 + 0.05s`, `S = AT - R - V - C`.
- CT is the explicit main block (passed text, turn refs, or the continue tail) measured after that row and everything after it are stripped from history; the configured buffer is only a cache-build reserve when no main exists; MRT is `recent_rounds` groups, retaining at least `floor(N/2)` under pressure.
- `INSTRUCT + CT > MCW` is a hard error; otherwise non-`ignore_budget` lore trims first, then recent rounds; only an unfittable remainder fails.
- `ignore_budget` lore is exempt from the lore ceiling but not from MCW.
- Baked lore uses the lore budget first, transient the remainder, and living appends have a separate always-finite budget; deferred or over-budget lore never forces a rebuild and simply misses that turn.
- Provider identity is `CacheKey` (base URL + secret account + model + cache-affecting option variant); the engine key adds surface, grouping, and profile, the prompt cache key stays prefix-derived, and each profile entry stores its own `previous_response_id` (a reaction never overwrites the scene id).
- `previous_response_id` is reused only while the profile `PrefixHash` matches; a rebuild, prefix change, or TTL expiry drops it, and death TTL evicts the engine.
- Managers publish after commit; chat-scoped lore edits append, broader edits (including `KindConnections`) mark every open engine dirty; connection scroll is not part of `CacheKey`, and a connection without `config.scroll` uses the shipped block.
- `compressed_text` is written only by a compressor; the engine reads it and falls back to raw when absent; reply summaries (the seeded `<preplan>` rule) fill `S`.
- Text edits clear compression state; a server write succeeds only when the source text is unchanged and still uncompressed.

## Interface

- `GET /chats/{id}/context` returns blocks plus `BudgetReport`, lore fields, `rebuild_turns`, and `turns_since_rebuild`.
- `POST /chats/{id}/payload` previews the next request; the chat Context inspector is the live budget surface. `POST /connections/scroll-shares` returns the Simple/Traditional R/V/C/S split for a draft context size and preset; it reads the profile compression key and persists nothing.
- `PUT /chats/{id}/turns/{turnID}/compressed` takes `{source, text}` and returns `204`; a stale source is a no-op and an unknown turn is `404`.
- `scroll.Manager.Window`, `RenderProfile`, `Notify`, `NotifyAll`, `Stale`, `Forget`, `SetResponseID`; `scroll.Window{ConnID, Surface, Grouping, Profile, Main}` selects the payload and its main reference.
- `PlanBudget`, `LoreBudgetFor`, `CompressionKeep`, `AutoRebuildTurns`.

## Failure modes

- A hard error returns `apperr.ErrValidation` with the protected-minimum description.
- `AT = 0` or a very small AT warns; history has no room and new turns keep rebuilding.
- An unresolved connection uses the `unresolved` identity; cache hints are not reliable until a connection resolves.
- The response-id gate fails closed: an empty or mismatched profile prefix hash means no `previous_response_id`.
- `ttl_secs: 0` disables idle chain reset; `death_secs: 0` keeps engines until `Forget`.
- A leased turn is skipped by compression and an in-flight result is discarded when a lease starts; a stale browser write returns `204`.
- The companion health probe is cached for 30 seconds; an unhealthy companion falls back to the pure-Go heuristic.
