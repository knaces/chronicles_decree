# Chat RP UI fixes (turn/message UI, panels, panel headers, settings, lists)

**Status:** active plan (started from the open-issue review against the SillyTavern-like RP chat reference, extended with live dev-mock review findings).
**Product framing:** the product is a Chat RP program at heart; resolve UI decisions against RP-chat conventions (variants/swipes, edits, branch, continue, party, lore, media central). Progressive disclosure: defaults simple, every configuration reachable.

## Findings register

- **F1 User-row layout inconsistent (resolved P1):** user rows rendered `UChatMessage side="right"` with a soft bubble while other roles were plain left-aligned. Contract: one row structure/alignment across roles; role identity via speaker + badges.
- **F2 Two inconsistent action bars (resolved P1):** turn bar top-right text actions vs message bar bottom-left text actions. Contract: icon-first actions; Edit/Info direct icons; less-used actions in overflow; turn bar collapsible.
- **F3 Header presentation (resolved P1):** consistent avatar/initials (optional image), speaker, role badges, datetime across rows; live stages carry status text (no timestamp data exists).
- **F4 Missing Info button/panel (resolved P4a / blocked P4b):** `chat.turn-info` surface + row Info trigger show available metadata/context contribution; manual force-regenerate compression blocked on missing server contract (see Blocked).
- **F5 Chat settings General polish (resolved P3 + P2):** two-column fields aligned via reserved field header block; Close tooltip suppressed on open auto-focus.
- **F6 Product framing:** Chat RP program first; keep RP-chat interaction conventions central.
- **F7 Panel header title clipped/redundant (resolved P2):** title removed from panel variant (tab label + sr-only heading), measured tab overflow (no fixed chrome constant), compact chrome/menus.
- **F8 Party panel cramped + sticky footer overlap (resolved P2):** readable member/user headers with compact icon actions; footer teleports to the panel footer target outside the body scroll (window-hosted party popouts keep inline sticky footer).
- **F9 Empty-list skeleton ghosts (owning fix P5; likely F12 symptom):** single load-state owner `src/composables/list-load-state.ts` (`useListLoadState`) for library/connection lists; empty loaded lists stay empty-state-only across refreshes; skeletons only on genuine first load.
- **F10 Turn info / compression data seams:** per-row `Summary`, `CompressedText`, `CompressedAt`, `CompressedModel` are server-only (`json:"-"`, `server/internal/chat/rows.go`); no compression route/job kind for manual force-regenerate; `/chats/{id}/context` exposes `budget` + `blocks[].compressed/turn_id` only.
- **F11 Dialog Escape / overlay stacking (verified):** Escape dismisses the Chat settings modal; stacked overlays follow the global overlay contract.
- **F12 Wedged client mirror stuck loading (resolved P7):** a stale origin wedged with permanent loading skeletons, `Chat unavailable ... could not be loaded. Retry`, blocked IndexedDB `meta` reads/`deleteDatabase`; old design used a fixed DB name with in-place schema upgrade (blocked by stale connections), fixed worker name, latched boot and skeleton-only loading states. Now: DB name per schema (`nuxtui-ui-v<SYNC_SCHEMA_VERSION>`, old mirrors abandoned), worker identity `nuxtui-sync:v<protocol>:s<schema>:<buildId>` with deterministic `assets/worker.js` + server `Cache-Control: no-cache`, `hello` protocol/schema/build mismatch reject+recreate, BroadcastChannel takeover + Dexie `worker_heartbeat` dead-man switch (5s refresh, 30s TTL, single-owner claim rule), boot deadlines (`boot_timeout` 8s overall / 6s fetches; `worker_unavailable` for `db.open` blocked/4s), unlatched boot retry, client timeout teardown+reconnect capped (`maxTimeoutReconnects` 2) then persistent error, hydrated marker only after successful `readUiState`, and UI error+Retry states for App boot/Chats/Chat/Chat Settings ahead of skeletons (Chat Settings Retry forces refresh); keyed loader invalidate clears loading. Verified on the previously wedged `localhost:5173` origin (clean boot to login, chats load, c3 renders, `nuxtui-ui-v2` only). Secondary follow-up: narrow wide bulk `rw` transactions / full-table scans.
- **F13 chat.settings container (slideover decided, implementation pending):** decided on UX grounds: full-height drawer keeps chat/composer visible during mid-session tweaks, doubles visible form rows vs the 512px modal, matches RP-chat side-drawer convention, and unifies with the surface's existing narrow-mode USlideover presentation; compact overlays (turn-info) stay dialogs. Requires per-surface host variant in the overlay host + registry flag.
- **F14 Connections Defaults tab layout cap (resolved P6):** `ConnectionsView.vue` tab-content region is column-flex (`data-connections-tab-content`, `:data-connections-tab`) so `ConfigFormShell` fills the content area across Defaults/Global Queue/Images.

## Phases

### P1 Turn rows, headers, action bars (F1, F2, F3, F6) -- [x]

- Uniform `naked`/`left` row layout across all roles; optional `avatarSrc` + initials (`helpers.ts` `avatarFor`), header Info + overflow menu; Edit direct icon; Copy/Branch/Move/Delete/ids in `More message actions`; `LiveStageRow` same header (`Stage details`, `More stage actions`); `TurnActions` icon-only primary + `More turn actions` overflow + Hide/Show collapse toggle. Public contracts in `ui/nuxtui/docs/functional-spec.md`, `surface-composition.md`.
- Constraints: no avatar field on `ChatRow`/`LiveStageVM` (optional prop, initials fallback); live stages have no timestamp.

### P2 Container chrome, party panel, close tooltip (F7, F8, F5-tooltip) -- [x]

- Panel header: sr-only heading when tabs shown, gap-aware measured tab overflow, compact chrome with menu distribution; party footer teleports into the host footer target (`PanelRegion`), host footer target shared with overlay dialogs; `SurfaceHost`/`ChatWorkspace` pass panel active flag for mounted hidden tabs (`composables/panel-surface-active.ts`).
- Close tooltip: tooltip arm gate + `ignore-non-keyboard-focus` in `ContainerHeader.vue`; accessible name retained.
- Contracts in `information-architecture.md`, `surface-composition.md`, `design-system.md`.

### P3 Chat settings General field alignment (F5) -- [x]

- `ChatSettingsField.vue`: one reserved header block (fixed `min-h-6` state strip + reserved `min-h-16` label/hint wrapper; Clear override uses 24px layout box / 44px hit area) so inputs align across columns regardless of override state or wrapped hints; applies to General/History/Images grids via shared shell.
- Constraint: reservation assumes <=4 hint lines / <=3 label lines at ~236px column width; raise constant if copy grows.

### P4 Turn Info surface (F4a) -- [x]

- Surface `chat.turn-info` (contexts `chat`, hosts `overlay` default + `window`, instance key `chat:<id>:turn:<n>`, optional non-canonical `extra.row` anchor; flat overlay); opener `openChatTurnInfo(chatId, turn?, rowId?)`.
- `TurnInfoPanel.vue` + `turn-info-helpers.ts`: overview (ordinal/key/grouping/boundary/tail/position span/counts), row cards (speaker, badges, id/author/role/origin/member/parent/position/revision/timestamps/meta job+phase/variant count, anchored-row highlight), variant groups, context contribution from `contextPreview` (turn-filtered blocks/main, token estimate/prefix hash/warnings, reused `BudgetReport`/`BlocksList`/`MetaList`), compression derived only from `compressed` flags with server-owned/no-force-regenerate note (no dead controls), `loadContextPreview(chatId)` when unloaded, single Refresh, loading/error/empty states.
- Triggers: row Info button (`aria-label="Message info"`, `data-focus-field="info"`) opens the surface anchored to the row (details popover removed); TurnActions overflow adds `Turn info` keeping existing actions/collapse.
- Constraint: `contextPreview` is active-chat scoped; older unloaded turns show an honest missing-turn state; manual force-regenerate compression remains blocked (see Blocked/upstream). Docs updated (`information-architecture.md`, `functional-spec.md`, `surface-composition.md`).

### P5 Empty-list skeleton ghosts (F9) -- [x]

- `src/composables/list-load-state.ts` (`useListLoadState`) owns skeleton/refresh gating; wired into `LibraryCollectionList.vue` and `ConnectionsPane/SecretsPane/ApisPane.vue`; `ConnectionsTab.vue` starts settings/provider loads during setup.
- Constraint: never-settling sync worker (F12) still shows skeletons; root cause is sync layer.

### P6 Connections Defaults tab layout (F14) -- [x]

- `ConnectionsView.vue` column-flex tab-content region; config forms fill the content area with scroll container and footer spanning the pane. Test `ConnectionsView.test.ts`; contract in `surface-composition.md` §4.

### P7 Sync wedge hardening (F12) -- [x]

- **P7a identity & takeover:** DB name versioned by schema (`nuxtui-ui-v<SYNC_SCHEMA_VERSION>`, old mirror abandoned, no in-place upgrade, no legacy DB migration/shim); worker identity versioned by protocol + schema + build id (`__APP_BUILD_ID__` injected by Vite `define`; `src/sync/build-id.ts`, fallback `dev`); deterministic worker entry asset `assets/worker.js`; `hello` carries `buildId` and rejects protocol/schema/build mismatch (teardown, pending `worker_error`, bounded recreate); BroadcastChannel `nuxtui-sync` takeover + Dexie `meta` row `worker_heartbeat` (`{instanceId, protocol, schemaVersion, buildId, lastActiveAt, claimedAt}`; 5s refresh, 30s TTL) share one idempotent cleanup (stop feed/streams/jobs, abort outbox drain/lease heartbeats, clear timers/channel, close Dexie, `self.close()`, no writes after close; `resetLocalMirror` preserves heartbeat). Rule: boot claims when own/absent/stale/same-instance and allows `reclaimAllInflight`; fresh different instance claims + announces takeover without stealing live inflight rows; tick refreshes own, reclaims absent/stale, yields on different live owner; BroadcastChannel newer `claimedAt` (instance tie-break) supersedes older. Current-build workers only (pre-1.0: no backward compat). Server static host serves `assets/worker.js` no-cache; hashed chunks immutable. Docs `blueprint.md`, `AGENTS.md`, `server/docs/static-host.md`.
- **P7b boot/RPC liveness & UI error states:** `runWithDeadline` bounds boot (`boot_timeout` 8s overall, 6s boot/auth-refresh fetches via abort signals), `db.open`/schema check (`worker_unavailable` blocked/4s), `createRetryableBoot` clears latch on failure/hard timeout (10s backstop) so retries recover; `reconnect`/`onconnect` restart unsettled/failed boot; explicit `boot.status` on settled-errored worker retries boot; hydrated marker deleted before read and written only after successful bounded `readUiState`; `WorkerClient` timeout rejects pending (`timeout`), tears down port and re-attaches/recreates under versioned name (`maxTimeoutReconnects` 2, resets on success) then surfaces persistent `worker_unavailable`; facade `status$` merges persisted + newest client status (synthetic error wins by timestamp); App boot Retry re-bootstraps in place; Chats/Chat/Chat Settings show liveness error + Retry ahead of skeletons (Chat Settings Retry forces `chats.refresh()` despite stuck `chats.loading`); keyed loader `invalidate` calls settled cleanup. Error codes: `boot_timeout`, `worker_unavailable`, `timeout`, `worker_error`, `worker_closed`. Docs `blueprint.md` (88 lines), `functional-spec.md` (90 lines).

## Blocked / upstream (not in this plan)

- **Manual force-regenerate compression (F4b):** needs a server compression/action contract (route or action for per-turn compression regeneration, and exposing row summary/compressed fields) plus the compression surface; server-side prerequisite recorded in backlog/`browser-compression.md`. UI phases do not fake this seam.
- **F13 decided (slideover), implementation pending:** switch `chat.settings` overlay from `mode="modal"` to the USlideover variant (full-height drawer, chat visible); per-surface host variant flag in `OverlaySurfaceDialog`/registry; reconcile IA/functional-spec wording on landing. Not blocked; awaiting implementation slice.

## Established decisions & invariants

- One owner per concern (list load state, container chrome, panel footer target, chat row layout); no seam emulation or per-pane workarounds.
- Vendor-first Nuxt UI components and semantic tokens (no raw palette in components; `src/design/` only).
- Row actions keep accessible names/focus return/touch targets; tests use roles/public behavior, never CSS classes.
- Verification: `npm run verify` at wave exit; scoped vitest + typecheck for focused changes.
