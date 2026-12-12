# WebUI

## Status

current

## Scope

WebUI shell, routing, child windows, state modules, and the API client; design tokens and style layers are [ui-styling.md](ui-styling.md); `components/ui` files are listed in [ui-components.md](../generated/ui-components.md).

## Owners

`webui/app/src` (`router.ts`, `state/`, `components/`, `api/`), `webui/app/index.html` (document shell and install metadata).

## Overview

Each UI folder is one Vite + TypeScript + Lit bundle today (Lit remains the shipped default); a bundle serves its own master shell and every child window, screens own state and layout, shared controls own behavior, and the server owns effective values.

## Precedence

Routing: `?window=` > `?chat=` > landing; `?landing=1` is a marker that resolves to landing; a pinned child window keeps `chat`, an unpinned one falls back to the remembered chat.
Boot: auth gate -> route once -> load chat/turns/settings -> render; only the master window writes URL history.
Data: profile REST is authoritative; localStorage is an optional offline mirror for preferences; cross-window messages move over `BroadcastChannel` and re-read by id.
React boot: mirror -> `theme/active` (or shipped defaults, zero writes) -> tokens -> one MantineProvider -> remote read merges by revision.

## Ownership

| Concern | Owner | Contract |
|---|---|---|
| Routing | `router.ts` | window kinds, route-shaped types, tab/turn params, route builders, window sizes |
| Child windows | `components/app-shell-windows.ts` | one element per `?window=` kind |
| Screen folders | `components/<domain>/` | route-named screens; Settings screens are `settings.ts`/`settings-*.ts`; state imports no component type; Generation panes are Connections, Defaults, Global Queue, Images; Defaults owns the five profile connection defaults (normal chat is the new-chat preselection; party text, universe reaction, image, image text) while Images owns the image result-URL proxy policy; Connections is the read-only cache/list workspace whose rows carry default badges and a star-opened five-role quick set (sparse per-role writes), with same-`CacheKey` highlight and same-base/different-variant `separate cache` labels; Settings -> Scroll owns profile lore/grouping only; Connections -> Limits owns the required Context size, Simple/Advanced split, and collapsed advanced controls; the lower Cache lifecycle section owns connection TTLs; Compression owns the profile ([prompting-scroll.md](prompting-scroll.md)) |
| Active chat state | `state/store.ts` | session metadata (`chatInfo`), images, jobs; panels hydrate from `chatInfo`, refresh only through `refreshChatSettings()`; stale-load guard |
| Chat sync view | `state/chat-sync.ts` | `epoch`/`seq`, normalized history + current turn, slot selectors |
| Chat navigation | `state/navigation.ts` | one open path; master-only history |
| Reply stream | `state/reply-runtime.ts`, `api/sse.ts` | queue, one live callback, job-stream fallback |
| Composer controls | `components/chat/prompt-bar.ts`, `state/composer.ts` | Send / Stop & Send / Stop, cancel-confirm preference |
| Current-turn actions | `components/chat/current-turn-slot.ts` | in-panel swipe, candidate select, inline edit |
| Workspace layout | `state/layout.ts` | profile `user.config.layout`; rail/prompt sizes and image-row collapse; `setLayout` mirrors, debounced `saveLayout` persists |
| Rails | `state/rails.ts` | party/activity/media visibility; shell renders toggles, workspace consumes |
| Cross-window sync | `state/sync.ts`, `state/changes.ts` | message schema, `DATA_CHANGED` bus, local-echo filter |
| API client | `api/client.ts` | same-origin JSON, 401 refresh retry, `{error, code}`; `connections.cacheGroups` reads the derived cache table; model/provider catalogs cache editor pulls |
| Defaults and seed updates | `state/defaults.ts`, `state/seeds.ts` | one cached `GET /defaults`; seed provenance/diff and the shell update banner/review |
| Preferences | `state/preference-store.ts` | cached profile domain plus optional localStorage mirror |
| React design + shell | `webui/app-react/src/design`, `src/shell`, `src/windows`, `src/panels/state-blocks.tsx`, `src/state/rows.ts`, `src/chat/{stream,data,state,host}` | one `theme/active` read -> Mantine theme + `--ui-*`, written only by `design/theme-commit.ts`; layer order `mantine, mantine-contextmenu, mantine-window, mantine-border-animate, ui-base, ui-components, ui-overrides`; custom CSS only `ui-overrides`, off under `prefs/safeMode`; overlay constants only in `design/z-index.ts`; one `SplitWorkspace` (controlled px sizes, 56 rail / 560 centre guard) driven by `layout/shell`, tabs by `tabs/rails` with one host per tab; `src/windows` owns the window manager, geometry rows, and live-tail border (`Window.Group` z 100-149 inline, `persistState={false}`); the spotlight registry (`src/shell/spotlight.tsx`) is mounted shell state; `src/state/rows.ts` selects `HostContext.rows` and never writes; hooks `data-ui-surface` on shell/rail/window/panel/dialog/job-dock roots, `data-ui-state` on every state block, `data-ui-ready="surface"` after first paint; `src/chat/stream` has one scrolling owner (the stream root; no card, reasoning, or media block scrolls), a sealed-turn virtualizer above 60 loaded sealed turns, and `{steps, done}` stage progress for `LiveTailBorder`; streamed text is per-stage (`stage-text.ts`), prose renders through sanitized GFM (`markdown-stream.tsx`), grouped party spans split in `party-stream-parser.ts`, and a `renderTurn` host replaces only the inner turn body (wrapper, hooks, and hot-region membership unchanged), `live-tail.tsx` is the only product importer of `windows/live-tail-border`, and every card root carries the 8.1 `data-ui-*` hook; `src/chat/data` owns the Query cache (`['chat',id,'sync']`, the infinite `['chat',id,'turns']`, paging, images), `src/chat/state/chat-overlay.ts` is the single memory-only annotation owner written only by SSE and the load triggers, `src/chat/host` binds those to the frozen stream and is the one owner of the `Turn not loaded` notice, and SSE arrives through `src/api/http.ts` (`streamSSE`/`parseSSE`) |
| React E2E harness | `webui/playwright.config.ts`, `webui/e2e/` | one base runner; `webServer` = `serve:assemble` -> Go server on `webui/.serve/` with a per-worker data dir + companion off; fixtures are immutable templates; per-worker marker = `layout/shell.wide.left`; selectors only `data-ui-*`; transient states come from the mock provider |

## Invariants

- One bundle per UI folder and one entry document (`index.html`) per folder; no per-window bundle; the server never parses a UI route; route/window types live in `router.ts` and `state/windowing.ts`, and `state/` never imports `components/`.
- Panels read `store.chatInfo`; only `state/store.ts` calls `GET /chats/{id}`, and `refreshChatSettings()` returns the snapshot.
- Writers update local state before publishing; `subscribeChange(..., { remoteOnly: true })` prevents self-clobber, `user.config` stays authoritative with server-owned caps, and localStorage mirrors are offline-only (unavailable storage -> mirror and remembered-chat writes no-op).
- The chat sync stream renders the current turn and applies `history_patch`/`history_delete`; a gap, stale epoch, or dropped subscriber pulls `GET /chats/{id}/sync` instead of patching text, duplicate seq values are ignored, and no draft poll exists (a capability-less server keeps the REST refresh fallback). The React stream reads the same facts through `['chat',id,'sync']` + `['chat',id,'turns']`, annotates in `chat-overlay.ts` (never a second row store), and turns a seq hole into `markGap()` plus a sync+turns invalidate.
- Job SSE is status/debug only while chat sync is available; the fallback keeps the job stream for display when `chat_sync` is absent.
- History stays one virtualized pull window; the current-turn panel sits outside it, uses keyed slots, and subscribes per slot.
- The prompt bar shows Send when idle, Stop & Send when active with text, and Stop when active with an empty composer; `user.config.composer.confirm_cancel` chooses confirm vs silent cancel.
- Shared controls only: one picker, one dialog family, one popover, one menu, one toast, one splitter, one tab strip.
- `components/ui` modules are `ui-<component>.ts` (`styles.ts`/`ui-kit.ts` excepted), docsgen-enforced, each with a test and a `?window=ui-kit` example; `ui-picker.ts` is the picker element shell with filtering/geometry/keys in `ui-picker-{state,menu,keys}.ts`.
- Missing `theme/active` row/envelope -> shipped defaults with zero writes; three schemes only (no `auto`), per-scheme palettes; `design/theme-commit.ts` `saveThemeEnvelope` is the only writer, pre-trims `customCss` to the 20 KiB cap and retries once with halved CSS only on `stale` + `pending:false`; `copyThemeItem` (12-item cap) and `deleteThemeItem` (never the active or last item) guard items in `design/ui-config.ts`.
- `overlay-stack.top()` ranks `window` 0 < `dialog`/`lightbox` 1 < `spotlight` 2 with latest-push tie-break; its single listener is capture-phase and prevents/stops only when it closes a layer; windows, dialogs, and the spotlight each push one entry, and `[role="menu"]` blocks first.
- `POPOUT_CLOSED` restores the pre-popout host with one `{host}` patch and re-hosts the tab via `tabs.open`; a master close marks the key and removes the record on that message; the child emitter (`publishPopoutClosed`, `host/sync.ts`) is not wired by P1 `host/host-boot.ts` yet.
- A rail drag latches its shell class (`latchShellClass`): guards and writes use the start class, `finalizeDrag` emits at most one live-class patch on resize end, and the `onResize` seam carries the class so no write names the old one.
- `AppProviders` mounts `SpotlightShell` with `shortcut={null}`; `KeyScope` owns `Ctrl/Cmd+K` -> `spotlight.open()`.
- `LiveTailBorder` is imported only by the current-tail module (and the dev-only kitchen sink); history and sealed tail groups never mount it.

## Interface

- `WINDOW_KINDS`, `parseRoute`, `routeForChat`, `routeForWindow`, `openWindowFor`; `?window=ui-kit` and the child-window/tab lists in [routes.md](../generated/routes.md).
- `api` namespaces in `api/client.ts`; `selectSyncCandidate`, `streamReply`, `streamChatSyncEvents`, `attachJob`, `parseFrame`, `loadCacheGroups`, `profileConnectionDefaults`, `profileDefaultPatch`, `profileDefaultsPatch`, `connectionDefaultRoles`, `assignedDefaultRoles`, `connectionNeedForRole`; `ModelCatalog`, `ProviderCatalog`, `isAggregateProviderProtocol`, `aggregateProviderKey` (editable aggregate-router selector).
- `store`, `chatSync`, `chatSyncClient`, `ChatNavigator`, `ReplyRuntime`, `cancelActiveGeneration`, `composerPrefs`, `publishChange`, `subscribeChange`, `loadDefaults`, `createPreferenceStore`.
- `current-turn-panel`, `current-turn-slot`; `GET /defaults`, `/chats/{id}/turns|images|jobs|sync`, `/chats/{id}/jobs/{jobID}/events?after=N`.

## Failure modes

- Unknown `?window=` value -> ignored; a valid `chat` still applies.
- Expired session -> one single-flight `/auth/refresh` retry, then `auth-expired`; `step_up_required` raises the step-up event.
- Missing/unselected connection -> `connection-guide` overlay handing off to Settings -> Connections or Chat Settings; a saved connection id re-applies after the picker re-pulls.
- Dropped job stream -> reconnect from the last event id with backoff; terminal events stop retry.
- Stop / Stop & Send cancels only text-generation jobs; queued image work is untouched.
- A chat with older turns -> the main tail stays fixed; the history browser pulls older windows on demand.
