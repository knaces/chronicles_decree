# Phase 4 - UI lane (presence detector, intent RPC, settings; nuxtui parity)

Status: [ ] pending. `ui/default` controls active; `ui/nuxtui` contract parity now, UI controls deferred to its Phase 5/6 surfaces (active session owns nuxtui implementation).
Depends on: Phase 3 route/contracts/mocks + Phase 1 config fields.

## Purpose and exit

Report truthful per-window user activity to the server (`visible` + recent interaction, per peer window, no leader/outbox replay) and expose billing/keepalive settings where cache config is already edited. Exit: ui/default pure gate/visibility/interaction tests + settings tests + mock handler + minimal browser smoke; both UI contract checks green; nuxtui parity recorded/done for contracts/mocks only.

## Scope

- `ui/default` presence detector at chat workspace root + chat-bound popouts; throttled direct RPC via sync layer/SharedWorker; reset on chat switch/close; clear on hide/blur/pagehide/idle.
- `ui/default` ScrollPage profile cache fieldset adds `billing_mode` + `keepalive`; connection editor typed controls write into existing `scroll` override JSON; settings draft/validation/patch/provenance/reset updated; docs updated.
- `ui/nuxtui`: contract/route-table/mock parity already in Phase 3; same detector/settings controls land when Phase 5 connection editor / Phase 6 Scroll tab exist; no duplicate server state or parallel orchestration.

## Detailed design

### Presence detector (`ui/default`; same pure design for nuxtui later)

- Pure gate module (testable without DOM), e.g. `src/components/chat/presence-gate.ts` or sync/helper module: inputs `{visible, focused?, interactionKind, lastInteractionAt, now, windowId, chatId}` -> active boolean + report payload; rules: active iff `visible === true` AND `lastInteractionAt` within `INTERACTION_WINDOW_MS` (default e.g. 60s, align server `activity_window_secs`; document constant) AND `interactionKind` is a real interaction (`typing/input`, timeline `scroll`/`wheel`/touch/pointer, workspace `pointerdown`/`keydown`); `focus`/composer-focus alone is not active; hidden never active; idle expiry stops reporting; abandoned visible decays inactive. Expose any-peer semantics client-side only as reporting; server aggregates peers.
- Per-window state: unique `window_id` generated at document boot (`crypto.randomUUID()`, not shared across tabs/popouts; no leader election per blueprint). Attach detector at workspace root (`views/ChatView.vue` + chat-bound `PopoutView.vue`; main chat workspace and popped-out chat peers each report independently) via composable/store action using existing `@vueuse/core` (`useDocumentVisibility`/`useWindowFocus` or plain visibilitychange/focus listeners + local activity listeners); store is per-window Pinia keyed by active chat id, reset on chat switch/close.
- Event sources: composer input/draft change (`Composer.vue` input/typing), timeline `scroll.passive`/wheel/touch (`ChatHistory.vue`), pointerdown/keydown within chat workspace; record last interaction timestamp locally; throttle/debounce reports (e.g. leading edge on inactive->active, then at most once per ~10s while active; only when `visible`); send clear immediately on `visibilitychange` hidden, window blur/pagehide, chat close, idle expiry (`visible:false`/`interaction:none`). No periodic network heartbeat while idle.
- Transport: only `sync/` touches transport; add a facade/worker RPC method (e.g., `chats.cacheIntent`) dispatching `POST /chats/{chatID}/cache/intent` with `{window_id, visible, interaction}`; direct fire-and-forget RPC, **not** outbox (ephemeral presence must never replay later; failures ignored silently, no retry/pause group); worker route table/handler generated; mock API returns 204. No per-window SharedWorker metadata needed unless transport requires; each document passes its own `window_id`. No server persistence/UI-state feed.
- Tests: pure gate transitions (visible/interaction/timeout/hidden/focus-only), throttle/debounce/clear, chat switch/close, popout independent window id, RPC payload shape/mock; happy-dom component test wiring composer/timeline events; no request when hidden/idle.

### Settings controls (`ui/default`)

- Profile defaults: `ScrollPage.vue` "Provider cache" fieldset adds `billing_mode` select (`payg`, `subscription` with short hint: subscription/credit plans that bill cached tokens as input disable keepalive/probes) and `keepalive` select (`auto`, `off`); update `settings-core.ts` `ScrollCacheSettings`/`ScrollSettingsValues`, `settings-helpers.ts` `ScrollDraft`/from-values/validate/patch/`SCROLL_CACHE_NUMBER_FIELDS` equivalents, provenance/reset paths (`settings.ts`), tests `settings-helpers`/`settings-core`/ScrollPage.
- Connection override: connection editor gets typed `billing_mode` + `keepalive` controls writing inside the existing `scroll_json`/scroll override object (extend `connection-helpers.ts` draft parse/serialize/validation; no new `ConnectionDTO` field; server strict decode validates). Show hint that billing mode is per connection/plan. Optional advanced override JSON stays reachable via existing raw editor (documented, not required in UI).
- Mocks/contracts: `mock-contract.mjs` scroll cache key validator updated in both projects (Phase 1 did schema keys; Phase 4 adds UI wiring/validation tests); `mock-smoke` connection scroll cache validation cases.
- Docs: `ui/default/docs/functional-spec.md` Connections/Settings/composer notes; `ui/default`/`ui/nuxtui` docs update in their phases.

### `ui/nuxtui` parity

- Contract/mock/route-table parity for `cache/intent` and scroll cache fields is required immediately (contract check enforces every server route/schema in both projects); done in Phase 3/1 with active session coordination.
- Presence detector + typed settings controls land with nuxtui Phase 5 connection editor and Phase 6 Scroll tab (same shared contract/pure gate rules; reuse planned `chat.context`/`ChatContextBar` or store primitives; no parallel server state, no leader election). Do not add UI-only state/endpoints; defer until those surfaces exist to avoid duplicate/placeholder ownership.

## Files and anchors

- `ui/default/src/views/ChatView.vue`, `PopoutView.vue`, `components/chat/Composer.vue`, `ChatHistory.vue`, `stores/chat.ts` (per-window state/presence) + new pure gate/composable tests.
- `ui/default/src/sync/facade.ts`, `worker.ts`/`worker-rpc.ts`, `rpc-methods.ts` (new RPC method), `contracts/route-table.json`/generated wire.
- `ui/default/src/views/settings/pages/ScrollPage.vue`, `stores/settings-core.ts`, `stores/settings.ts`, `components/settings/settings-helpers.ts`, `components/settings/connection-helpers.ts`, `ConnectionsPanel.vue`, tests.
- `ui/nuxtui` contract/mocks parity (Phase 3 done) + later `src/views/ConnectionsView.vue`/`SettingsView.vue` Phase 5/6 implementations; `ui/nuxtui/src/components/chat/ChatComposer.vue`, `ChatTimeline.vue`, `ChatWorkspace.vue`, sync facade/worker for detector parity.
- Docs: UI functional-spec/surface-composition/blueprint touchpoints.

## Verification

- Both UI projects: `npm run contracts:gen`, contract check, `npm run verify`, mock smoke; `ui/default` targeted vitest for gate/settings/mocks + minimal browser smoke (settings save roundtrip and intent RPC 204/no console errors without waiting real idle; fake timers for idle expiry).
- Server unchanged in this phase; ensure no contract drift after regeneration.
