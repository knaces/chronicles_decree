# Phase 3 - keeper runtime, presence/intent route, scroll rebuild trigger, server docs

Status: [x] complete. Slice A: presence coordinator (`cachekeep/presence.go`), `POST /chats/{id}/cache/intent` route (204 no body, strict DTO, chat existence guard), space wiring, UI route/mock parity (176 routes, no-content mock path). Slice B: per-space keeper (`space/cachekeep_worker.go`) - coalesced evaluation on accepted intent, scene-entry warm snapshot, reference policy resolve with modelinfo pricing, economics decision, probe/refresh through the generation auxiliary lane, compact via `MarkCacheCold`, hit/miss/inconclusive/error handling, per-connection cooldowns and hourly caps, stopped first on space close; server design page `server/docs/cache-keepalive.md`.
Depends on: Phase 1 policy/config/catalog; Phase 2 scroll warm/cold + provider override + generation auxiliary lane.

## Purpose and exit

Wire the per-space keeper that turns active user intent into at most one economical provider cache warm call (or a normal scroll rebuild trigger), gated by visibility + recent interaction + reference policy + pricing + billing mode. No background timers; no visible jobs/actions/rows; no response-id corruption. Exit: server tests cover every decision branch and invariant; docs/design page updated; contracts/mocks parity for the new route in both UIs.

## Scope

- New per-space keeper/presence coordinator (`space/cachekeep_worker.go` or `space` wiring around `cachekeep` package).
- `POST /chats/{chatID}/cache/intent` route module/DTO + presence state.
- Warm dispatch through generation auxiliary lane; hit/miss/inconclusive/error handling with scroll lifecycle methods.
- `compact` = scroll `MarkCacheCold` normal rebuild trigger only; no compressor changes.
- Space lifecycle order/pins; server docs and regenerated docs/contracts; UI route-table/mock parity for both projects.

## Detailed design

### Presence and intent route

- Route: `POST /chats/{chatID}/cache/intent` (new domain route module e.g. `httpapi/cachekeep_routes.go` + DTO, registered in `DefaultRouteModules`), `AccessSession` (standard space pin), strict JSON DTO, 204 no body, nil-safe deps, chat existence guard (typed 404 unknown chat; not-configured as standard), no idempotency header/row, no notify/durable writes. Update generated route table/contracts and both UI `route-table.json`/`mock-api.mjs` handlers + `mock-smoke`.
  - Landed as `POST /chats/{id}/cache/intent`: the placeholder follows every sibling chat route (`{id}`, not `{chatID}`) so the chat-scoped path family stays uniform; the handler reads `c.Params["id"]`.
  - 204 support landed with it: the response DTO implements `NoContent() bool` (the httpapi edge already honors it), docsgen encodes the route as `kind:"no_content"` with no response shape, the UI route-table entry omits `response` (contract rule for `no_content`), and the UI mock gained a no-content write path (`noContent()` helper + a 204 branch in the dispatcher) because the mock previously always wrote a JSON body.
- Request DTO: `{window_id (required, trimmed non-empty, bounded <=64), visible (bool), interaction ("typing"|"scroll"|"wheel"|"pointer"|"key"|"composer-focus"|"none")}`; strict decode rejects unknown fields. `visible && interaction != "none"` = active intent; `visible:false` or `interaction:"none"` clears that peer for that chat. `composer-focus` alone without typing is not active interaction (treat as inactive/clear or ignore per UI contract; must not qualify as recent interaction).
- Presence state: in-memory per space coordinator map `chatID -> windowID -> presence{lastIntentAt, interaction}`; expiry TTL from policy/config `activity_window_secs` (default 60s, overrideable via cache override/economics or constant; document). On each accepted intent, store/refresh peer; drop expired entries lazily; clear on `visible:false`/`none`/pagehide; clear chat on chat delete/`ForgetChat`; clear all on space close. Eligibility requires at least one peer with `visible && lastIntentAt within activity_window_secs` and interaction != none; multiple windows/popouts: any active peer qualifies; no leader election; server cannot infer visibility from SSE (`ui-state/events` is origin-wide), so only this UI-reported contract qualifies.
- Presence coordinator landed: `server/internal/cachekeep/presence.go` (`NewPresenceCoordinator(windowSecs, clock)`, `Record`, `HasActivePeer`, `ClearChat`, `Clear`, `PresencePeer.Active`). Semantics fixed there: a hidden window or a non-interaction report never qualifies (it clears that peer's active state but refreshes its last-seen time), composer focus alone never qualifies as interaction (`IsActiveInteraction`), expiry is lazy on read, and any active peer qualifies with no leader election. The space owns one instance per space; the route and the keeper reach it through the space.
- Refuse/ignore when space closing, chat not found, keeper not configured, or no active peer. No persistent storage/feed; app restart has no presence/entries -> no warm calls until normal turns.

### Keeper flow

- Per-space keeper starts after managers/scroll/generation/notifier are wired in `space/manager.go`; owns presence map, in-flight single-flight keys, per-entry/connection cooldown and hourly call caps (in-memory), cancellation; stops **first** in `Space.Close` before generation/chat close (cancel ctx + wait in-flight; compression worker order otherwise unchanged); holds space pin (`JobHold`/space hold) while a call is in flight so idle sweep/delete cannot close mid-call; refuses new intents if `closing`.
- Keeper wiring anchors: the keeper lives in `server/internal/space/cachekeep_worker.go` and is constructed in `openLocked` next to the compression worker (`manager.go:489`), where `m.clock`, `m.defs`, `m.modelInfo`, the scroll engine, the generation manager, the connection resolver, and the notify bus are in scope. The space owns the presence coordinator (already landed); `Space.RecordCacheIntent` records the report and, when the chat has an active peer, kicks the keeper (coalesced, one in-flight per chat). The keeper resolves the chat's scene connection through `connectionResolver.resolve(ctx, generation.ConnectionQuery{ChatID, CallKind: CallScene})` (`space/connection_resolve.go:115-146`) and reads the effective cache policy from `resolved.Scroll.Scroll.Cache` (nil-guard `resolved.Scroll.Scroll`): `BillingMode`, `Keepalive`, `Override` - the connection block replaces the profile fallback whole, so the profile fallback's `scroll.connection.cache.override` is the fallback override and the connection's override replaces it.
- Two mapping helpers do not exist yet and must be written by the keeper (they must not live in `cachekeep`, which stays free of modelinfo/api dependencies): `modelinfo.Entry` -> `cachekeep.Pricing` (four typed price pointers, nil-preserving, LiteLLM key names `cache_read_input_token_cost`/`cache_creation_input_token_cost` vs the config spellings `cache_read_input_cost_per_token`/`cache_creation_input_cost_per_token`), and `api.Usage` -> `cachekeep.Usage` (cache-read tokens as a POINTER: nil when the upstream reported no cache-usage field - that is "inconclusive" - versus 0 which is a "miss").
- On accepted active intent:
  1. Check active peer; skip if no active peer, keepalive off, space closing, live text/job target lock conflict, or chat entry ineligible.
  2. Resolve chat scene entry effective connection snapshot (from chat settings/profile roles) and obtain `scroll.WarmSnapshot(chatID, window for scene/main scope)`; if missing/dirty/unstable/expired or no prompt cache key (when mechanism requires) -> decision `compact`/`none` per policy; no provider call.
  3. Resolve policy: connection descriptor (protocol, normalized base URL host/path/fixed endpoint, model, provider routing facts, secret account facts as needed for identity checks), reference catalog match/fallback, modelinfo typed pricing via `catalog_providers`/model lookup or override pricing, effective `billing_mode`/`keepalive`/`override` from resolved connection scroll cache config; call pure `cachekeep.Decide` with idle = `now - lastCacheActivityAt` (from warm snapshot), token counts, presence active, caps/cooldowns.
  4. Dispatch:
     - `none`: nothing (optional debug log sanitized).
     - `probe`: one non-retried generation auxiliary call with `WarmSnapshot.BaseBlocks`/rules, `max_tokens:1`, non-stream, `PromptCacheKey` from snapshot, empty `PreviousResponseID`, resolved connection; only if `probe` capability + economics gate allowed + usage signal available/declared; skip if single-flight/cooldown/caps/capacity.
     - `refresh`: same with `WarmSnapshot.PrefixBlocks`; only if refresh capability + economics pass; skip conditions as above.
     - `compact`: `scroll.MarkCacheCold(entryKey, prefixHash, now)` only; clear stale response chain + mark normal rebuild; no compressor wake/provider call.
  5. Result handling (re-check space closing/entry hash after call):
     - hit: `scroll.TouchCacheWarm(key, expectedPrefixHash, now)` -> updates cache activity/death clocks only; no lastActivity/response/blocks change.
     - miss: `scroll.MarkCacheCold(key, expectedPrefixHash, now)` (cold + compact apply); set miss cooldown; no immediate re-probe; future real turn/band resets opportunity.
     - inconclusive (no usage cache-read fields): no lifecycle change, long cooldown, no compact; never guess.
     - provider error: no retry; short per-connection cooldown; sanitized diagnostics only (no raw body/log, no chat/job/event error surfacing); no adaptive throttle mutation from auxiliary lane.
  6. Presence expiry/clear before send cancels/drops task; if presence goes away in flight, discard outcome changes except no state mutation if hash changed; do not start new calls for that chat.
- Coalescing: one in-flight per entry/connection; repeated intent pings during active typing coalesce; min interval between warm calls; `max_calls_per_hour` per entry/connection; never concurrent with a live text action/job; never bypass generation limits.
- Scope first: chat scene entry/profile `scene`/`main` scope only; other profiles/scopes/separate party connections future hook.
- Decisions only on accepted active intent events; no timer/background sweep that sends provider calls.

### Compaction / rebuild trigger

- `compact` action: only `scroll.MarkCacheCold` (drops response chain, marks entry for next Pull rebuild/re-allocate/re-trim using existing buckets and stored `compressed_text`/`summary`). The expired-cache/idle moment is the rebuild opportunity; >300s activity-gap rebuild already covers the normal next-turn rebuild; explicit mark covers other cases.
- No compressor wake/targeted queue/lease/CAS change/new summarizer/row deletion/chat-session hold; `space/compressor` and chat compression wrappers untouched. Existing compression scans stay independent.

### Space lifecycle and tests

- Space wiring: construct keeper with clock/scroll/generation/provider/modelinfo/config resolvers; subscribe/clear on chat delete notification (`scroll_subscriber` chat delete/forget path) and profile/connection changes if needed (clear/cooldown when connection identity/config changes); no new notify topic needed; smoke tests with fake clock/provider/usage.
- Tests (fake clock + fake provider manager counting calls + temp space/DB):
  - active intent + policy `probe`/`refresh` -> exact provider request bodies (`max_tokens=1`, non-stream, prompt cache key matches next Pull, no previous_response_id, only base vs full prefix blocks), no durable actions/jobs/rows/events/live actions, no response-id recording; usage hit -> TouchCacheWarm clocks; miss -> MarkCacheCold + next Pull rebuilds with buckets/compressed/summary; inconclusive -> no state change + cooldown; error -> no retry + cooldown.
  - hidden / `visible:false` / `interaction:none` / composer-focus-only / expired presence / no interaction -> zero provider calls and zero compaction; peer aggregation: window A hidden, window B visible+interacting -> call; any active peer qualifies; clearing immediate.
  - `billing_mode=subscription` -> zero probe/refresh provider calls; warm-band active intent resolves to `compact`/MarkCacheCold; `keepalive=off` -> zero calls/actions.
  - DeepSeek-style disk profile -> `<1h` no call; 1-12h probe base prefix; `>24h` compact/no call. MiMo-style cheap profile -> refresh full prefix when economics passes; long idle probe; miss -> compact.
  - Cooldowns/single-flight/hourly cap/min interval; concurrent live text job -> skip; capacity full -> drop not queue; space closing cancels in-flight and waits; idle sweep/pin cannot close mid-call; chat delete clears presence; restart cold.
  - Route tests: auth/space guard, strict DTO rejections, 204, unknown chat 404, nil deps, no durable side effects.
- Docs: new `server/docs/cache-keepalive.md` (<=90 lines: purpose, concepts, ownership, flow, invariants, failure modes, future hooks), add to `server/docs/index.md`; update `docs/ARCHITECTURE.md` ownership table (cache keeper + generation auxiliary note), `server/docs/providers.md` (typed pricing + max_tokens override), `prompting-cache.md`/`prompting-scroll.md` (warm snapshot, touch/cold, rebuild-only compact, activity gap nuance), `generation.md` (auxiliary non-job lane), `defaults-seed.md`/`configuration.md` (cache catalog + config fields), regenerate docs (`scripts/docs.ps1`) and both UI contracts/route tables/mocks.

## Files and anchors

- New `server/internal/cachekeep/keeper.go`/`presence.go` (or in `server/internal/space/cachekeep_worker.go`) + `server/internal/space/manager.go` (wiring), `space/space.go` (close order/pins), `space/scroll_subscriber.go` (chat delete clearing).
- `server/internal/httpapi/cachekeep_routes.go` (+ dto), `route_modules.go`, route registry/deps wiring, tests.
- Optional callers: `generation` auxiliary seam, `scroll` warm/cold seam (Phase 2), `provider` override (Phase 2).
- Both UIs: `src/contracts/route-table.json`, `scripts/mock-api.mjs`, `scripts/mock-contract.mjs`/`mock-smoke.mjs` parity for new route (coordinate active nuxtui session).
- Docs files listed above.

## Verification

- `go build ./...`, `go vet ./...`, `go test ./internal/cachekeep ./internal/scroll ./internal/provider ./internal/generation ./internal/space ./internal/httpapi` (targeted; race where practical); `scripts/docs.ps1`; both UI contract/mock checks.
