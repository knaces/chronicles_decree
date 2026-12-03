# WebUI

## Status

current

## Scope

WebUI shell, routing, child windows, state modules, and the API client.
Design tokens and style layers are [ui-styling.md](ui-styling.md); `components/ui` files are listed in [ui-components.md](../generated/ui-components.md).

## Owners

`webui/app/src` (`router.ts`, `state/`, `components/`, `api/`), `webui/app/index.html` (document shell and install metadata).

## Overview

One Vite + TypeScript + Lit bundle serves the master shell and every child window; screens own state and layout, shared controls own behavior, and the server owns effective values.

## Precedence

Routing: `?window=` > `?chat=` > landing; `?landing=1` is a marker that resolves to landing; a pinned child window keeps `chat`, an unpinned one falls back to the remembered chat.
Boot: auth gate -> route once -> load chat/turns/settings -> render; only the master window writes URL history.
Data: profile REST is authoritative; localStorage is an optional offline mirror for preferences; cross-window messages move over `BroadcastChannel` and re-read by id.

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

## Invariants

- One bundle; no second mobile or window bundle. Every child window renders the same shell bundle.
- Route/window types live in `router.ts` and `state/windowing.ts`; `state/` never imports `components/`.
- Panels read `store.chatInfo`; only `state/store.ts` calls `GET /chats/{id}`, and `refreshChatSettings()` returns the snapshot.
- Writers update local state before publishing; `subscribeChange(..., { remoteOnly: true })` prevents self-clobber.
- `user.config` is authoritative and the server owns effective values/caps; localStorage mirrors are offline-only.
- The chat sync stream renders the current turn and applies `history_patch`/`history_delete`; a sequence/epoch gap pulls `GET /chats/{id}/sync` instead of patching text.
- Job SSE is status/debug only while chat sync is available; the fallback keeps the job stream for display when `chat_sync` is absent.
- History stays one virtualized pull window; the current-turn panel sits outside it, uses keyed slots, and subscribes per slot.
- The prompt bar shows Send when idle, Stop & Send when active with text, and Stop when active with an empty composer; `user.config.composer.confirm_cancel` chooses confirm vs silent cancel.
- No draft poll: completed rows and history patch/delete arrive over the sync stream; a capability-less server keeps the REST refresh fallback.
- Shared controls only: one picker, one dialog family, one popover, one menu, one toast, one splitter, one tab strip.
- `ui-picker.ts` is the public element shell; filtering, menu geometry, and keyboard handling live in `ui-picker-state.ts`, `ui-picker-menu.ts`, and `ui-picker-keys.ts`.
- `components/ui` modules are `ui-<component>.ts` (`styles.ts`/`ui-kit.ts` excepted); docsgen enforces the prefix, and every catalog module has a test and a `?window=ui-kit` example.

## Interface

- `WINDOW_KINDS`, `parseRoute`, `routeForChat`, `routeForWindow`, `openWindowFor`.
- `api` namespaces in `api/client.ts`; `selectSyncCandidate`, `streamReply`, `streamChatSyncEvents`, `attachJob`, `parseFrame`, `loadCacheGroups`, `profileConnectionDefaults`, `profileDefaultPatch`, `profileDefaultsPatch`, `connectionDefaultRoles`, `assignedDefaultRoles`, `connectionNeedForRole`; `ModelCatalog`, `ProviderCatalog`, `isAggregateProviderProtocol`, `aggregateProviderKey` (editable aggregate-router selector).
- `store`, `chatSync`, `chatSyncClient`, `ChatNavigator`, `ReplyRuntime`, `cancelActiveGeneration`, `composerPrefs`, `publishChange`, `subscribeChange`, `loadDefaults`, `createPreferenceStore`.
- `current-turn-panel`, `current-turn-slot`; `GET /defaults`, `/chats/{id}/turns|images|jobs|sync`, `/chats/{id}/jobs/{jobID}/events?after=N`.
- `?window=ui-kit`; child-window and tab lists in [routes.md](../generated/routes.md).

## Failure modes

- Unknown `?window=` value -> ignored; a valid `chat` still applies.
- Expired session -> one single-flight `/auth/refresh` retry, then `auth-expired`; `step_up_required` raises the step-up event.
- Missing or unselected connection -> `connection-guide` overlay; it hands off to Settings -> Connections or Chat Settings.
- Dropped job stream -> reconnect from the last event id with backoff; terminal events stop retry.
- Stop / Stop & Send cancels only text-generation jobs; queued image work is untouched.
- Sync gap, stale epoch, or a dropped subscriber -> one full snapshot; duplicate chat seq values are ignored.
- Saved connection id -> the chat connection picker re-pulls the list and re-applies the saved id after load.
- Storage unavailable -> mirrors and remembered-chat writes no-op; profile REST remains authoritative.
- A chat with older turns -> the main tail stays fixed; the history browser pulls older windows on demand.
