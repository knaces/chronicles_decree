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
| Routing | `router.ts` | window kinds, tab/turn/draft params, route builders, window sizes |
| Child windows | `components/app-shell-windows.ts` | one element per `?window=` kind |
| Active chat state | `state/store.ts` | singleton turns/images/drafts/jobs; stale-load guard |
| Chat navigation | `state/navigation.ts` | one open path; master-only history |
| Reply stream | `state/reply-runtime.ts`, `api/sse.ts` | queue, one live callback, replay from `after` |
| Cross-window sync | `state/sync.ts`, `state/changes.ts` | message schema, `DATA_CHANGED` bus, local-echo filter |
| API client | `api/client.ts` | same-origin JSON, 401 refresh retry, `{error, code}` |
| Defaults cache | `state/defaults.ts` | one cached `GET /defaults` for every editor |
| Preferences | `state/preference-store.ts` | cached profile domain plus optional localStorage mirror |

## Invariants

- One bundle; no second mobile or window bundle. Every child window renders the same shell bundle.
- `state/store.ts` is the only active-chat authority; state modules own their domain and views hold no global state.
- Writers update local state before publishing; `subscribeChange(..., { remoteOnly: true })` prevents self-clobber.
- `user.config` is authoritative; where a preference mirrors to localStorage, the mirror is offline-only.
- The server owns effective values and caps; the UI renders them and never recomputes defaults.
- Job SSE is the only streaming path; `after=N` replays; render deltas incrementally and keep history to one virtualized pull window at a time.
- Shared controls only: one picker, one dialog family, one popover, one menu, one toast, one splitter, one tab strip.
- `?window=ui-kit` is the living component reference; a new shared control needs a catalog row and a test.

## Interface

- `WINDOW_KINDS`, `parseRoute`, `routeForChat`, `routeForWindow`, `openWindowFor`.
- `api` namespaces in `api/client.ts`; `streamReply`, `attachJob`, `parseFrame` in `api/sse.ts`.
- `store`, `ChatNavigator`, `ReplyRuntime`, `publishChange`, `subscribeChange`, `loadDefaults`, `createPreferenceStore`.
- `GET /defaults`, `/chats/{id}/turns|images|jobs`, and `/chats/{id}/jobs/{jobID}/events?after=N`.
- `?window=ui-kit`; child-window and tab lists in [routes.md](../generated/routes.md).

## Failure modes

- Unknown `?window=` value -> ignored; a valid `chat` still applies.
- Expired session -> one single-flight `/auth/refresh` retry, then `auth-expired`; `step_up_required` raises the step-up event.
- Missing or unselected connection -> `connection-guide` overlay; it hands off to Settings -> Connections or Chat Settings.
- Dropped job stream -> reconnect from the last event id with backoff; terminal events stop retry.
- Saved connection id -> the chat connection picker re-pulls the list and re-applies the saved id after load.
- Storage unavailable -> mirrors and remembered-chat writes no-op; profile REST remains authoritative.
- A chat with older turns -> the main tail stays fixed; the history browser pulls older windows on demand.
