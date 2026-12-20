# Nuxt UI Phase 2 - Chats home, chat workspace core, reasoning lane

Status: [x] complete - all sub-scopes landed; exit gate passed (`npm run verify`: 60 files / 531 tests, boundary/allowlist/vendor/design/deps/contract checks, 998 mock smoke checks; `UI_BASE=/nuxtui/` build green; `npm run smoke:browser` 1 passed; composition/duplication audit run + defects fixed). Pre-flight and post-implementation deviations/notes at bottom.
Sub-scope status: 2.1 [x] | 2.2 [x] | 2.3 [x] | 2.4 [x] | 2.5 [x] | 2.6 [x] | 2.7 [x] | 2.8 [x] | 2.9 [x].

Executable spec for Phase 2 of [nuxtui-rebuild.md](nuxtui-rebuild.md): the heart of the UI. Builds on Phase 1 (sync ported, session/health/uiState stores, containers). Sources: server contract (`ChatStateResponse`/`ChatStage`/`ChatRow`/`JobResponse`) + `ui/default` behavior ported and re-owned by nuxtui components (`ChatHistory.vue`, chat store, composer logic).

## 1. Chats home + chats.new
- Chats view: list/table with search/sort/open/delete (delete confirm names chat id); loading/empty/error states; header owns the primary `New chat` button.
- `chats.new` dialog (DialogContainer): Universe -> Scenario (`No scenario`) -> Greeting (selected scenario) -> Name (server default when blank) -> Connection (preselected from normal-chat role only when it resolves, else unselected + warning + link to Connections Defaults) -> Promptbook extras -> Lorebook attachments; submit per contract; busy/inline error.

## 2. Workspace frame
- `ChatMainBar`: brand -> global menu + chat menu (Search, Branch, Chat settings, Context/Inspect, Export only if route exists, Delete) + panel toggles + Close chat + name/Universe/Scenario label. No second global bar.
- `ChatContextBar`: branch label (when metadata exists), context usage summary (click opens `chat.context`), one status pill; search strip replaces the secondary row while active.
- Symmetric `PanelRegion` wiring: one registry (Party, Lore, Activity, Media, Context) on both sides; default left = Party when members exist else Lore, right collapsed; assignment/width persisted (`ui.layout`/`ui.surfaces`); placeholder tiles for popped surfaces.

## 3. Chat projection store (port `chat.ts` + `chat-core` + `chat-rehydrate`)
- Port: turn projection (boundary/tail/orphan grouping, party sections), live overlay on tail, eligibility matrix (regenerate R2-R6 live-projection counts, continue/move, greeting carousel), composer state derivation, draft outcome rules, pending-send classification.
- Reads `observeChatRows` / `observeLiveForChat` / `observeJobs`; commit dedupe by row id is sync-layer-owned (`turns.ts` already ported).

## 4. ChatTimeline + scroll owner
- Port `ChatHistory.vue` mechanics into `ChatTimeline`; extract pure math to `composables/scroll.ts` for DOM-free tests:
```text
isPinnedAtBottom(el): scrollHeight - scrollTop - clientHeight <= 48
preserveAnchor(prepend): scrollTop += scrollHeight - prevHeight
newBelowCount: appended rows/images + live-text growth (one item until commit)
showJump = !pinned && newBelowCount > 0
```
- Behavior: pinned at start; auto-scroll only while pinned; upward scroll unpins immediately even mid-stream; send/Stop&Send re-pins (`sendSeq` watcher); load-older at scrollTop<=120 when `hasMoreRows`; jump-to-latest pill with count; scrollToTurn centers target / missing-target notice; chat switch resets; contentKey watches the tail only (prepends never pill).
- Handle API `defineExpose({ jumpToLatest, stepTurn, stepVariant, newCount })` consumed by ContextBar + hotkeys.
- Single scroll container: TurnCard/media/reasoning never own vertical scroll (UChatReasoning theme override; media fixed preview height).
- Gap: anchor preservation across resync snapshot replace (covered by ported resync test).

## 5. TurnCard variants + actions
- Variants: committed | current/live | greeting (carousel) | media | user boundary. Wraps `UChatMessage` presentation (props/slots mapped from `ChatRow` + local types; loose vendor generics accepted).
- Header: position/time, speaker/party/universe/phase badges, action menu (copy, inline edit Save/Cancel marks downstream stale, branch, delete row/turn with live count confirm, selection-range delete bar, variants prev/next n/m via candidates overlay, regenerate/continue/party per eligibility, copy id/details).
- Body: markdown prose via the single markdown owner (sec. 9); party stage sections; inline stage error `UAlert` (human message/recovery/copyable request id); media slots.
- Greeting variants = scenario greeting swipe (never regenerate); universe main offers chained regeneration of children; disabled/hidden affordances show reason and never send rejected requests.
- Port adapted component tests: a11y-view-history (pill/landmarks/shortcuts), chat helpers (turn image grouping, selection ranges, confirm snapshots, party sections), slash menu, markdown, TurnImages.

## 6. ChatComposer
- `UChatPrompt`/`UChatPromptSubmit` shell; our submit/Enter interception (IME-safe); no vendor queue/AI SDK.
- Send-state machine (derived in chat-core):
```text
idle:   draft empty -> Send disabled; text -> Send
running: empty -> Stop (Enter = newline); text -> Stop & Send
         (enqueue cancel then send in order, cancel in separate group, draft kept, stopping/queued indicator)
queued: Send disabled + Stop
offline: Send disabled with reason; Stop allowed; draft intact
```
- Bottom row: overflow menu (confirm-stop preference, commands help, post selection, manage quick replies link), commands trigger (slash + quick replies palette - same source as the caret slash menu), Connection Select (locked during active text job; missing/invalid default blocks send inline + link), programmable quick actions; subtle `~N` draft token count (debounced/abortable, `-` on failure, no fabricated denominator).
- Drafts: per-chat local (`drafts` table + `ui.editor` state), restore across reload/switch/popout; cleared on accepted send only if unchanged; attempt text restored on pre-seal failure/cancel (Insert/Replace if user typed meanwhile); offline never blocks drafting.
- Port tests: chat-core composer states, chat-rehydrate pending-send recovery, actions (Stop & Send ordering, immediate cancel group).

## 7. Live tail + streaming
- Current/live TurnCard from the `live` doc (per-stage text/reasoning, stage ids): pending stage placeholders/status text, streaming caret, party per-member rows (`start`/`delta`/`retract`/`reasoning`/`stage`/`snapshot`).
- Commit replaces provisional with canonical rows (dedupe by id - sync-owned); snapshot replaces job-local state; no optimistic canonical rows.
- Errors: stage error inline; 409 busy -> generation-in-progress + refetch; cancel neutral (marks no row); retraction reparse without flicker.
- Stop = queued `cancel` action (text jobs only; images untouched; Enter never stops).

## 8. Reasoning lane
- `UChatReasoning` always precollapsed (`:auto-open="false"`, `:default-open="false"`); user toggle works while live; plain text; no internal scroll (theme override); live-only - cleared at stage terminal/commit; never in committed rows/history/prompt/prefix.
- Consumes `reasoning` events/snapshot from the ported stream contract (mock parity already required by Phase 1 mocks).

## 9. Markdown owner
- `MarkdownProse` is the single markdown owner (TurnCard, later editor previews): backed by `@comark/vue` (Vue 3 streaming renderer; Vite plugin only if slot unwrapping is needed); `streaming` bound to the live-tail state so unfinished syntax closes cleanly; raw HTML only through the owner's sanitizer policy; never per-card markdown.
- Prose rules: 16px / 65-75ch measure, headings/code/table styling, streaming caret zero-shift.

## 10. Search strip, history pager, stale banner
- Search strip (`q` + `limit` only; hits jump to turn; empty query lists recent chats; no fabricated totals/filters); stale/out-of-sync banner + Refresh; history pager at timeline top.

## 11. chat.settings dialog shell
- Dialog with General (name) only in Phase 2; History/Images/Regex tabs land in Phase 3; connection override shown as read-only summary + "change in composer" hint.

## Contracts and gaps
- Rows are the only truth; boundary never in tail; greetings never regenerable; provisional rows never canonical; one active generation action per owner; drafts local-only.
- Wire: `POST /chats/{id}/actions` with `Idempotency-Key`; `GET /jobs/{id}/events` with `Last-Event-ID`; `GET /chats/{id}/state` snapshot replace.
- Watch: variant counts recomputed at confirm; selection-delete counts live; `~N` never fabricates totals.

## Verification
- `npm run verify` + ported/updated tests: chat-core, chat-rehydrate, a11y-view-history, a11y-stream-message, chat helpers, slash/markdown, actions, resync.
- Mock smoke additions: live send/cancel/reconnect, Stop & Send ordering, reasoning event/snapshot.
- Minimal browser smoke: open chat -> send -> stream -> stop -> commit; unpin/pill; reconnect resume.
- Composition/duplication audit vs surface-composition sec. 3 (Main Bar/Context Bar/History header/Timeline/Composer/Panels rows).

## Non-goals
Panel interiors (Phase 3), media lightbox/inspector (Phase 3), full chat.settings tabs (Phase 3), party/lore editors (Phase 3).

## Pre-flight deviations & decisions (Phase 2)

- **Blank chat name:** server (`prepareCreate`) and mock reject blank `name` (`chat name is required`); there is no server default. `chats.new` resolves blank/whitespace to client default `'Untitled chat'` before submit. Functional-spec reconciled.
- **Chat list columns:** `Chat` wire shape is `{id,name,created_at,updated_at,revision}` (no universe/scenario/model/connection summary); Chats home shows name, id, updated time + client search/sort. No N+1 per-chat settings fetch. Surface-composition reconciled.
- **Branch label:** `Chat`/`ChatStateResponse` carry no branch metadata; `ChatContextBar` keeps the conditional slot hidden until metadata exists.
- **Context usage source:** `ChatStateResponse` has no usage/budget; Context Bar loads `GET /chats/{id}/context` (`PromptContextResponse`: `token_estimate`, `budget`) on open/resync and when clicked opens `chat.context` panel. Mock context resolves only explicit chat connection (gap noted).
- **Drafts:** composer drafts are local Dexie `drafts` only (`observeDraft`/`setDraft`/`clearDraft`); `ui.editor` reserves surface editor state (chat settings tab later), no draft text in ui-state.
- **Reasoning sync gap:** Phase 1 `sync/streams.ts` + `db.ts` omit `reasoning`; Phase 2 extends stream union/snapshot/live stage doc (`reasoning`, `reasoningSeq`), dedupe/clear rules, and tests (mock parity already emits/asserts).
- **Scroll math:** default `ChatHistory.vue` is inline; extracted to pure `src/composables/scroll.ts` (pinned 48px, anchor preservation, tail-only content key, new-below counter with live-once-until-commit, jump condition).
- **Chat rehydrate:** default has no `chat-rehydrate.ts`; pending-send/rehydration pure helpers live in `chat-core.ts` and store orchestration in `stores/chat.ts`, with ported `chat-rehydrate.test.ts`.
- **Hotkeys:** chat timeline shortcuts (Alt+Up/Down/End/Left/Right) land as a local guarded handler in the workspace; Phase 7 lifts into the single shortcut registry/help.
- **Greetings:** greeting turn rows are never regenerate/party targets; swipe uses `greetings`/`greeting_index` settings patch + resync; explicit guard added in action eligibility (default relied on empty tail counts).
- **Store additions:** `stores/chat-core.ts`, `stores/chat.ts`, `stores/chatWorkspace.ts`, `stores/settings.ts` (minimal connections + profile effective for new-chat/composer), `stores/collections.ts` (minimal universes/promptbook/lorebooks/quickReplies for new-chat/composer). Phase 3/4 expand rather than duplicate.
- **Panel wiring Phase 2:** symmetric `PanelRegion` over one 5-surface registry; panel bodies stay Phase 3 placeholder loaders; per-chat panel assignment/width/open persisted under `ui.surfaces` (`surface.chat-panels`, scope `chat:<id>`); popped tile/window state uses `ui.windows`; defaults left=Party when chat party has members else Lore, right collapsed default `chat.context`.
- **Scope trims:** chat store omits Phase 3 starred/lorebook/party-edit/media-lightbox mutations; TurnImages renders anchored preview slots/helpers only (no lightbox/inspector); media inspector/lightbox deferred Phase 3. `/image` slash command submits image action with minimal prompt dialog.
- **Inline edit:** Save remains CAS `PUT /chats/{id}/rows/{rowID}`; downstream staleness is server-side only (no client optimistic stale markers unless server exposes it).
- **No global search in Phase 2:** in-chat search strip sends `q` (+ optional `limit`) only; empty query lists recent chats locally (server rejects empty `q`). Global profile search/command palette remains Phase 6.

## Post-implementation deviations & notes (Phase 2)

- **Composer vendor shells:** `UChatPrompt` is the form/footer presentation shell with our IME-safe `UTextarea` in `#body` because the vendor built-in textarea owns conflicting Enter/Escape/submit handlers; `UChatPromptSubmit` was inspected and not used (custom `UButton` group implements Send/Stop/Stop&Send/Stopping/Queued/disabled states with stable widths). No vendor queue/AI SDK. Slash/commands palette uses controlled `UPopover` with vendor `UButton` items (`aria-current` active), same `buildSlashItems` source for caret menu and commands trigger; Reka selects map empty-string options through sentinels (`__no_scenario__`, inherit connection sentinel) back to `''`/`null`.
- **Vendor chat components:** `TurnMessage`/`LiveStageRow` wrap `UChatMessage` with UIMessage-shaped `{id,role,parts}` and `#header/#content` slots (row actions live in content; `#actions` is vendor hover-revealed). `UChatReasoning` uses `:auto-open="false" :default-open="false"`, plain `text`, vendor locale trigger labels (`Thinking...`/`Thought`), user toggle preserved across live updates, `hidden="until-found"` content, and existing theme override removes internal max-height/scroll; live-only and never on committed rows. `UChatMessages` not used (scroll owner contract stays ours).
- **Markdown owner:** `MarkdownProse.vue` runtime-imports `Markdown` from `@comark/vue` (no Vite plugin needed; `<Suspense>` wraps async setup), `registerDefaultPlugins:false` keeps raw HTML literal/escaped, security plugin active, streaming custom `StreamEffect` absolute zero-shift caret, 16px/68ch semantic styling; `PENDING_IMPORTS` for `@comark/vue` removed.
- **Sync reasoning:** `LiveStageDoc` carries `reasoning`/`reasoningSeq`; `streams.ts` parses `reasoning` events + snapshot `reasoning` map, appends with per-stage sequence dedupe, replaces on snapshot, clears on commit/stage terminal/remove/error/job terminal; never enters committed rows. `cursors.stages` remains delta-sequence-only.
- **Timeline/actions:** `ChatTimeline` exposes spec keys plus `loadOlder` (used by History header Older while preserving the scroll anchor); `newCount` drives the timeline jump pill; Context Bar keeps a read-only status pill (jump control owned by History header/timeline pill, no duplicate); chat hotkeys are a local guarded window handler (Phase 7 lifts into registry). Row actions include copy/edit/move/branch/delete/copy id/copy details (turn-detail overlay replaced with clipboard details; Phase 3 can add overlay); TurnImages renders anchored preview slots/status only (no lightbox/inspector/regenerate; Phase 3); greeting carousel swipes only (never regenerate; edit/delete stays chat settings/lore flow in Phase 3); older-row actions are always visible rather than hover-only.
- **Store/catalog additions:** `stores/chat-core.ts` (+ reasoning VM, greeting guard), `stores/chat.ts` (+ context preview, party read fallback, image URL), `stores/chatWorkspace.ts` (transient search/selection + per-chat panels persisted under `ui.surfaces` key `surface.chat-panels` scope `chat:<id>`), `stores/settings.ts` (connections + profile effective), `stores/collections.ts` (universes/promptbook/lorebooks/quickReplies), `composables/scroll.ts` (pure pin/anchor/tail-key/below-tracker math), `composables/chatWorkspace.ts` (window popout/focus/dock glue), `components/chat/{helpers,commands,connection-helpers,new-chat-helpers,markdown-policy}.ts`, `components/overlays/ConfirmDialog.vue`.
- **Panels Phase 2:** symmetric `PanelRegion` over the 5-surface registry; bodies remain Phase 3 placeholder loaders via `SurfaceHost`; left default = Party when chat party has members else Lore, right collapsed (`chat.context`); one surface appears once per workspace (assigning a surface to the other side swaps); Popped out/Focus/Dock tile via `PanelRegion`; popout window state in `ui.windows`; width writes debounced 250ms; party-load race flips default left to Party only while default-derived/unpersisted and never overrides an explicit user choice.
- **New chat:** blank name resolves client-side to `Untitled chat`; profile promptbook/lorebook defaults are not prefilled (server materializes defaults, extras are added); success navigates before closing overlay so navigation failure stays visible in-dialog; delete confirm names chat id; Chats home columns are name/id/updated (contract limitation).
- **Error ownership:** composer errors/request ids are composer-local (no shared `chat.error` display/dismiss); `chat.actionError` feeds TurnErrorNotice (incl. branch failures); `chat.error` covers open/resync/older paging; no toasts replace drafts. Stop & Send phase keeps `stop_and_send_pending` while a pending successor send waits behind an active/inflight own send row; store/UI reject duplicate cancel/send pairs.
- **Lifecycle:** `ChatView` captures its owned chat id at setup (no live route watcher), closes only its own chat, and unbinds workspace transient state on close so search/selection do not survive close/reopen; keyed route swaps never close the new chat.
- **Browser smoke:** added `playwright.config.ts`, `tests/smoke.spec.ts`, `npm run smoke:browser` (outside verify); one automated run passed (login -> `/chat/c1` -> send/stream/stop/commit -> unpin/jump pill -> reload resume).
- **Known remaining gaps (later phases):** media lightbox/inspector/regenerate actions + `chat.media` panel; panel interiors + Activity/Context/Lore/Party (Phase 3); full chat.settings tabs; branch metadata label stays hidden (no contract field); `tailContentKey` includes `images.length` so future older-image paging must switch to a tail-only image key; `AppTopBar` renders an empty `#chat` wrapper on non-chat routes (cosmetic); `UChatReasoning` theme override is design-layer config (Phase 1 verified) without a CSS assertion test.
