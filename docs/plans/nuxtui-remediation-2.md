# Nuxt UI remediation 2 (post-Phase 7 second review)

Status: [~] in progress -- Session 1 triage/plan landed; R4a/R4b/R6 + R5 password-transition/retryAfter slices landed; R7 boundary-lint + R8 docs cleanup landed (`npm run verify` green); R1-R3/R4c/R5 remainder pending; R9 + 3 deep-dives trail cutover. Entry: [nuxtui-rebuild.md](nuxtui-rebuild.md) Phase 7 landed; [nuxtui-remediation.md](../archive/plans/nuxtui-remediation.md) WP1-WP16.5 landed, WP16.6 deferred (its mock behavioral-parity note is now concrete gate work here). Phase 8 cutover gated on R1-R8 + recorded real-server smoke run + explicit user sign-off; `ui/default` stays `/` until cutover.

Source: second deep-dive review after remediation-1 (segmented receipts A-D: mock<->real parity, auth/account, chat delete flow, alignment/architecture + 5 unstarted deep-dives). Baseline gates were green but mock-based (do not prove real-server behavior).

Anchors: UI project paths (`src/...`, `scripts/...`, `tests/...`, `playwright...`) are relative to `ui/nuxtui/`; server/root paths are repo-root-relative (`server/...`, `docs/...`, `root scripts/...`).

## Rules

- One owner per concern: extend/move the existing owner; delete superseded code and duplicates (pre-1.0: no shims). Never work around/stub a missing prerequisite; fix the owning layer.
- Every WP: UI WPs `npm run typecheck` -> scoped `npx vitest run <files>` -> `npm run verify` at slice exit; mock changes also `npm run mock:smoke`; `npm run build` (`UI_BASE=/nuxtui/`) only when routes/lazy imports/host change. Server WPs `go vet ./...` -> scoped `go test ./internal/...`; contract/shape changes run `root scripts/docs.ps1` then `npm run check:contract`. Browser smoke only per `ui/AGENTS.md` (max 1 accepted run per gate; `smoke:real` is the cutover gate run, not a debugging loop).
- Treat a finding as done only when its listed test/check exists and passes; if disk reality contradicts this plan, stop and record the deviation here (reopen owning WP; never patch forward).
- Same-track WPs share files and run sequentially; disjoint tracks run in parallel (see sequencing + slices).
- Reconcile `ui/nuxtui/docs/*` and `server/docs/*` when a WP changes a contract (R8 sweeps the stale/over-budget cases).
- Baseline tree: last commit `125d742` (design seed); phases 1-7, remediation-1 files, this plan, and the server WP8 `DeleteScope` hook are uncommitted. Record a baseline commit before the first WP edit so diffs are reviewable; preserve the uncommitted server hook (R1 builds on it; never discard it).

## Review corrections (do not re-investigate)

- Peer/popup DB mirrors are already shared-cleaned: the worker executes one Dexie transaction (`sync/resync.ts:241-322`); the real gap is missing server-delete consumers + in-memory UI state, not DB residue.
- Mock snapshot stage default `'pending'` vs server zero-value `''` is tolerated by the reducer (align for parity; not a UI bug).
- ui-state conflict shape, CAS core, merge-patch, caps already aligned (`mock-uistate.mjs` vs `server/internal/uistate/manager.go`); only revision validation, DeleteScope emission/filter/validation, and byte serialization diverge.
- Auth/account mock parity already checked for derived status fields/mode enum, step-up ownership/waiter cancellation, keep-flags, self/last-admin guards, invite flow, actor_password on known passwordless actor, audit shape; R4c audits only remaining behavior (password change/cookie clear, 429 throttle, actor_password rejections, audit limit, self password current check).
- Server `DeleteScope` before registry CAS is low risk (retry idempotent; premature `scope_removed` only if a later step fails).
- `dockSurfaceWindow` tombstone defect is confined to the dead helper; production path `src/composables/chatWorkspace.ts:126-145` is correct.
- UI rejecting `new === current` passwords is UX-only (server allows); audit limit `0` is a minor UI/server misalignment.
- Mock contract checks already validate server schema/route anchors; only behavioral semantics are hand-mirrored.
- `flushChatStages`/`regenerateCounts` are dead exports; listed unused routes (`apis.connections.list`, `apis.providers.list`, `chats.settings.get`, `uiState.namespaceDelete`) are non-blocking; extension trusted-renderer registry empty status is unconfirmed (decide intentional -> document, or wire, in R9).

## Decisions register (resolved)

| # | Resolution | WP |
|---|---|---|
| D1 | **Reasoning:** land server Phase 1 before cutover (frozen contract + UI lane already landed in Phase 2; last mock-only capability; isolated Go slice per reasoning-display.md). Contract regen settles before smoke/parity pins; close reasoning plan/backlog/PLAN on landing. User veto path (defer post-cutover) requires stripping mock-only reasoning emission + marking UI docs/server pending. | R2 |
| D2 | **Cutover gate / verification model:** Vitest + mock-smoke stay mock-backed (fast, deterministic); mock fidelity enforced by R4 parity fixes; real-server behavior enforced by a separate Playwright `smoke:real` gate (own config/script, NOT in `verify`; max 1 recorded run). Phase 8 gate = R1-R8 landed + `npm run verify` + Go tests + recorded `smoke:real` pass + explicit user sign-off. R9 + 3 deep-dives trail. | R3, R4 |
| D3 | **Chat delete policy (hybrid stop-before-delete + 404/cleanup):** live action/job -> confirm dialog states generation stops, send cancel action and wait settled (server 409 remains authority), then DELETE. DELETE success OR 404 -> always run idempotent local cleanup (worker stop jobs/streams, `removeChatLocal` incl. outbox/chat ui-state scope rows/live cursors/meta); local cleanup failures are non-fatal (complete remaining cleanup + surface notice/error, never reject after server success); non-404 DELETE errors keep chat + error. Delete conflict recovers via `current` revision + list refresh + retry affordance (not error-only). Server emits `scope_removed` only after successful registry CAS. All peers/popups evict deleted-chat in-memory state and react to the delete signal. | R1, R6 |
| D4 | **Admin `clear_password`:** expose in Admin > Users (confirm action; uses the single body-builder owner; server-mirrored capability/self/last-admin guards + derived refresh + audit); never permanently hide a server capability. | R5 |
| D5 | **Boundary-lint rules:** classify `composables/**` (no `@/sync`, no `@/views`; stores/contracts/shared/design/components/surfaces/app allowed), `surfaces/**` (no `@/sync`; views/components/app/stores allowed), `app/**` (no `@/sync`; views/components/stores/surfaces/router allowed); keep global Dexie/transport/SharedWorker rules; exceptions only explicit allowlist entries with blueprint-documented reason (none expected); add negative-proof selftests + blueprint layering table. Tree conflicts -> stop/report, do not weaken rules silently. | R7 |
| D6 | **Docs cleanup:** fix stale statuses (`ui/nuxtui/docs/AGENTS.md:3`, `ui/nuxtui/docs/blueprint.md:3`, `docs/layout.md:10`, "at scaffold"/"verify at scaffold" wording); remove `/lastreply` from FS composer command list and any UI command-list copy (server/UI rule-only 403; server allowlist stays authority); add `app.command-palette` to IA table; refactor `blueprint.md` (100), `functional-spec.md` (102), `information-architecture.md` (104), `surface-composition.md` (149) to <=90 lines in place (link owners, move deep spec); refresh reasoning wording post-R2; add remediation-2 links. | R8 |
| D7 | **429 `retry_after`:** add `retryAfter?: number` to `UiError`, map in `toUiError`, render wait hint in login/step-up/password/invite throttle UIs. | R5 |
| D8 | **`actor_password` unknown actor:** show the field whenever actor `has_password !== true` (unknown or false; hint "required if your account has no password"), send only when non-empty; server authoritative; mock aligned. | R4c, R5 |
| D9 | **Password-change transition:** after a successful change (all session families revoked, cookies cleared) transition to unauthenticated/login and skip authenticated loads; clear-password keeps session and current refresh path. | R5 |
| D10 | **Audit limit:** UI accepts `0` (server semantic); keep `new === current` rejection as documented UX-only guard. | R5 |
| D11 | **Real-server smoke harness:** Playwright gate `smoke:real` in `ui/nuxtui/` (not in verify; same cap as `smoke:browser`); built Go server on isolated temp data dir + port; local Node OpenAI-compatible stub provider (scripted paced text, throttle, retract, reasoning, hold, error-before/after-delta); seeding via REST/setup; fresh state per run; scenarios capped to the R3 list; one recorded gate run after R8. Failures diagnose via server logs/Go tests/unit tests (no retry loop; circuit breaker recorded here). | R3 |
| D12 | **Non-gate + logistics:** R9 minor seams and deep-dives (card extension authoring, prompt-cache keepalive UI fit, selection-delete semantics) are non-gate/post-gate; unstarted deep-dives stay tracked in the register below; baseline commit before first WP edit. | R9 |

## Sequencing

| Track | WPs (order) | Why grouped |
|---|---|---|
| T-S server | R1 -> R2 | both edit `server/internal/generation/job.go`; Go contract fixes settle before smoke/parity pins |
| T-M mock parity | R4a -> R4b -> R4c (R4c audit runs early in parallel) | shared mock modules (`scripts/mock-chat.mjs`, then `scripts/mock-api.mjs` delete + auth, `scripts/mock-uistate.mjs`) |
| T-A auth UI | R4c -> R5 | UI tests consume updated mock-auth semantics |
| T-C chat delete | R1 -> R4b -> R6 | server hook ordering + mock delete semantics before UI flow |
| T-G gate smoke | R3 deep-dive early (read-only); R3 impl after R1/R2/R5/R6 | real-server run proves fixed behavior |
| T-T tooling | R7 anytime before R8 | `scripts/boundary-lint.mjs` + selftests; blueprint layering edit before docs rewrite |
| T-D docs | R8 last before gate | reflects settled contracts |
| T-X minor | R9 post-gate (non-gate) | code hygiene |

**Cutover gate (Phase 8):** R1, R2, R3, R4a, R4b, R4c, R5, R6, R7, R8 + recorded `smoke:real` pass + user sign-off. R9 and 3 unstarted deep-dives may trail.

## Execution slices (subagent-sized)

| Slice | WP | Scope / exit | Depends on |
|---|---|---|---|
| S1 | R1 -> R2 (track) | Go fixes: provisional clear/snapshot invariant, DeleteScope after CAS; then reasoning Phase 1 + docs regen + plan closure | baseline commit |
| S1' | R4a | Mock streaming parity (throttle/retract, stage default, missing-job snapshot+`job_lost`, replay-before-owner-checks, transport-failure emitter) + mock smoke checks | none |
| S1'' | R7 | Boundary-lint layer rules (composables/surfaces/app) + negative-proof selftests + blueprint layering | none |
| S1d | R3-dive | `explore`: real-server smoke harness deep-dive receipt (server launch/env, stub provider, seeding, reset, process cleanup, scenario determinism) | none |
| S1e | R4c-audit | `explore`: auth/account mock<->server parity audit (divergence list recorded here before fixing) | none |
| S2 | R4b | Mock chat-delete + ui-state parity (`scope_removed`, job/stream stop, live-action guard; revision validation, DeleteScope semantics, serializer) + mock smoke | R4a |
| S3 | R4c | Auth/account mock parity fixes from S1e audit + mock smoke | S1e, R4b |
| S3' | R6 | Chat delete flow: cancel-then-delete confirm, 404 cleanup idempotence, conflict recovery, peer/popup eviction, tests | R1, R4b |
| S4 | R5 | Client auth/account: password transition, `UiError.retryAfter` + throttle hints, clear_password expose, actor_password unknown, audit-limit `0`; tests+docs | R4c |
| S5 | R3 | Implement `smoke:real` harness + scenarios; one qualifying run (diagnose failures without retry loop; record) | S1d, R1, R2, R4b, R6, R5 |
| S6 | R8 | Docs cleanup (statuses, `/lastreply`, IA table, <=90 line budgets, reasoning wording, links) | R1-R7 |
| G | Gate | `cd ui/nuxtui`: `npm run verify`; `go test` server suites; final `npm run smoke:real` (single recorded run) -> Outcome + user sign-off -> Phase 8 | S1-S6 |
| S7 (non-gate) | R9 | Minor seams cleanup | post-gate |

Batch note: S1/S1'/S1''/S1d/S1e are disjoint and can run in one parallel batch; S2 + (R2 within S1 tail) can overlap only if R2 is split out after R1; S3 + S3' are disjoint; keep file-overlapping WPs in one implementor run.

## Deep-dive register

| Deep-dive | State | Scope / next |
|---|---|---|
| Server stage-terminal provisional snapshot behavior | attached -> R1 (behavior resolved: clear provisional on stage terminal in rollup; snapshot carries none for terminal stages; Go test + R3 scenario 4) | R1 |
| Real-server smoke harness | attached -> R3 (deep-dive receipt in S1d before implementation; D11 constraints) | R3 |
| Card extension definition authoring | unstarted (post-gate) | authoring flow for tracked-data definitions (`ext_uid`/namespace/entry) in Library/extension UI; IA + validation deep-dive before any WP |
| Prompt-cache keepalive UI lane fit | unstarted (post-gate) | how [prompt-cache-keepalive.md](prompt-cache-keepalive.md) phases 1-4 (probe/refresh/compact policy, catalog/pricing) surface in nuxtui Settings/Context/Debug; no UI until server phases land |
| Selection-delete contiguous semantics | unstarted (post-gate) | selection model across turns (contiguous vs arbitrary), copy/move/delete guards, virtualized-row behavior, bulk-action UX |

## Work packages

### R1 [ ] Server: stage-terminal provisional clear + DeleteScope ordering (gate, D3)

Confirmed: server stage rollup updates state but never clears `st.provisional` (`server/internal/generation/job.go:433-446`), while snapshot serializes provisional for every stage (`server/internal/generation/job.go:731-742`) and mock/reducer clear on stage terminal -> stale live text after gap/reconnect when a stage ends before commit. Server `DeleteScope` runs before chat registry CAS (`server/internal/chat/registry.go:436-443`) -> premature `scope_removed` if a later step fails (retry idempotent; low risk).

- Clear stage provisional in every stage-terminal rollup (`done|remove|error`) and omit provisional for terminal stages in snapshot; mirror reducer semantics (`sync/streams.ts:97-113`). Go test: stage ends before commit -> no provisional in rollup/snapshot.
- Move `uistate.DeleteScope('chat:'+id)` after successful chat registry CAS/removal (keep idempotent); Go test failing delete emits no `scope_removed`. Build on the uncommitted WP8 hook.
- Update owning server docs (`server/docs/streaming.md` snapshot/rollup invariants; chat delete/lifecycle doc that states scope_removed ordering).
- Verify: `go vet ./...`; `go test ./internal/generation ./internal/chat ./internal/uistate ./internal/httpapi`.
- Decisions: D3.

### R2 [ ] Reasoning server Phase 1 + closure (gate, D1)

Confirmed: reasoning lane is mock-only (`reasoning is mock-only (server absent)`); UI lane landed against it in Phase 2; [reasoning-display.md](reasoning-display.md) server Phase 1 unstarted (its status line/backlog/PLAN stale).

- Execute reasoning-display.md Phase 1 frozen scope: `server/internal/generation/stream_retry.go` (`PreDeltaCall.OnReasoning`, chunk callback, `gotDelta` only for non-empty reasoning/text, post-reasoning error terminal), `server/internal/generation/provider_call.go` (wire `OnReasoning` -> `emitReasoning`), `server/internal/generation/types.go` (`ReasoningPayload`, `SnapshotPayload.Reasoning`), `server/internal/generation/job.go` (per-stage reasoning/reasoningSeq, ~40 ms coalesced flush shared with deltas, flush before commit/stage/cancel/error, clear on commit/terminal, snapshot map, terminal replay none); tests per phase incl. reply pipeline fake-SSE provider (reasoning precedes deltas, never in commit rows, stop/cancel clears).
- Docs: `server/docs/streaming.md`, `generation.md`, `chat-reply.md`, `providers.md` per phase; regen `root scripts/docs.ps1`; `cd ui/nuxtui; npm run check:contract` (stream events hand-typed; expect no wire diff, fix drift).
- Closure: mark reasoning-display.md phases `[x]`, update [backlog.md](backlog.md) Reasoning display -> implemented, update `docs/plans/PLAN.md` Active, move `reasoning-display.md` to `docs/archive/plans/`, changelog line.
- Verify: Go commands per reasoning-display.md Phase 3 (`go vet ./...`; `go test ./internal/generation ./internal/api ./internal/provider ./internal/httpapi`); root `scripts/verify.ps1` optional; ui `npm run check:contract`.
- Note: mock already emits reasoning (`scripts/mock-chat.mjs`); after this WP mock matches server (confirmed by R4a/R3).

### R3 [ ] Real-server smoke harness + cutover smoke run (gate, D11)

Confirmed (review A): green gates are mock-based; cutover behavior is unverified. Current mock smoke owns `/__mock` controls absent from production; no harness launches the Go server.

- Deep-dive first (S1d `explore`) resolving: built binary launch vs `go run` (path/env/port/data-dir lifecycle on Windows), fresh single-user setup flow + auth seeding via REST, stub provider design (local OpenAI-compatible SSE endpoint with scripted paced text, throttled deltas, retract-triggering markup, reasoning chunks, long hold for stop, error before/after delta), connection creation via admin REST, per-run reset (fresh data dir preferred), process teardown, config/script ownership (`ui/nuxtui/` Playwright project + `npm run smoke:real`; root scripts only orchestrate build if needed), and the verification-policy impact on `docs/verification.md`.
- Implement: `playwright.realsmoke.config.ts` + `npm run smoke:real` (separate gate, NOT in verify), stub provider module, `tests/real-smoke.spec.ts` scenarios capped to: (1) first-run setup + stub connection + new chat + send -> stream -> committed row; (2) hold -> partial text -> Stop keeps written text without marker -> reload resume; (3) throttle + retract marker-divergence reparses; (4) stage-terminal provisional resume (R1); (5) reasoning live precollapsed, cleared at commit, never row/history (R2); (6) chat delete idle + active-action cancel-then-delete + second-window/popup eviction (R6); (7) password change -> login transition (R5). Predicate waits, no fixed sleeps; one accepted run per gate (circuit breaker: a failing run is diagnosed from server logs/Go tests/Vitest; fixes recorded here; no retry loop).
- Docs: `ui/nuxtui/AGENTS.md` commands, `ui/nuxtui/docs/blueprint.md` test/check stack, `docs/verification.md` gate note.
- Exit: harness + scenarios; qualifying single run result recorded in Outcome; any real-server divergence reopens its owning WP + plan (no bypass).

### R4a [x] Mock streaming parity (gate)

Landed: mock-chat mirrors server streaming semantics: stage rollup zero-value `''` state with terminal provisional/reasoning clear and snapshot omission; `POST /__mock/stream` `script` mode configures one next-text-job parity script for `throttled` (`{attempt,retry_after,network}` pre-delta, job retry fields), `retract` (`{afterChunks,runes}` clamped rune tail removal, diagnostics/runtime text trim, delta sequence unchanged), and `transportFailure` (double `error` frame with monotonic ids then stream end, job continues); running actions with a missing job replay fixed `snapshot` + `job_lost` error at seq 1 instead of parking; `submitOwnerAction` resolves idempotency replay before payload validation and owner existence checks; mock smoke covers each path (1547 checks).

Confirmed: mock never emits throttled or retract (reducer handles both: `sync/streams.ts:97-113`; server emits `server/internal/generation/job.go:592-639`; mock only has rollup handling, no emitter). Mock snapshot stage default state `'pending'` vs server zero-value `''` (reducer tolerates). Mock hang/ordering: `openActionStream` parks forever when a running action has a missing job (`scripts/mock-chat.mjs:2211-2228`) vs server snapshot + `job_lost`; mock resolves owner existence before idempotency replay (`scripts/mock-chat.mjs:2338-2364`) vs `streaming.md:16` replay-skips-owner-checks; mock has no transport-failure emitter (server double-error + terminal error).

- Add mock emitters for throttled delta batches + retract (stage rollup parity), driven by mock control endpoint (`POST /__mock/stream` extension or scripted job behavior); align snapshot stage default state to server zero-value `''`.
- Missing running-action job -> emit snapshot + `job_lost` (never park); reorder mock to idempotency-replay before owner existence checks; add transport-failure mode (double error + terminal error).
- Extend mock smoke checks for each divergence; update `scripts/mock-chat.mjs` header parity note.
- Verify: `npm run mock:smoke`; `npm run verify` at slice exit.

### R4b [x] Mock chat-delete + ui-state parity (gate)

Landed: mock `DELETE /chats/{id}` mirrors server flow: registered live-action guard (running chat text action, `kind` job kind, message with job id), removes chat, calls `removeUiScope('chat:<id>')` (all UIs, always emits `scope_removed` including zero rows), and stops chat jobs/streams while notifying queued waiters and removing chat-owned actions/idempotency records; mock-uistate PUT decodes revision/schema_version as Go int64 (missing/null zero-value create, lexical floats/non-ints rejected before manager, negative manager detail) and serializes values like Go (`compactJSON` raw value bytes, HTML-escaped response, sorted-key raw-number patch marshal); DeleteScope validates/normalizes scope grammar and always advances the feed; mock smoke covers each path.

Confirmed chat delete mock: mock DELETE only removes `state.chats[id]` (`scripts/mock-api.mjs:5668-5676`); no `removeUiScope`, no `scope_removed` feed event, no job/stream stop; live-action guard narrower than server (only non-terminal text actions vs server rejecting any registered live action `server/internal/chat/overlay.go:138-149`).

Confirmed ui-state mock: rejects missing/non-int revision with 400 vs server int64 zero-value create; accepts `1.0` vs Go reject; DeleteScope zero-row event/UI filter/scope validation differ (server always emits `scope_removed` to all UIs, validates + normalizes; `scripts/mock-uistate.mjs:346-357` vs `server/internal/uistate/manager.go:449-470,452-455`); byte serialization (`<>&` escaping/number compaction) differs. Conflict shape/CAS core/merge patch/caps aligned (keep).

- Mock DELETE: mirror server flow order (live-action rejection for any registered live action; remove chat; `removeUiScope` + `scope_removed` to subscribed UIs; stop chat jobs/streams).
- ui-state mock: revision validation as int64 zero-value create, reject `1.0`; DeleteScope always emits `scope_removed` to all UIs incl. zero-row case, validates + normalizes scope grammar; align byte serializer (`<>&` escaping, number compaction).
- Extend mock smoke checks for every bullet.
- Verify: `npm run mock:smoke`; `npm run verify`.

### R4c [ ] Auth/account mock parity audit + fixes (gate, D8)

Confirmed: auth/account mock parity not sampled; derived status fields matched but behavior not checked.

- Audit (S1e `explore`, receipt recorded here): password change + cookie clear, clear-password session retention, 429 throttle (`retry_after` presence/shape/timing), `actor_password` acceptance/required matrix (known passwordless, known password, unknown actor), audit limit `0`, self password `current` check, session revoke families, setup/invite flows, last-admin/self guards.
- Fix every divergence in mock modules (`scripts/mock-api.mjs` + mock auth helpers); add mock smoke checks; keep aligned areas untouched.
- Verify: `npm run mock:smoke`; `npm run verify`.

### R5 [~] Client auth/account flows (gate, D4/D7/D8/D9/D10)

Progress: D9 password-change transition and D7 `UiError.retryAfter` + throttle wait hints landed; D4 admin `clear_password`, D8 unknown-actor `actor_password`, D10 audit limit `0` pending.

Confirmed:
- **Password-change transition bug:** server change revokes every session family and clears cookies (`server/internal/auth/sessions.go:670-672`, `server/internal/httpapi/auth_handlers.go:155-163`), but UI `changePassword` then runs authenticated `loadAccount(true)`/`loadSessions(true)` in `refreshAfterPasswordChange()` (`src/stores/account.ts:93-106`) -> 401 errors/stale account state after success. Clear-password keeps session, so only change is wrong.
- **429 `retry_after` dropped:** transport preserves it (`src/sync/transport.ts:114,450-454`) but `toUiError` drops it (`src/stores/helpers.ts:42-50`; `UiError` has no field) -> login/step-up/password/invite throttle UI shows no wait hint.
- **Admin `clear_password` hidden:** server/DTO support admin clearing another account's password (`src/contracts/wire.generated.ts:2881,2891`; `server/internal/auth/accounts.go:242-245,314-320`) but `buildUpdateAccountBody`/`buildResetPasswordBody` never send it (`src/components/settings/admin/admin-core.ts:311-345`) -> only self Account tab path exists.
- **`actor_password` hidden when actor unknown:** `src/stores/auth-modes.ts:101-103` treats unknown `has_password` as not required -> field hidden (`src/components/settings/admin/AdminUsersSection.vue:58`) while server requires it for passwordless actor (400).
- Minor: UI requires positive audit limit vs server accepts `0`; UI rejects `new === current` (server allows; UX-only, keep + document).

- Fix password transition: after successful change, skip authenticated loads and transition to unauthenticated/login state (status refresh or explicit route); clear-password path unchanged. Tests: change -> login state, no authenticated calls; clear keeps session.
- Extend `UiError` with `retryAfter`; map in `toUiError`; show wait hint in login/step-up/password/invite throttle UIs; tests.
- Expose admin `clear_password` in Admin > Users (confirm action calling the single body-builder owner; mirror server capability/self/last-admin guards; derived refresh + audit); tests + mock path from R4c.
- `actor_password`: show field when `has_password !== true` with hint; send only when non-empty; tests for known-passwordless/known-password/unknown.
- Audit limit accepts `0`; document `new === current` UX-only in plan/docs.
- Docs: update `ui/nuxtui/docs/functional-spec.md`/`blueprint.md` text where behavior changed (R8 budgets later).
- Verify: scoped Vitest + `npm run verify`.

### R6 [x] Chat delete flow: ordering/lifecycle + peer eviction (gate, D3)

Landed: server-first `chats.delete` treats 404 as already deleted, isolates worker-stop/mirror cleanup (non-fatal status error, never rejects after server success), adopts conflict `current` and refreshes list with retryable dialog; live text-turn confirm cancels then waits settled before DELETE (server 409 live-action authority; raced 409 surfaces retry hint). Worker broadcasts `chat-deleted` (local delete + chat-scope `scope_removed` shared cleanup) through `WorkerClient`/facade `chatDeleted$`; root consumer evicts `chatWorkspace` panels/defaults, `chatRowUi` buckets, and active chat, redirects main Chat route to Chats with notice, and PopoutView resets to a deleted notice. Docs updated; tests added in sync (actions/worker/worker-ports/worker-client/facade/ui-state), stores, app, popout, and ChatMainBar suites. Mock parity remains R4b.

Confirmed: server-first ordering - `chats.delete` does server DELETE, then `ctx.onChatDeleted` (stop jobs/streams), then `removeChatLocal` (`src/sync/rpc-methods.ts:641-646`); comment/test name say stop before. If stop/cleanup throws after server success, RPC rejects; retry gets 404 and skips stop/cleanup (encoded in `src/sync/__tests__/actions.test.ts:379-392`) -> server chat gone, stale local mirror/outbox. Delete conflict not recovered: `chats.remove` `runStoreMutation` `onConflict` only sets error (`src/stores/chats.ts:134-143`, `src/stores/mutation.ts:52-55`) -> current/new revision not applied, list not refreshed, delete stuck until manual refresh/resync. Live-turn delete: server 409 surfaced only; no cancel-then-delete flow (`src/components/chat/ChatMainBar.vue:179-204`). Peer/popup state: DB data shared-cleaned via worker transaction (`sync/resync.ts:241-322` called in worker RPC); real gap: no consumer for server `ChangeDeleted`/`chat_deleted` outside worker; peer/popup bound to deleted chat keeps active chat in-memory state; `chatWorkspace` localPanels/defaultDerivedChats and `chatRowUi` bucket never evicted on delete (`src/stores/chatWorkspace.ts:323-330`, `src/stores/chatRowUi.ts:698-721`); popout route doesn't react (`src/views/PopoutView.vue:65-84`).

- Policy per D3: implement cancel-then-delete confirm for live action/job (cancel action + wait settled -> DELETE); DELETE success or 404 -> always run idempotent local cleanup; wrap post-delete cleanup so its failure never rejects after server success (report non-fatal, finish remaining cleanup); non-404 errors keep chat + error. Update `src/sync/__tests__/actions.test.ts:379-392` + add tests (404 cleanup, cleanup-throw, cancel-then-delete, 409 race).
- Delete conflict recovery: apply `current` revision + refresh list + retry affordance; tests.
- Peer/popup eviction: add chat-deleted consumer/signal for non-worker UI instances clearing active chat + `chatWorkspace` localPanels/defaultDerivedChats + `chatRowUi` buckets; popout reacts (redirect/reset to Chats with notice); tests (second window/popout).
- Server hook ordering handled in R1; mock semantics in R4b.
- Verify: scoped Vitest + `npm run verify`.

### R7 [x] Boundary-lint layer rules for composables/surfaces/app (gate, D5)

Landed: `scripts/boundary-lint.mjs` classifies `composables/**` (no `sync`/`views`), `surfaces/**` and `app/**` (no `sync`; global Dexie/transport/SharedWorker rules unchanged); explicit `scripts/boundary-allowlist.json` exceptions (`{rules:[{file,rule,specifier,reason}]}`; missing/invalid/empty-reason/unknown-rule/stale entries fail; shipped empty); `scripts/check-selftests.mjs` negative-proof fixtures for each layer, allowlist suppression/staleness, and missing/invalid config; blueprint layering table/allowlist/folder tree + AGENTS/docs updated.

Confirmed: `scripts/boundary-lint.mjs` doesn't classify `composables/`, `surfaces/`, `app/` (only global dexie/reka/transport checks); current tree clean of `@/sync` imports there -> latent hole.

- Add layer classification per D5 (composables: no `@/sync`, no `@/views`; surfaces: no `@/sync`; app: no `@/sync`; global Dexie/transport/SharedWorker rules unchanged; allowlist mechanism with blueprint-documented reasons).
- Add negative-proof selftest fixtures for each rule (`scripts/check-selftests.mjs` harness).
- Docs: `ui/nuxtui/docs/blueprint.md` layering table (coordinate with R8 budget rewrite).
- Verify: `npm run verify` (includes selftests).

### R8 [x] Docs cleanup (gate, D6)

Landed: stale statuses/scaffold wording fixed (`ui/nuxtui/docs/AGENTS.md`, `blueprint.md`, `docs/layout.md`, design-system); `/lastreply` removed from composer slash command list (server/rule-only noted); `app.command-palette` added to IA surface table; `blueprint.md` 87, `functional-spec.md` 90, `information-architecture.md` 90, `surface-composition.md` 89 lines (all <=90, owners linked, diagrams/deep detail deduped); reasoning statuses aligned (`reasoning-display.md` UI lane [x], backlog rows, PLAN active; server Phase 1 pending per R2/D1); remediation-2 links in `ui/nuxtui/AGENTS.md` + `ui/nuxtui/docs/AGENTS.md`.

Confirmed drift: stale "not scaffolded" statuses (`ui/nuxtui/docs/AGENTS.md:3`, `ui/nuxtui/docs/blueprint.md:3`, `docs/layout.md:10`); `/lastreply` listed as composer command (`ui/nuxtui/docs/functional-spec.md:35`) but server/UI rule-only 403; IA table omits `app.command-palette` (`information-architecture.md`); line budgets exceeded (`functional-spec.md` 102, `information-architecture.md` 104, `surface-composition.md` 149, `blueprint.md` 100 vs docs/AGENTS <=90); reasoning wording stale (R2 owns reasoning-display/backlog; sweep ui docs); plan links incomplete (`ui/nuxtui/AGENTS.md:23`).

- Fix status lines + "at scaffold"/"verify at scaffold" wording; update `docs/layout.md:10`; add remediation-2 link to `ui/nuxtui/AGENTS.md` docs list.
- Remove `/lastreply` from FS composer command list and any UI command-list copy; align with server allowlist (rule-only 403) + update client `ActionRequest` list if applicable; tests if present.
- Add `app.command-palette` to IA table.
- Refactor the four over-budget docs in place to <=90 lines (dedupe via links to owners; keep hard contracts/invariants; move deep specs to phase specs/plans/server docs).
- Sweep reasoning wording to present truth (live lane; memory-only; no stale "pending").
- Verify: line counts per file <=90; link/anchor grep; `npm run verify` if any code/test changed.

### R9 [ ] Minor seams (non-gate, trailing)

Confirmed: `dockSurfaceWindow` writes close tombstone without dock intent and has no production callers (real path `src/composables/chatWorkspace.ts:126-145` correct); `flushChatStages`/`regenerateCounts` dead exports; client `ActionRequest` type `z.string()` vs server allowlist; unused routes (`apis.connections.list`, `apis.providers.list`, `chats.settings.get`, `uiState.namespaceDelete`); extension trusted-renderer registry empty (confirm intentional -> document in blueprint/surface-composition, or wire).

- Delete dead helper/exports or wire them; tighten `ActionRequest` to server allowlist literal union (coordinate `contract-check`); remove/normalize unused route cases or document owners; decide trusted-renderer registry status and record.
- Verify: `npm run verify`.

## Outcome

- [ ] R1-R8 gate WPs landed; results + deviations recorded below (or in WP headings).
- [ ] Reasoning server Phase 1 landed; reasoning plan archived + backlog/PLAN updated (R2).
- [ ] R3 `smoke:real` harness built + single recorded gate run (pass/fail + scenario list): pending.
- [ ] Gate: `npm run verify` green; Go tests green; `smoke:real` pass recorded; explicit user sign-off -> Phase 8.
- [ ] R9 + 3 unstarted deep-dives tracked as trailing/post-gate.

## Verification

- UI WP: `cd ui/nuxtui`; `npm run typecheck`; scoped `npx vitest run <files>`; `npm run verify` at slice exit; `npm run mock:smoke` for mock WPs; `npm run build` (`UI_BASE=/nuxtui/`) when routes/lazy imports/host change.
- Server WP: `go vet ./...`; scoped `go test ./internal/<pkg>`; contract regen `root scripts/docs.ps1` + `npm run check:contract` when shapes change.
- Gate: `npm run verify` (R1-R8) + Go suites + single `npm run smoke:real` run recorded in Outcome + user sign-off -> [nuxtui-phase-8.md](nuxtui-phase-8.md).
- Docs reconciliation per WP: `ui/nuxtui/docs/{functional-spec,information-architecture,surface-composition,blueprint,design-system}.md`, `server/docs/*` for R1/R2, `docs/layout.md` for R8; `nuxtui-phase-7.md` untouched (superseded notes live here).
