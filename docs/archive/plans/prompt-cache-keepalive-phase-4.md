# Phase 4 - UI lane (presence detector, intent RPC, settings)

Status: [x] complete. Landed as: pure gate `src/shared/presence-gate.ts` (boundary lint bars stores from `components/`, so the `components/chat/presence-gate.ts` anchor moved to `shared/`) with the `window_id` singleton; detector composable `src/composables/use-chat-presence.ts` attached at `ChatView.vue`/`PopoutView.vue` roots (composer input -> typing, timeline scroll capture/wheel/touch, workspace pointerdown/keydown -> pointer/key; focus/composer-focus never qualifies; clear on hide/blur/pagehide/switch/close/idle); store lane additive in `stores/chat.ts` (presence session dropped in `resetChatLocalState`); transport via the existing direct-call RPC lane (`rpc-contract`/`rpc-methods`/`facade` -> worker `requestRoute`, 204; never outbox/Dexie). Settings: def-driven profile selects in `stores/profile-config-core.ts` (the `profile-form-helpers.ts`/`use-profile-config-form.ts` anchors needed zero changes; `SCROLL_SETTING_SECTIONS` already listed Prompt cache); connection typed controls + draft/validation in `stores/connections-core.ts` (the `connection-helpers.ts` anchor does not exist; `connection-editor-draft.ts` is editor binding only). Mock: `chats.cacheIntent` records the last report per chat under mock-only `/__mock/state` (cleared on `/__mock/reset`) so the browser smoke observes the worker-owned RPC; mock-smoke gained bad `keepalive` 400 + bad-enum profile-patch cases. Verification: full `npm run verify` green (mock-smoke 1699 checks; contract 176 routes / 161 RPC ids); browser smoke - both new phase cases green (presence interaction report; settings save/reload roundtrip); 2 older suite failures are pre-phase-4 chat-turn-ui wave breakage (stale popout locator; reload-resume live teardown) recorded in [backlog](../../plans/backlog.md).
Depends on: Phase 3 route/contracts/mocks + Phase 1 config fields.

## Purpose and exit

Report truthful per-window user activity to the server (`visible` + recent interaction, per peer window, no leader/outbox replay) and expose billing/keepalive settings where cache config is already edited. Exit: ui/nuxtui pure gate/visibility/interaction tests + settings tests + mock handler + minimal browser smoke; UI contract check green.

## Scope

- `ui/nuxtui` presence detector at chat workspace root + chat-bound popouts; throttled direct RPC via sync layer/SharedWorker; reset on chat switch/close; clear on hide/blur/pagehide/idle.
- `ui/nuxtui` Settings Scroll tab profile cache fieldset adds `billing_mode` + `keepalive`; connection editor typed controls write into existing `scroll` override JSON; settings draft/validation/patch/provenance/reset updated; docs updated.
- `ui/nuxtui`: contract/route-table/mock parity already landed (the intent route is `chats.cacheIntent`, 204 no body); the connection editor and Scroll tab already exist; add only the detector/settings controls; no duplicate server state or parallel orchestration.

## Detailed design

### Presence detector (`ui/nuxtui`)

- Pure gate module (testable without DOM), e.g. `src/components/chat/presence-gate.ts` or sync/helper module: inputs `{visible, focused?, interactionKind, lastInteractionAt, now, windowId, chatId}` -> active boolean + report payload; rules: active iff `visible === true` AND `lastInteractionAt` within `INTERACTION_WINDOW_MS` (default e.g. 60s, align server `activity_window_secs`; document constant) AND `interactionKind` is a real interaction (`typing/input`, timeline `scroll`/`wheel`/touch/pointer, workspace `pointerdown`/`keydown`); `focus`/composer-focus alone is not active; hidden never active; idle expiry stops reporting; abandoned visible decays inactive. Expose any-peer semantics client-side only as reporting; server aggregates peers.
- Per-window state: unique `window_id` generated at document boot (`crypto.randomUUID()`, not shared across tabs/popouts; no leader election per blueprint). Attach detector at workspace root (`views/ChatView.vue` + chat-bound `PopoutView.vue`; main chat workspace and popped-out chat peers each report independently) via composable/store action using existing `@vueuse/core` (`useDocumentVisibility`/`useWindowFocus` or plain visibilitychange/focus listeners + local activity listeners); store is per-window Pinia keyed by active chat id, reset on chat switch/close.
- Event sources: composer input/draft change (`ChatComposer.vue` input/typing), timeline `scroll.passive`/wheel/touch (`ChatTimeline.vue`), pointerdown/keydown within chat workspace; record last interaction timestamp locally; throttle/debounce reports (e.g. leading edge on inactive->active, then at most once per ~10s while active; only when `visible`); send clear immediately on `visibilitychange` hidden, window blur/pagehide, chat close, idle expiry (`visible:false`/`interaction:none`). No periodic network heartbeat while idle.
- Transport: only `sync/` touches transport; add a facade/worker RPC method (e.g., `chats.cacheIntent`) dispatching `POST /chats/{chatID}/cache/intent` with `{window_id, visible, interaction}`; direct fire-and-forget RPC, **not** outbox (ephemeral presence must never replay later; failures ignored silently, no retry/pause group); worker route table/handler generated; mock API returns 204. No per-window SharedWorker metadata needed unless transport requires; each document passes its own `window_id`. No server persistence/UI-state feed.
- Tests: pure gate transitions (visible/interaction/timeout/hidden/focus-only), throttle/debounce/clear, chat switch/close, popout independent window id, RPC payload shape/mock; happy-dom component test wiring composer/timeline events; no request when hidden/idle.

### Settings controls (`ui/nuxtui`)

- Profile defaults: `components/settings/SettingsScrollTab.vue` "prompt cache" fieldset adds `billing_mode` select (`payg`, `subscription` with short hint: subscription/credit plans that bill cached tokens as input disable keepalive/probes) and `keepalive` select (`auto`, `off`); update `composables/profile-form-helpers.ts` `SCROLL_SETTING_SECTIONS` and the shared profile form controller paths (`composables/use-profile-config-form.ts`), provenance/reset paths, tests (`SettingsScrollTab` tests + profile-form helpers).
- Connection override: connection editor gets typed `billing_mode` + `keepalive` controls writing inside the existing `scroll_json`/scroll override object (extend `components/connections/connection-editor-draft.ts`/`connection-helpers.ts` draft parse/serialize/validation; no new `ConnectionDTO` field; server strict decode validates). Show hint that billing mode is per connection/plan. Optional advanced override JSON stays reachable via existing raw editor (documented, not required in UI).
- Mocks/contracts: `mock-contract.mjs` scroll cache key validator updated (Phase 1 did schema keys; Phase 4 adds UI wiring/validation tests); `mock-smoke` connection scroll cache validation cases.
- Docs: `ui/nuxtui/docs/functional-spec.md` Connections/Settings/composer notes; `ui/nuxtui/docs/surface-composition.md`/`blueprint.md` touchpoints.

## Files and anchors

- `ui/nuxtui/src/views/ChatView.vue`, `PopoutView.vue`, `components/chat/ChatComposer.vue`, `ChatTimeline.vue`, `ChatWorkspace.vue`, `stores/chat.ts` (per-window state/presence) + new pure gate/composable tests.
- `ui/nuxtui/src/sync/facade.ts`, `worker.ts`/`worker-rpc.ts`, `rpc-methods.ts` (new RPC method), `contracts/route-table.json`/generated wire.
- `ui/nuxtui/src/components/settings/SettingsScrollTab.vue`, `composables/profile-form-helpers.ts`, `composables/use-profile-config-form.ts`, `components/connections/ConnectionEditor.vue`, `connection-editor-draft.ts`, `connection-helpers.ts`, tests.
- Docs: UI functional-spec/surface-composition/blueprint touchpoints.

## Verification

- `ui/nuxtui`: `npm run contracts:gen`, contract check, `npm run verify`, mock smoke; targeted vitest for gate/settings/mocks + minimal browser smoke (settings save roundtrip and intent RPC 204/no console errors without waiting real idle; fake timers for idle expiry).
- Server unchanged in this phase; ensure no contract drift after regeneration.
