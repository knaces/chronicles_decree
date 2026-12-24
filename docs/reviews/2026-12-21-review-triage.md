# General design and code review - triage (2026-12-21)

Scope: verify the preliminary [code](2026-12-21-code-review.md), [RP](2026-12-21-rp-review.md), and [UI](2026-12-21-ui-design-review.md) reviews against current sources; inspect the sync identity boundary and generated-command settlement. Preserve pre-existing work. This is a bounded review, not a full codebase audit or rendered UI assessment.

## Fixed / verified

| Finding | Resolution / start point |
|---|---|
| Companion cold health blocks | `companion/compressor_server.py`: `ReadinessState.ensure` single-flights the import outside the lock; `/health` reads a nonblocking snapshot. Regression test in `test_compressor_server.py`. |
| Linux installer sed replacement | `packaging/linux/install.sh`: escape replacement metacharacters; Linux execution and systemd grammar remain unverified (see below). |
| Browser compression stop and model lifetime | `ui/nuxtui/src/stores/compression.ts`: invalidate outstanding polls, dispose runtime, release leases best-effort, prevent new writes after stop. Re-enable initializes a fresh runtime; already submitted writes cannot be recalled. |
| Worker send failure | `ui/nuxtui/src/compression/client.ts`: remove pending request entries on synchronous post failure. |
| Compression registry order | `server/internal/compressor/engines.go` (`BrowserMayClaim`), `space.ClaimCompression`: browser claims only when browser is the first enabled engine; server-first leaves work to the terminal server executor. Align UI profile gate/reorder and mock claims; live leases keep their normal CAS ownership. |
| Compression readiness/session bounds and ownership | `server/internal/httpapi/compression_routes.go`, `space/compress_worker.go`: 128-byte session ID maximum and 256 readiness entries per open space, TTL pruning and oldest-entry eviction; consolidate duplicate worker/fallback readiness maps under `Space`. |
| Party repeated RNG | `server/internal/generation/phases.go`: seed from chat ID and committed turn counters; same-turn retries repeat; across chats/turns selection can vary. |
| Premature sticky presence | `server/internal/generation/phases.go`: persist incoming presence only for selected members with committed party rows; canceled partial commits still settle. |
| Sync mirror account isolation (new) | `ui/nuxtui/src/sync/worker.ts`: compare persisted `META_ACCOUNT` against current authenticated account before overwriting identity; reset unowned/mismatched mirror before publishing authenticated status, including worker restart. Same-account reload preserves drafts/outbox. |

## Confirmed problems / design decisions still open

Ordered by impact and implementation dependency; do not treat all as equivalent bugs.

| Priority | Finding / evidence | Next work |
|---|---|---|
| P2 | Account transition fencing (new): sync's `performAuthRefresh` stops feed/job tasks and pauses new dispatch during reset, but already-started direct RPCs/outbox work may outlive the transition. | Audit `worker.ts`, `rpc-methods.ts`, `outbox.ts`, and local materialization; make a profile/session generation fence cover request dispatch, abort, and late writes; test switch/logout with pending work. Cold boot fix above does not prove active transition isolation. |
| P2 | Suppressed-only phase commands (new): `generation/phases.go` `planPhaseOutput`, `planSinglePartyOutput`, and grouped paths discard transformed command/tag output when visible text is empty. `postPhaseCommands` runs only for committed rows; `executeMainStage` explicitly dispatches suppressed-only commands. Diverges from `server/docs/actions.md` and `chat-reply.md`. | Define attribution and execution policy for valid suppressed-only party/universe sections vs unmatched/failed commits; separate command settlement from row planning without creating phantom rows. Test success, cancel, failure, partial group, and replay. |
| P2 | Nuxt UI vendor reuse gap (UI findings 1-2, 4): `AppContainer`, `ContainerBody`, `SplitPaneLayout`, `ListPane` and custom panel resize mechanics rebuild vendor-covered functionality. Real browser popouts are independent ordinary Vue/Nuxt UI routes; Dexie/shared sync communicates data, not layout. Installed Nuxt UI exposes `Page*`, `DashboardGroup`/`DashboardPanel`/`DashboardResizeHandle`, `Splitter`, and `Chat*` components. | Prototype vendor page, dashboard/splitter and chat primitives against actual app contracts; use `UModal` + small VueUse `useDraggable` adapter where needed. Require concrete unmet capability before retaining custom behavior; reuse surface content, not mandatory universal chrome. Verify scroll, focus, 320px/200% zoom and resizing. Panel-local draggable arrangement remains separate deferred work. |
| P3 | Compression config race: a scan resolves one registry snapshot per tick, a browser claim resolves the current config independently. | Preserve live leases; arbitration is best effort across a simultaneous reorder, and lease/CAS prevents competing writes. Revisit only if strict atomic reconfiguration is required. |
| P3 | Compression eligibility: `compressor.Config.Enabled` also reflects app server toggle/profile `use_server`/`server_profile`, while browser eligibility is registry-only. A server-first registry with server scanning disabled has no eligible executor. | Clarify whether these server-specific switches should skip server in arbitration or whether profile order always wins; align server, browser gate, effective config and status together if changing policy. |
| P3 | Auth/NotFound shell (UI finding 3): both use vendor cards with locally centered outer layout; auth deliberately omits authenticated chrome, not-found intent unclear. Bare div placement is not itself a vendor violation. | Include no-chrome/error variants in shell mapping; align landmarks/responsive behavior only after defining host contract. |
| P3 | Installer systemd quoting: `chronicles.service` substitutes paths into `ExecStart`, `Environment`, `WorkingDirectory`, `EnvironmentFile`; sed escaping alone does not establish systemd argument/specifier semantics. | Decide supported path characters; reject unsupported input or implement unit-specific quoting. Linux syntax/render/verify smoke with spaces, ampersand, backslash and percent. |
| P3 | SillyTavern group greetings: `sillytavern/map.go` flattens `group_only_greetings` into default-scenario list with warning; `TestParseJSONV1V2V3Mapping` expects it. | Decide whether to preserve audience restriction in greeting schema/UI vs deliberately flatten and warn. Test solo and party selection if behavior changes. |

## RP verification targets (unverified, not confirmed defects)

- **Prompt/lore append parity:** `scroll/contributors.go` (`evaluateLoreRebuild`, `collectLoreEntries`, `buildLoreContext`) and rolling append use the same source/trigger machinery, but have different snapshots and lifecycle filters. Test one cold/rolling fixture across trigger windows, recursion, permanent/transient/forced insertion, independent surfaces, and party/universe boundaries.
- **Provider transcript contracts:** `scroll.RenderMessages` has unit coverage (`TestRenderMessagesContract`; `scenario_scope_test.go`), not a representative end-to-end profile/provider transcript proof. Capture scene, party, universe reaction, image-textgen requests with active scenario, macros, scoped lore, regex, and final-role rules; check order and roles at provider boundary.
- **Mutation/cache continuity:** `scroll.ResolveEntryKey` and `RecordResponse` isolate keys by chat, provider, surface, grouping, profile, scope; engine tests prove basic prefix stability/lore append. Test mutation notification -> invalidation/rebuild for branch, edit, move, regenerate, continue, greeting/scenario switch, provider identity; assert response ID reuse only for compatible prefix/key.
- **Generated actions:** `generation/reply.go` `postCommit` handles commands and tags after main settlement; phase paths differ as noted above. Recovery in `generation/manager.go` marks nonterminal persisted actions `job_lost`, rather than re-running them. Test replay/resume and cancellation without duplicate side effects; distinguish normal at-most-once execution from crash-window loss (no durable command transaction is proven).
- **Party selection/settlement:** grouped empty/partial presence settlement has focused regression coverage; exercise repeated explicit party actions within the same turn (seed policy intentionally stable at turn scope) and full cancellation/last-spoke flow.

## Other observations

- `archive/` contains tracked historical UI material; `companion/.venv` is ignored and has no tracked files. Do not delete by directory name.
- Preliminary UI static checks pass but do not establish primitive reuse or visual correctness. No broader layout migration or browser automation in this review.

## Verification

- Companion: `python -m unittest test_compressor_server.py` (18 tests pass).
- Party: `go test ./internal/generation ./internal/party -count=1`, `go vet ./internal/generation ./internal/party` pass; seed stability and empty/partial grouped settlement regressions.
- Compression server: `go test ./internal/compressor ./internal/space ./internal/httpapi -run 'TestBrowserMayClaim|TestClaimCompression|TestBrowserReadiness|TestValidateCompressionRequests' -count=1` passes.
- Server vet: `go vet ./internal/generation ./internal/party ./internal/compressor ./internal/space ./internal/httpapi` passes.
- Browser compression/profile gate: scoped Vitest (42 tests pass), `npm run typecheck` and `npm run mock:smoke` pass.
- Sync: scoped Vitest (`worker-auth`, `worker-identity`, `worker`, `worker-liveness`), 38 tests pass.
- UI layout checks: `check:design`, `check:vendor`, `check:allowlist` pass; no rendering verification.
- Installer: Bash unavailable on Windows; no Linux syntax or render smoke.
