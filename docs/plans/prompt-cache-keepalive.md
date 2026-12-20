# Prompt-cache keepalive and cache-cost policy

Status: planned (planning only; no code). Entry: Phase 1.
Baseline: no prompt-cache keepalive/probe runtime exists. Only scroll cache lifecycle (`ttl_secs`, `death_secs`, 300s activity-gap rebuild) and SSE transport keepalives exist; `docs/archive/plans/w3-prompting-scroll.md:193` mentions keepalive as a planned activity touch, not implemented. Build this subsystem from code reality.

## Purpose

Spend provider cache warm-up calls only when: the user is actually active on that chat now (visible window + recent interaction), reference data says a warm-up can work, cache pricing says it is cheaper than a miss, and the connection billing mode is pay-as-you-go. Otherwise do nothing (let the real turn use whatever cache survives) or mark the scroll entry cold so the next Pull performs a normal scroll rebuild/trim. Provider behavior, pricing assumptions, thresholds, and billing mode are data/config, never Go conditionals on provider names.

## Key aspects

- **Reference data (data-driven, overridable):** new shipped `cache` catalog (`server/defaults/configs/cache.jsonc`, scope `reference`) of ordered matcher profiles (protocol, base URL host/path globs, model globs, optional provider routing facts) for cache mechanism, idle bands, probe/refresh capabilities, block granularity, economics defaults. `modelinfo.Entry` gains typed optional pricing lifted from cached LiteLLM `Raw` (`input`, `output`, `cache_read`, `cache_creation`, prompt-caching flag). Affinity/pricing unknown -> fail closed. No hardcoded prices or provider switches in Go.
- **Policy and decisions (pure `cachekeep` package):** idle since last provider cache activity selects an ordered band `{from_secs, until_secs?, action}`: `none` (let provider cache work / accept miss), `probe` (base/static prefix only, `max_tokens:1`), `refresh` (full scroll prefix, `max_tokens:1`; only when cache hits are cheap and write penalty allows), `compact` (no provider call; normal scroll rebuild trigger). Economics gate: `discount_ratio = 1 - cache_read/input`, write multiplier from `cache_creation/input`, cost-ratio caps; missing pricing denies paid actions; denied `refresh` falls back to `probe` if capable/affordable else `none`. Caps: single-flight, min interval, miss cooldown, max calls/hour, no retries. Probe hit = normalized cache-read usage > 0; no usage signal = inconclusive (no lifecycle change, no compaction, long cooldown).
- **Billing mode and overrides:** `scroll.connection.cache` adds `billing_mode` (`payg|subscription`, default `payg`; `subscription` = quota/credit plan that bills cached tokens as full input -> never probe/refresh, warm-band actions become `compact`), `keepalive` (`auto|off`, default `auto`), optional `override` (reference profile id, partial bands/capabilities/pricing/economics). Connection `scroll` block still replaces profile fallback whole; strict schemas + connection strict decode + startup validation. Seed bands encode the provided guidance and are tunable data (generic memory, DeepSeek-like disk, MiMo-like cheap hybrid; subscription handled by billing mode, not a profile).
- **User activity gate (hard requirement):** eligible only if a visible window AND recent interaction exist (composer typing/input, timeline scroll/wheel, pointer/key; focus alone is not required). Hidden windows never qualify; abandoned-visible sessions decay inactive; any peer window/popout reporting the chat qualifies; no leader election. UI reports via ephemeral direct RPC `POST /chats/{chatID}/cache/intent` through the sync facade/SharedWorker, not the outbox (no replay), no server persistence; keeper keeps per-chat/per-window presence with TTL; decisions fire only on accepted active-intent events, never on a timer.
- **Warm call contract:** quotes only scroll-owned prefix blocks for the chat scene entry (first scope; other profiles scopes later); `probe` sends static blocks, `refresh` sends exact full prefix boundary; both non-stream `max_tokens:1`, `PromptCacheKey` identical to next Pull, never `PreviousResponseID`, never record response id, discard output, sanitized errors only. Warm hits call `scroll.TouchCacheWarm` (cache activity/death clocks only, no `lastActivity`/response/block mutation); misses call `scroll.MarkCacheCold` (drops stale response chain, marks entry for normal rebuild).
- **Compaction definition:** `compact` is only normal scroll rebuild behavior: `MarkCacheCold` makes the next Pull rebuild/re-allocate/re-trim using existing scroll buckets and stored `compressed_text`/`summary`; the expired-cache moment is the rebuild opportunity. No compressor wake/targeted compression queue/new summarizer/row deletion/lease changes; existing compression subsystem stays independent. The >300s activity-gap rebuild already covers the normal next-turn rebuild; cold mark covers other cases.
- **Ownership invariants:** scroll is sole owner of entry state/prefix hash; generation is the single concurrency enforcement point and must expose a non-job auxiliary call lane (no durable actions/jobs/rows/live-actions/events); provider/modelinfo own wire transport + model pricing, no prompt logic/retries; new per-space keeper owns presence/policy/loop and stops first on space close; UI owns detector/settings. No duplicate writers.

## Cross-seam map

| Seam / contract | Owner | Detailed spec |
|---|---|---|
| Reference catalog, pricing extraction, config fields, policy/decision engine, tests | modelinfo + `cachekeep` + defaults/scroll config | [phase 1](prompt-cache-keepalive-phase-1.md) |
| Scroll warm/cold lifecycle seam, provider `max_tokens` override, generation auxiliary call lane | scroll + provider + generation | [phase 2](prompt-cache-keepalive-phase-2.md) |
| Per-space keeper, presence/intent route, warm dispatch/hit-miss handling, scroll rebuild trigger, server docs | `cachekeep` + space + httpapi + generation/scroll callers | [phase 3](prompt-cache-keepalive-phase-3.md) |
| UI/default presence detector + RPC + settings; nuxtui contract parity/phase deferral | ui sync/settings layer | [phase 4](prompt-cache-keepalive-phase-4.md) |

Shared contract churn (catalog list, scroll schema bump, new route) requires regenerating server docs and both UI projects' contracts/mocks; coordinate with the active `ui/nuxtui` session.

## Roadmap

- [ ] **Phase 1 - reference data, policy engine, config fields.** Pure `cachekeep` package, modelinfo typed pricing, shipped `cache` reference catalog, `scroll.connection.cache` billing/keepalive/override fields, contract/mocks parity. Exit: policy/decision/config tests green; no runtime. See [phase 1](prompt-cache-keepalive-phase-1.md).
- [ ] **Phase 2 - scroll warm seam, provider override, generation auxiliary lane.** Read-only warm snapshot + lifecycle touch/cold, per-call `max_tokens` override, non-job auxiliary admission/provider call. Exit: seams tested, no user-facing loop. See [phase 2](prompt-cache-keepalive-phase-2.md).
- [ ] **Phase 3 - keeper runtime, presence/intent route, scroll rebuild trigger, server docs.** Per-space keeper, ephemeral presence aggregation, intent route, dispatch + result handling, compaction = normal scroll rebuild trigger, design page/docs. Exit: server end-to-end tests incl. zero calls on inactive/subscription cases and no job/row pollution. See [phase 3](prompt-cache-keepalive-phase-3.md).
- [ ] **Phase 4 - UI lane.** `ui/default` visibility/interaction detector + intent RPC + settings controls; `ui/nuxtui` contract parity now, UI controls deferred to its Phase 5/6 surfaces. Exit: contract/mock parity + verify + minimal smoke. See [phase 4](prompt-cache-keepalive-phase-4.md).

## Verification gate

Server `go build ./...`, `go vet ./...`, targeted suites per phase (full `go test ./...` if practical); `scripts/docs.ps1`; both UI projects regenerate contracts, check contract parity, verify, mock smoke; minimal default-UI browser smoke. Invariant regressions in phase specs: no provider name conditionals in Go; subscription/inactive/hidden/no-interaction => zero provider calls; warm path creates no actions/jobs/rows/events and never records response ids; compact action only marks normal scroll rebuild (no compressor/provider call); concurrency enforced once.

## Open risks

- Seed band/economics values are tunable data inferred from guidance; unknown pricing/capabilities fail closed (mostly no-op).
- Affinity from base URL host/model is heuristic for gateways/custom endpoints; `override.profile`/pricing corrects mismatches (future: stored provider slug/upstream metadata).
- Subscription billing is user-declared per connection (default payg); no auto plan detection.
- Probe hit detection depends on provider usage exposing cache-read tokens; otherwise probes disabled/cooldown.
- Compaction is only scroll rebuild via normal Pull; no new summarizer/compression trigger; existing compressed/summary text used if present.
- No persistent usage/cost accounting; decisions use reference prices (future: persist normalized usage to calibrate).
- nuxtui active session: contract/mock changes need sequencing; nuxtui UI controls land with its Phase 5/6.

## Out of scope / future hooks

- Explicit-breakpoint providers (Anthropic-style `cache_control`) until a protocol adapter exists; reference catalog reserves the mechanism.
- Tool-output pruning (tool calling unsupported; closest analogue is scroll compression/summary).
- Targeted compression scheduling/queues or a new summarizer; per-turn usage/cost storage, UI spend dashboards, calibration from observed hit rates.
- Keepalive for non-scene profiles/scopes on separate connections beyond the first scene-entry scope.

## Next entry

Phase 1. Read [phase 1](prompt-cache-keepalive-phase-1.md), `server/docs/providers.md`, `server/docs/prompting-cache.md`, `server/internal/modelinfo/modelinfo.go`, `server/internal/defaults/defaults.go`, `server/defaults/configs/scroll.jsonc`. Coordinate contract/mock regeneration with the active nuxtui session.
