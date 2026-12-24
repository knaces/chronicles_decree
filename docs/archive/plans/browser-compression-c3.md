# Browser compression engines - C3 phase spec (wiring + priority arbitration)

Status: active (C3). Parent plan: [browser-compression.md](browser-compression.md). C3 wires the inert C2 runtime: server-mediated claim/write routes, priority arbitration with server fallback, per-engine status/config surface, mock parity, docs. The Go server and `ui/nuxtui` both change; `companion/` unchanged.

## Settled decisions (user-approved this slice)

- **Claim protocol: claim route + poll-as-readiness.** New `AccessSession` routes `POST /compression/claim|write|release`. The browser mints an opaque client-side session id (`crypto.randomUUID`); lease owner is `browser:<session_id>` (compress.Acquire accepts any non-blank owner, `compress/lease.go:30`). The browser polls claim (~20s); the claim route reuses the server scan policy + `Acquire`/`WriteCompressed` CAS. Readiness = a session claimed within ~2 min; the server scan tick defers unclaimed candidates to a ready browser and never preempts live leases; server engine is the terminal fallback when no session is ready or leases expire.
- **Browser settings: app `compression.browser.*`** (mirror of `compression.server.*`): `rate` (0.1..0.95, default 0.65), `quantize` (auto|int8|fp16, default auto), `model` (auto|base|large, default auto = adapter probe), `force_tokens` (default sidecar list), `drop_consecutive` (true). Live-effect prefix registered like `compression.server.`. Per-engine enable stays on existing profile `compression.engines[]`; no new profile keys.
- **C2 cache residual: keep Cache API**, one manual real-browser cache-survival confirmation (user action, recorded below); OPFS deferred unless that check fails.
- **`/compress` slash command drift** (`commands/registry.go:100-102`) is out of C3 scope; recorded in the parent plan risks.

## Contracts

### Server config + arbitration

- `compressor.Config` gains `Browser` settings parsed strict from app section `compression.browser` (`config.go` req* helpers; shipped defaults in `server/defaults/configs/app.jsonc` values; schema `additionalProperties:false`). Effects: register `"compression.browser."` live prefix (`config/effects.go:49` pattern). Seeds: app values ship in `app.jsonc`; profile seeds unchanged.
- **Enabled gate flip (C1 note, `config.go:342`):** `cfg.Enabled = enabled && anyEngineEnabled(cfg.Engines)` (was server-engine-only). Browser-only registries now compress via the claim route.
- `EnginesFor(cfg, p, browserReady bool)`: browser engine included only when `entry.Enabled && browserReady`; the included entry is a marker `Engine{ID:"browser", Owner:"", Provider:nil}`. `space/compress_worker.go` `compressCandidate`: marker -> `return nil` (defer to the claim route; candidate stays unleased for the browser poll). Browser not ready -> engine excluded -> server engine claims. Server-first registry order: tick claims for server as today; the claim route still races via lease conflict (documented: deterministic defer applies only to browser-before-server order).
- Space readiness map on `compressionWorker`: `map[sessionID]lastClaimAt` + mutex, TTL `browserReadinessTTL = 2m`; updated on every claim; pruned on read. `ScanCompression` snapshots `browserReady` from this map (no Runner signature change).

### Claim/write/release (space methods -> httpapi module)

- `(s *Space) ClaimCompression(ctx, sessionID)` (`compress_worker.go` owner): validate non-blank session id; resolve cfg (same closure as worker: AppValues + Profile.Get + `ConfigFromEffective`); if browser engine not enabled -> `{Enabled:false}` (client stops polling); mark readiness; iterate chats exactly as `ScanCompression` (`Chat.List`, skip missing/irregular), `ScanCompressed` with cfg policy, filter blank/compressed/leased, cap `min(cfg.MaxPerScan, browserClaimCap=8)`; per candidate `AcquireCompressionLease(owner "browser:"+sessionID, ttl = compressionLeaseMaxTTL 5m)`; `apperr.Conflict` skips candidate; returns `{Enabled, Settings{rate, model, quantize, force_tokens, drop_consecutive}, Claims[{ChatID, TurnID, Text, LeaseToken, ExpiresAt}]}`.
- Write/release reuse the existing chat wrappers unchanged: `Chat.WriteCompressed` (CAS on text + empty compressed_text; 409 on live-lease token mismatch; `written=false` no-op on stale CAS), `Chat.ReleaseCompressionLease`. No new write path, no engine column, owner string carries attribution.
- New route module `httpapi/compression_routes.go` registered in `route_modules.go` (`DefaultRouteModules`), all `AccessSession` (space-pinned, no admin): `POST /compression/claim` `{session_id}` -> claim response; `POST /compression/write` `{chat_id, turn_id, source, text, lease_token, model}` -> `{written}`; `POST /compression/release` `{chat_id, turn_id, lease_token}` -> 204 or `{released}` per existing module patterns. Keep compressed fields out of all row DTOs (`chat_test.go:466` invariant).

### Per-engine status

- `syscontrol.CompressionStatus` keeps `{provider, enabled, ready}` (server-engine summary) and adds `engines []{id, enabled, ready}` ordered server-then-browser. `enabled` = engine enabled in at least one open space's effective profile config (aggregate, documented); `ready`: server = existing `ProviderReady` logic, browser = any session within readiness TTL in any open space. main.go wires a space-manager aggregate (`compressionStatusFrom` extension, `cmd/chronicles/main.go:377-396`); space manager exposes the aggregate; httpapi `/admin/status` shape flows through regenerated contract.

### UI wiring

- `src/stores/compression.ts` (new Pinia store) is the SINGLE designated importer of `@/compression/*` (boundary-lint rule `L531-539` relaxed to allow exactly this store; no other layer). Owns: session id, poll loop (20s; stops on `enabled:false`; restarted by profile-config change watching `compression.engines`), lazy `client.init(model, quantize)` from claim settings on first claim batch, serial claim processing -> `client.compress(text, settings)` -> `sync.compression.write` -> `sync.compression.release` on failure, abandon claims with <60s lease margin (best-effort release), `onState` -> store state for the status surface.
- Worker protocol extension (backward compatible): `init` accepts `model?: "base"|"large"` alongside `quantize`; `manifest`/`runtime` honor a forced tier (auto keeps the adapter probe).
- Sync layer: `route-table.json` entries + regenerated `wire.generated.ts` (`npm run contracts:gen` after server regen of `docs/generated/http-contract.json` via `scripts/docs.ps1`), RPC ids `compression.claim|write|release` in `rpc-contract.ts` + handlers in `rpc-methods.ts` + facade exports. Components never import sync (unchanged rule).
- Surfaces: profile `compression.engines` editor added to `profile-config-core.ts` defs + `SettingsCompressionTab.vue` (today only 5 server keys exist, `profile-config-core.ts:758-791`); admin `compression.browser.*` system-config group + per-engine status badges in the existing admin compression section (`AdminCompressionServerSection.vue:73-155` extension; registry in `SettingsAdminTab.vue`).
- Mock parity: `mock-api.mjs` `compressionStatusDto` (~:956) gains `engines`; mock claim/write/release handlers (claim: enabled from mock profile engines, empty claims); `mock-contract.mjs` adds `compression.browser.` keys; `mock-smoke.mjs` extends the real anchors (`:7095-7119` admin status/system-config, `:7799-7894` profile compression block).

## Phases

- [x] **P1 - server config, arbitration, claim path.** App `compression.browser.*` schema+values+effects; `compressor.Config` browser parse + Enabled gate flip + `EnginesFor(cfg,p,browserReady)` + defer marker handling; space readiness map + `ClaimCompression`; unit tests mirroring `engines_test.go`/`config_test.go`/`compress_worker_test.go`.
- [x] **P2 - routes, status, contract regen.** `compression_routes.go` module + registration metadata/validation/CAS tests; `syscontrol` engines extension + main.go wiring + tests; regenerate `docs/generated/http-contract.json` (`scripts/docs.ps1`). Verified: `go build ./...`, `go vet ./...`, full `go test ./...` green from `server/`; contract regenerated via `scripts/docs.ps1`.
- [x] **P3 - UI store + sync wiring.** Contract regen, route-table, rpc ids/methods/facade, `stores/compression.ts`, boundary-lint relaxation, worker `init.model` extension, store unit tests (fake facade + fake worker; never ORT).
- [x] **P4 - surfaces, mocks, docs, plan flip.** Engines editor + admin browser group + status badges; mock-api/contract/smoke extensions; docs reconciliation; parent plan flip + changelog. Verified: full `npm run verify` green from `ui/nuxtui/` (typecheck; 233 files / 2537 unit tests; boundary/allowlist/vendor/design/deps/contract/selftests; build; mock-smoke 1715 checks); `contracts:gen` regen confirmed 179-route parity. `smoke:compression` parity gate unchanged (runtime untouched except `init.model`).

  Established decisions and deviations (P3/P4):
  - Admin browser config landed as a `compression-browser` group inside the existing compression admin section (single CAS draft), not a new admin tab; `SettingsAdminTab.vue` registry unchanged.
  - Store testability: `createCompressionEngine(deps)` factory seam exported from `stores/compression.ts`; boot wiring covered separately (started from `app/boot.ts` `initAuthedStores`); 11 store tests with fake sync/client seams.
  - `docs/blueprint.md`/`docs/functional-spec.md` live under `ui/nuxtui/docs/`, not repo root; edited there.
  - Claim response `expires_at` is epoch-ms; margin-abandon uses that directly.

  Established decisions and deviations (P1/P2):
  - Write route: wrong/stale/expired lease token is a 200 `{written:false}` CAS no-op (live `compress.WriteCompressed` never returns Conflict); conflict-skip semantics live only in claim acquisition. The spec's 409 note was drift against the repo.
  - Readiness map lives on the compression worker with a `Space` fallback map used only when no worker runs (browser-only spaces without a scan tick still claim).
  - Claim `Enabled` follows the registry browser entry; early-return profile gates (`use_server:false`, `server_profile:off`) still force worker `cfg.Enabled=false` as before — a disabled worker does not disable the claim route.
  - `scripts/docs.ps1 -Check` reports pre-existing non-ASCII lint in `companion/.venv`, `docs/plans/browser-compression*.md`, `ui/nuxtui/docs/compression.md`; flagged, not fixed (plans are exempt; others pending doc reconciliation in P4).

## Verification

- Server: `go build ./...`, `go vet ./...`, `go test ./...` (scoped suites first: `go test ./internal/compressor/... ./internal/compress/... ./internal/space/... ./internal/httpapi/... ./internal/syscontrol/...`).
- UI: `npm run verify` (ui/nuxtui); `smoke:compression` untouched (runtime unchanged); store logic covered by Vitest with fakes.
- Manual user action (recorded, not blocking): confirm reload cache-survival once in a real browser; if it fails, open an OPFS-backed model store issue.

## Non-goals

- Any change to `companion/`; per-turn compression UI controls; OPFS store (unless the manual check fails); model-choice beyond `auto|base|large`; removing the `/compress` command.
