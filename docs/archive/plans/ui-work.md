# UI structural leads

Closed 2026-12-01: implemented in R-216; durable owners are documented in [ui.md](../../subsystems/ui.md).
R-216 verified 2026-12-01. Decision and execution steps: [ui-refactor.md](ui-refactor.md#panel-state-ownership).

- `state/store.ts` owns live chat/session data; `state/chat-sync.ts` owns the active chat's history and current-turn view.
- `state/rails.ts` owns party/activity/media visibility; `state/layout.ts` owns workspace rail and prompt sizes.
- Component-local state is limited to drafts, tab selection, open menus, scroll position, queries, filters, selection, and per-screen list caches.
- Remove the duplicate authorities: `chat-workspace` width/height fields and panel-local `ChatInfo` copies in `chat-settings`, `chat-history-panel`, `chat-images-panel`, and `chat-connection`.
- Keep cross-window invalidation on `state/changes.ts` and the existing `BroadcastChannel` id re-read path.
