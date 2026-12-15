# Remaining surfaces, window kinds, responsive layout, accessibility (P5 / D-167)

**Status:** APPROVED (2026-12-11; [ui-integration-lock.md](ui-integration-lock.md) I-33/I-38). No source, TSX, CSS, dependency install, or config change is authorized by this page by itself. E2E is React-only; there is no Lit parity suite.

**Session:** P5 of [ui-refactor-roadmap.md](ui-refactor-roadmap.md). **Design contract:** [ui-design-spec.md](ui-design-spec.md) 1, 3.6, 4.5, 4.9, 5.6, 5.7.

**Upstream contracts:** [ui-host.md](ui-host.md) 7, 9 (routing grammar, popouts); [ui-state-store.md](ui-state-store.md) 6, 13 (UI-state catalog and per-row stores); [ui-foundation.md](ui-foundation.md) 7, 8, 11, 13, 17 (shell, tabs, windows, state kit, z-index); [ui-chat-stream.md](ui-chat-stream.md) 6, 8 (scroll owner, turn keys, jump); [ui-composer-jobs.md](ui-composer-jobs.md) 5.13-5.14, C-12 (job store, actions, dock); [ui-editor-shell.md](ui-editor-shell.md) 4-6 (editor shell, draft, guards, collection); [ui-collections-guided.md](ui-collections-guided.md) 5-6, 9 (lorebook workspace, guided window).

**Owns:** the surface registry and the window-kind table, per-kind hosts and sizes, legacy `?window=` normalization, the five rail panels (party, lore, queue, notifications mount, media), the media gallery + lightbox + image inspector, the history browser, turn details, the context inspector, starred prompts, the chat-settings host and its tab set, compact/responsive behavior for these surfaces, and the cross-app accessibility pass (announcer, focus return, landmarks, keyboard completion, reduced motion).

**Does not own:** static delivery, URL grammar, popout lifecycle, per-UI state store (P1); theme, shell, rails, tab registry, window manager, state kit, menus, z-index (P2); turn projection, stream scroll, composer, job store and job card (P3A/P3B); editor shell, save model, dirty guard, settings IA, collection workspace (P4A); lorebook/guided content (P4B); parity, E2E, cutover (P6); admin controls (D-168).

**Gate:** every surface and window kind below has a host, size, instance rule, state coverage, and accessibility contract; the viewport matrix in section 10 passes; no surface re-implements a P2 primitive.

---

## 1. Goal

Close the surface map. Chat (P3A/P3B), editors (P4A), collections and guided (P4B), and the shell (P2) leave a named remainder: five rail panels, the media family, four chat readers, the chat-settings host, and the legacy `?window=` vocabulary. Every one of them must land on one registry so that routing, tabs, windows, popouts, badges, menus, and Spotlight cannot drift apart.

**Exit criteria.**

- One table defines every surface: canonical id, legacy aliases, allowed hosts, default host, default size, instance key, popout permission, content owner. No size, title, icon, or legacy mapping is duplicated in `router.ts`, a settings list, or a component.
- Every legacy `?window=` value (13 today) and every master overlay has exactly one destination; unknown values degrade to the chat view without an error screen.
- A legacy size fallback is unreachable: `registry.test.ts` proves every registered surface has an explicit size and that no module outside the table declares one.
- Every chat-scoped surface is single-instance per instance key; opening it twice focuses the existing host, never duplicates state.
- Every surface renders empty, loading, error + retry, stale/offline, and locked states from the P2 state kit, with height parity between states.
- Window chrome offers only the transfers the surface declares (`Dock` only with a rail host, `Expand` only with a page route, `Pop out` only when allowed).
- One announcer, one focus-return contract, one shortcut registry, and one reduced-motion rule cover the whole app; the spec 4.8 map is complete and generated from the registry.
- `webui/app/` is untouched as reference; `webui/app-react/` builds into `webui/react/` pre-cutover; E2E targets React only (I-32).

**Non-goals.**

- No new server endpoint, migration, config key, or query shape. If a surface needs one, that is a plan defect, not a P5 task.
- No notes feature. No chat-notes store exists (`chat_state` was dropped in migration v8); P5 must not invent one (D-7).
- No drag-to-reorder, drag-to-dock, or drag-out-of-window. Click-to-move only (spec 7.4, O-16).
- No admin controls (D-168), no TTS UI, no Connect-Go, no third-party UI template.
- No re-plan of the turn model, scroll owner, composer, job store, editor shell, save model, or collection workspace.
- No new primitive where P2 ships one: no second splitter, dialog, lightbox, virtualizer, menu, toast, or window.

---

## 2. Contracts this page consumes

| Source | Symbol / path | Used for |
|---|---|---|
| P1 | `host/url.ts` `windowPath/chatPath/settingsPath/libraryPath`, `canWriteHistory` | one window route, redirects, popout URLs |
| P1 | `host/popouts.ts` `openPopout/focusPopout/closePopout/popoutKey/installUnloadGuard` | window "Pop out", close signaling, dirty handoff |
| P1 | `host/ui-state-client.ts` `UIStateClient.get/put/remove`, `host/ui-state-row.ts` `createRowStore`, rows `theme/active`, `layout/shell`, `tabs/rails`, `windows/registry`, `windows/<surfaceKey>`, `windows/popouts`, `surfaces/<surfaceKey>`, `prefs/<name>` ([ui-state-store.md](ui-state-store.md) 6, 13) | geometry, per-surface state, prefs |
| P1 | `host/sync.ts` `UI_STATE_CHANGED` | cross-window re-read by id |
| P1 | `host/ui-switch.ts` `switchUi(target, {chatId, guard})` | UI switch from the global menu, dirty guard |
| P1 | `normalizeLegacyRoute` + `?window=<kind>` hook point | legacy vocabulary, owned here |
| P2 | `TabRegistry.register/open/activate/close/move`, `registerDirtyPredicate`, `registerSaveHandler` | surface registration and transfer |
| P2 | `WindowManager` (`open`, `dock`, `expand`, `popout`, `focus`), `src/windows/window-host.tsx`, `window-geometry.ts` | keyboard focus behavior, geometry (unowned by P2) |
| P2 | `Z` (`src/design/z-index.ts`), `overlay-stack`, `discardGuard`, `confirm` | layering, Esc order, guards |
| P2 | `RailPanelHeader`, `RailPanelBody`, `Rail`, `IconRail` | panel chrome in rail host |
| P2 | `EmptyStateBlock`, `ErrorBlock`, `SkeletonBlock`, `MediaFrame` rules | state kit in every surface |
| P2 | `registerMenuSource`, `MenuAction`, Spotlight registry | commands, context menus, palette |
| P2 | `useShellClass`, `guardSizes`, `SplitWorkspace` | compact mode and rail behavior |
| P3A | `projectStream`, `TurnItem` (`key`, `ordinal`, `opener`, `tail`), `SEALED_VIRTUALIZE_THRESHOLD` | turn index, jump targets, ordinals |
| P3A | `stream-ui.ts` pending scroll target, `scrollToLatest` | history jump; never scroll from a second container |
| P3A | `src/chat/actions/turn-actions.ts` `MenuAction[]` builders | reuse, no second action vocabulary |
| P3B | `job-store.ts` intents, `job-selectors.ts` `selectFeed/selectDock/selectWorstStatus/selectCounts/selectCoverage` | queue panel, notifications badge |
| P3B | `JobCard`, `ReplyJobState`, `shouldToast` rules | no duplicate card or toast path |
| P4A | `EditorShell`, `ActionRegion`, `SaveStatus`, `useDraft`, `assertCanLeave`, `EditorSurfaceDef` (with `scope`) | chat-settings host, party settings draft |
| P4A | `CollectionWorkspace`, `CollectionList`, `bounds` | chat regex list, starred list reuse only if it fits |
| P4B | lorebook book workspace (`library:lorebook`), `createChannel/entityChannel`, regex workspace | chat lorebook window body, chat regex channel |
| P4B | `guided-window` (transient window, no route/popout) | kind table row only |

**Named gaps requested from upstream plans (section 17):** `KeyScope` API (P2 leaves `shell/key-scope.ts` unspecified), `A11yAnnouncer` (spec must-build #13, unowned), `CrossWindowChannel` (spec must-build #12, superseded), `SurfaceHost` (spec 5.1, superseded), composer text insert (P3B), turn jump request (P3A), `EditorSurfaceId` widening (P4A), `surfaces` state entry and one data ping (P1), window chrome transfer gating and the popped-out placeholder (P2).

---

## 3. Audit deltas that change the brief

Verified 2026-12-11 against the Lit sources.

| Fact | Consequence |
|---|---|
| **No notes feature exists.** `chat_state` was created in migration v4 and dropped in v8; no `/notes` route, manager, table, or panel. The only "notes" are starred chat lorebook entries created by `chat-starred-panel.ts`. | The design spec's "Lore & Notes" rail tab (1.10) and "No notes yet" copy (3.10) describe a surface with no backing data. Rename to **Lore** and plan no notes editor (D-7). |
| Party roster is `{ id, persona, config }`; `id` is monotonic, `ORDER BY id`, no `position` column and no reorder route. `PUT` is an upsert; `DELETE` also removes id 0. | No roster reorder. The user row (id 0) is a chat persona selector, not a removable member; render it in a separate pinned row (D-8). |
| `PartyConfig` = `{ enabled, triggers, connection_id, state }`; name is derived from the persona character at render time. | Member editor edits config only; the picker supplies `persona`. No name/greeting field to invent. |
| Party manager = three tabs (`party`, `create`, `settings`), one rail panel, one child window, no overlay. | Three modes in one panel, not three tabs: roster, add (picker dialog), settings (draft view). |
| Chat settings has four tabs today: `general`, `images`, `history`, `regex` (`chat-settings.ts`). D-170 names only History and Regex as chat overrides. | D-170's line is a change list, not an exhaustive map. Keep parity with four tabs; do not silently drop General/Images (D-6). |
| `general` mixes immediate `PATCH` writes (instruction toggles, promptbook attach/detach) with a later save button. | That is exactly the mixed model D-166 bans. One draft, one Save, no immediate writes inside the surface (D-5). |
| No lightbox, no fullscreen viewer, no interactive thumbnails. `media-rail` thumbs are dead ends; the only viewer is `image-inspector`, a dialog with editable prompt/seed/size and regenerate/delete. | P5 must add the lightbox and preserve inspector capability; otherwise the rewrite loses image inspection (D-9). |
| `GET /chats/{id}/images` supports `turn`, `before`, `limit` cursors and returns `variant_of`, `status`, prompt and generation fields. No thumbnail field; `url` is the asset. | Media panel pages with the cursor; grids scale `url`; variants group by `variant_of || id`. |
| Window sizes are split: 10 hardcoded pairs in `router.ts` plus a `[520,760]` fallback that silently applies to `chat-history`, `media-rail`, `settings`. Four surfaces also self-position `position:fixed; inset:0`. | The P5 table replaces both; a registry test forbids the fallback. Fixed self-positioning is retired in favor of the window body. |
| The current app has overlay twins for `settings`, `chat-settings`, `chat-lorebook`, `context`, `chat-starred`, `history`; `library`, `users`, `connection-guide`, `preview` are master-only. | Every overlay must have one destination: page route, window kind, or an inline state. Connection guide becomes the composer's missing-connection state (P3B). Payload preview folds into the context inspector. |
| No central window manager: `openWindowFor` is fire-and-forget, deduped only by browser window name, chat not in the name. | P2 `WindowManager` + instance keys below fix dedupe and focus; D-4 resolves turn identity. |
| Hotkeys exist (`state/shortcuts.ts`) for four commands only; `Alt+Up/Down/End/Left/Right` and `?` are unregistered; ad-hoc handlers live in 15 components. | P5 completes the spec 4.8 map through one key registry (D-14). |
| `prefers-reduced-motion` is handled in two primitives only; no global rule. | One global reduced-motion rule in the `ui-base` layer plus explicit checks at animation sites. |
| Overlay shells for context/starred/lorebook/settings/debug are plain fixed divs: no `role="dialog"`, no `aria-modal`, no focus trap; `chat-lorebook`, `settings-screen`, `debug-screen` have no Escape handler. | The a11y pass is not cosmetic; these become real surfaces with roles, focus move/return, and Esc through `overlay-stack`. |
| Rail triggers carry no badges or counts; media count exists only inside the media panel; toggles lack `aria-expanded`/`aria-controls`. | Registry-owned `badge()` functions and toggle attributes (sections 5, 11). |
| Media sits on the left today; spec 1.10 puts Media on the right with Notifications. | Rail defaults come from the spec: left Party, Lore, Queue; right Notifications, Media. |

---

## 4. Decisions

| ID | Decision | Rationale | Rejected alternative |
|---|---|---|---|
| D-1 | **One surface registry** (`src/surfaces/registry.ts`) owns id, legacy aliases, hosts, default host, size, instance rule, popout permission, badge, dirty participation, and lazy render. Router, `TabRegistry`, `WindowManager`, popout, Spotlight, and rail seeding read it. | The current failure is three parallel lists (`router.ts`, `windowing.ts`, `settings-tabs.ts`) that already disagree. | Per-surface constants in components; a second `windowKinds.ts`. |
| D-2 | **Canonical ids differ from legacy names**: `party`, `lore`, `queue`, `notifications`, `media`, `history`, `turn-detail`, `context`, `starred`, `lorebook`, `chat-settings`, `settings`, `guided`. A total alias map folds the 13 legacy values. Unknown values drop to the chat view with `chat` preserved. | Legacy names encode placement (`media-rail`, `party-manager`), not identity; new hosts move them. | Keeping legacy ids and bolting on hosts. |
| D-3 | **Hosts are declared per surface, not universal.** Rail hosts exist only for the five panels; window+popout for every surface whose table row declares window/popout (12 today); page only for `settings` and the P4 routes. `WindowManager` chrome therefore renders `Dock` only with a rail host, `Expand` only with a page route, `Pop out` only when allowed. | "Every window can dock back to a rail" is false for a 1100x760 lorebook window; an unconditional Dock button is a dead control. | Unconditional chrome with disabled buttons. |
| D-4 | **Turn identity is explicit in both hosts.** In-app windows use `turn-detail@chat:<id>#turn:<n>`; the popout key gains an additive `turn` segment (P1 R-1, accepted) so several detail windows can live on different monitors. The popout stays read-only, so retargeting is never required and never loses work. | Multiple popouts cost one small P1 key part; `Window.Group` and multi-monitor compare are explicit spec 4.5 goals. | One detail popout that retargets (loses side-by-side compare); in-app windows only. |
| D-5 | **Chat settings is a window kind only** (720x640; host `window`, `popout`), never a rail tab and never a page route. `?tab=` selects `general|party|images|history|regex|compression`. One draft + one Save across six channels (General/Party/Images/History/Regex/Compression); Regex toggles ride the same draft. Immediate `PATCH` on toggles is retired. | P1's grammar has no chat-scoped settings path (`/settings/<tab>` is profile). A window keeps the stream visible, which is the point of chat-scoped overrides. | Adding `/chat/<id>/settings/<tab>` (grammar change) or a rail tab (too narrow for forms). |
| D-6 | **Chat-settings tab set = General, Party, Images, History, Regex, Compression.** D-170's "History, Regex" line lists the tabs it changes, not an exhaustive chat map. General keeps connection, instructions, promptbook attach/mute; Party owns the chat party override; Images keeps sparse image overrides; Compression receives the eight browser-compression fields. All chat-scope editors live in one host with one draft and one Save, so the family has one guard and one action region. | Dropping live tabs would be feature loss. A party override draft inside the rail would need an editor host the rail does not allow; one settings window is simpler than two draft hosts. `CompressorSettingsPatch` has eight fields, too many for a collapsed section. | Four tabs with compression deleted; party settings as a rail draft; eight controls folded into General. |
| D-7 | **"Lore & Notes" becomes "Lore".** The panel shows chat lorebook attachments (attach/detach only; there is no per-book enabled flag) and entry counts read from the lorebook API; notes do not exist and are not invented. Starred lorebook entries remain the "notes-like" surface and stay in `starred`. | A tab that promises notes with no data model is a false affordance; the design spec predates the removal of `chat_state`. `lorebook_refs` is a plain array, so an "enabled" toggle would be invented state. | A notes tab backed by starred lorebook entries (two names, one store); a per-book enable flag with no server field. |
| D-8 | **Party panel is roster-only; party settings live in the chat-settings window.** Roster mode: pinned user row (persona selector), member rows, footer "Add member" (Combobox dialog), row kebab (enable/disable, on/off stage, triggers, remove with confirm). Per-member config writes immediately as commands (no draft in a rail host). "Party settings" opens `chat-settings` at `tab=party`. | A draft inside a rail panel cannot use the editor shell (`allowedHosts` excludes rail) and would be a second guard host; chat-scope settings belong together. | A third internal tab with its own draft and footer; a modal editor for a six-field override. |
| D-9 | **Media family = panel + lightbox + inspector.** Panel pages `GET /chats/{id}/images` by `before` cursor, groups by turn, groups variants by `variant_of || id`. Lightbox (`@mantine/lightbox`) is the only fullscreen viewer. `MediaInspectorDialog` keeps prompt/seed/size editing and regenerate/delete. Panel is read + inspect; turn mutations stay on turn cards. | Preserves parity without a fourth copy of regenerate/delete actions. | Re-implementing variant steppers in the panel (duplicates P3A/P3B actions). |
| D-10 | **History browser consumes P3A and opens search-first.** It renders the turn index from the P3A `turns` Query (ordered rows), uses one ordinal rule shared with the stream, loads older pages through that Query, and jumps through the `stream-ui` pending target (or a cross-window intent when hosted in a popout). The search field is focused on open and filters incrementally; the index stays visible below it. The current turn appears because its boundary row is persisted, with a `Live` badge and a tail summary. No nested scroll. | The browser's job is finding a turn; search-first removes a mode switch. Ordinals must match the stream exactly, so one rule, not two. The current turn is a real row, so hiding it breaks continuity. | A second pager/cache, a separate search screen, or a second ordinal implementation. |
| D-11 | **Turn details and the context inspector are read-only.** Context loses its save/reset of compression settings (they move to the chat-settings Compression tab), fetches once on open, refreshes only on explicit request, and shows an "as of" timestamp. No focus/visibility auto-refetch: the server builds the payload and a focus storm would be expensive. | Two writers for one value is the D-166 defect; the inspector's primary job is explaining a payload. | Keeping a second compression save path or a focus-triggered payload rebuild. |
| D-12 | **Starred is a small collection window**: list, insert into the composer, move up/down (reorder API), remove, missing-favorite badge, 24-item cap as a locked add state. New entry = chat lorebook entry + favorite (existing server semantics). | Reuses existing endpoints; no drag-reorder. | Drag ordering, a notes store. |
| D-13 | **P5 owns the accessibility modules**: `A11yAnnouncer`, focus-return hook, skip links, landmark audit, global reduced-motion rule. P2's shell mounts the single live region. | Spec must-build #13 has no owner; four consumers (P3A/P3B/P4A/P5) already promise "polite announcements". | Per-surface live regions (duplicate announcements). |
| D-14 | **P5 lands the `KeyScope` API** P2 left unspecified and completes the spec 4.8 map for unregistered shortcuts. Scope precedence: overlay > surface > global; editable suppression except the allowlist (`Ctrl/Cmd+Enter`, `Ctrl/Cmd+S`, `Ctrl/Cmd+K`). Help sheet is generated from the registry. | `key-scope.ts` is a named P2 file with no contract; 15 ad-hoc handlers cannot survive the rewrite. | Leaving shortcuts per component. |
| D-15 | **Zustand is the client layer; one store per UI-state row, persisted through the store contract in `ui-state-store.md`.** Server state stays in TanStack Query; UI state lives in zustand stores keyed by the store's `(ui_id, namespace, key, scope)` rows (`theme`, `layout`, `tabs`, `windows`, `surfaces`, `prefs`). Each store uses `persist` over a one-row adapter; `UI_STATE_CHANGED` re-reads one row; no merged blob; no whole-store sync middleware on durable state; localStorage is offline-only. An optional ephemeral slice may use `zustand-sync-tabs` after a spike and is never persisted. | The row is the revision and conflict unit, so a re-read replaces one store and a write touches one row. The row catalog and schema belong to the store session, not this page. | One merged store with a splitter adapter; in-memory sync addons on durable state; storage-event sync. |
| D-16 | **P5's durable per-surface state is one row per surface.** Address it as `(ui_id, namespace='surfaces', key=<surfaceKey>, scope='chat:<id>')` - the chat is the row's scope, never a parsed key suffix. Created lazily, hydrated by namespace and scope. It holds selection, filters, search text, list/detail position, and finite named-section collapse only. Per-row and per-turn state (media group collapse, reasoning expanded) is session UI state in memory, never persisted; no turn-count cap exists or is invented. | Per-surface rows keep writes small and revisions independent. A scope column lets the store delete every UI row for a deleted chat without parsing keys. Per-turn sets grow with the chat, so persistence would need a retention rule with no natural basis. | One map row for all surfaces; chat id embedded in the key; per-turn persisted sets; a cap borrowed from a paging default. |
| D-17 | **Rail-hosted instances follow the active chat; window/popout instances pin it.** A rail tab is keyed `kind@chat` and rebinds on chat switch after flushing its state, so switching chats never accumulates party/lore/media tabs. A surface opened as a window or popout keeps the `chatId` it was opened for and does not retarget. | The current Lit app retargets rail panels; per-chat keys would create tab explosion. Explicit windows must stay attached to their chat. | Keying every instance by chat (tab explosion) or retargeting windows (wrong-chat edits). |
| D-18 | **A popped-out rail tab keeps its slot.** The rail renders a placeholder (title, "Popped out", Focus, Dock) in the same order; the panel body is not mounted twice. | Removing the tab reorders the rail and hides where the surface went; mounting it twice duplicates state and subscriptions. | Hiding the tab, or rendering the body in both hosts. |
| D-19 | **Cross-window intents use one master-consumed message.** A popout that must jump the stream, insert into the composer, or focus the master sends `APP_INTENT { intent, payload, sourceId }` over P1's per-UI channel; the master applies it and focuses itself. A popout never writes another document's ephemeral state or calls the stream/composer stores directly; in-app surfaces call the same two local functions. | "Open in stream", "Insert", and focus return all cross a document boundary; without one intent path each surface invents a window message or silently does nothing. | Disabling jump/insert in popouts (parity loss); cross-document store access (impossible); `opener` DOM calls (P1 keeps `opener` only for focus/close). |
| D-20 | **Cross-window data changes publish a domain ping, never data.** `DATA_CHANGED { domain, chatId?, sourceId }` rides the same P1 channel for `chat-settings`, `lorebook`, `party`, `favorites`, `images`, and `characters`; each window invalidates the matching Query keys and refetches. The writer still re-reads from REST. `chat` is deliberately absent: the P3A sync stream already owns turns, and a chat ping would refetch the whole stream on every edit. | P1 sets `refetchOnWindowFocus:false`; without a ping a popout edit leaves the master stale until a manual refresh, which is a parity regression from the current `DATA_CHANGED` bus. | Sending records over the channel; per-domain channels; relying on focus refetch; a `chat` domain that duplicates the sync stream. |

---

## 5. Base layer: the surface registry

### 5.1 Types (`webui/app-react/src/surfaces/types.ts`)

```ts
export type SurfaceId =
  | 'party' | 'lore' | 'queue' | 'notifications' | 'media'
  | 'history' | 'turn-detail' | 'context' | 'starred' | 'lorebook'
  | 'chat-settings' | 'settings' | 'guided';

export type SurfaceHost = 'rail-left' | 'rail-right' | 'window' | 'popout' | 'page';

export interface SurfaceInstance {
  kind: SurfaceId;
  chatId?: number;
  tab?: string;
  turnId?: number;
  key?: string;              // opaque segment for transient surfaces (guided)
}

export interface SurfaceDef {
  id: SurfaceId;
  title: string;
  icon: TablerIcon;
  legacy: readonly string[];               // old ?window= values, exact strings
  hosts: readonly SurfaceHost[];           // declared, never all
  defaultHost: 'rail-left' | 'rail-right' | 'window' | 'page';
  size: { width: number; height: number }; // px; clamped by viewport and keepInBounds
  minSize: { width: number; height: number }; // default 320x240
  instance: 'chat' | 'chat+turn' | 'global' | 'transient';
  popout: boolean;
  transfers: { dock?: 'left' | 'right'; expand?: 'page' };
  route: boolean;                          // addressable at /window/<id>
  badge?: (instance: SurfaceInstance) => number | undefined;
  usesDraft?: boolean;                      // registers dirty predicate + save handler
  render: (instance: SurfaceInstance) => ReactNode; // lazy, one component per surface
}
```

Rules:

- `defaultHost` MUST be a member of `hosts`. `transfers.dock` requires the matching rail host; `transfers.expand` requires `page` in `hosts`; `popout` requires `popout` in `hosts`.
- `route: false` means programmatic only (guided). No deep link, no popout, no restore across reload.
- `render` is the only place a surface component is named; the router, tab registry, and window manager never import a surface component.

### 5.2 Modules

| File | Exports | Contract |
|---|---|---|
| `surfaces/registry.ts` | `registerSurface`, `getSurface`, `listSurfaces`, `surfaceByLegacy`, `defaultRailTabs`, `surfaceEntries` | one module-level map; duplicate id throws in dev; `registerSurface` is called once per surface in `surfaces/index.ts` |
| `surfaces/instances.ts` | `surfaceInstanceKey`, `parseSurfaceInstance` | client tab/instance identity only: `party@chat:12`, `turn-detail@chat:12#turn:7`, `settings@global`, `guided@chat:12#universe#greeting`. The store address is separate (`ui_id`, namespace, key, scope); this string is never used as a row key |
| `surfaces/sizes.ts` | `SURFACE_SIZES`, `sizeFor` | the only size table in the app; `sizeFor` throws on an unregistered id (test-only path) |
| `surfaces/legacy.ts` | `legacyWindowTarget(value, params): string \| null`, `LEGACY_WINDOW_MAP` | total map over the 13 legacy values; returns a P1 path or `null` for "drop, keep chat" |
| `surfaces/surface-frame.tsx` | `SurfaceFrame` | header (icon, title, count, search, filter, refresh, actions menu) + body (sole scroll owner) + optional footer; a `Suspense` fallback of `SkeletonBlock` and an error boundary rendering `ErrorBlock` + Retry, so one surface cannot take down the shell; suppresses the title when the host is `window` (chrome already shows it) |
| `surfaces/surface-state.ts` | `useSurfaceState(instance, defaults)`, `surfaceStoreFor(address)`, `flushSurfaceState()`, `rehydrateSurfaces()` | lazily creates one `zustand/vanilla` store per `(namespace='surfaces', key=<surfaceKey>, scope)` row, each with `persist` over a one-row adapter; boot hydrates the UI's `surfaces` namespace in one batch read; 300 ms debounce, flush on `pagehide` and before popout; per-row `v` with defaults fallback; no component-local copy |
| `surfaces/commands.ts` | `registerSurfaceCommands()` | "Open party", "Open history", "Open chat settings", "Focus <open window>", "Close window", "Reset layout" for P5 surfaces; appended to the P2 menu + Spotlight registry |
| `surfaces/intents.ts` | `sendIntent(intent)`, `installIntentHandler()` | D-19 cross-window intents (`jump`, `insert`, `focus`) over P1's channel; producer runs in a popout, handler runs in the master only; ids/text only, idempotent |
| `surfaces/invalidation.ts` | `publishDataChanged(domain, chatId?)`, `installInvalidationHandler()` | D-20 domain ping over the same channel; maps `domain` -> Query key prefixes and invalidates; never carries records |
| `surfaces/open.ts` | `openSurface(instance, host?)` | resolves the registry, builds the tab id, calls `TabRegistry.open`; the only public opener |
| `routes/window.$kind.tsx` (or the route object in P2's router module) | one route | `/window/<kind>` in the popout document; `validateSearch` `{chat, tab, turn}`; unknown id -> `chatPath(chat)` or landing |
| `surfaces/index.ts` | side-effect registration | imports all 13 definitions; no other module may call `registerSurface` |

### 5.3 Invariants

- **One writer per concern:** the registry writes no state; `useSurfaceState` is the only surface-state writer; `TabRegistry` is the only host writer; `UIStateClient` is the only persistence writer.
- **No surface constant outside the table:** a test greps `src/surfaces/**` for `width:`/`height:` literals outside `sizes.ts` and fails.
- **No direct `openWindowFor`-style call:** `openSurface` is the only opener; a popout goes through `WindowManager.popout` -> P1 `openPopout`.
- **Instance keys are stable across hosts:** a tab keeps its id when it moves rail -> window -> popout; state is keyed by that id, never by host.
- **Host transfer never clones:** moving a surface updates the host map; the component unmounts at the old host and remounts at the new one with the same key. Durable state comes from `useSurfaceState`, draft state from P4A's `useDraft` (editors block popout while dirty).
- **Stable hooks, never classes (I-38):** every surface root renders `data-ui-surface="<id>"`; every state block renders `data-ui-state="<empty|loading|error|content>"`; a mounted root sets `data-ui-ready="surface"` once its first data frame is painted. Tests select only these attributes.
- **No chart/table/editor primitive here:** P5 composes Mantine, P2, P3, and P4 modules only.

---

## 6. Surface and window-kind table

Sizes are preferred pixels, clamped to `min(92vw, size.width)` x `min(88dvh, size.height)` and to `keepInBounds`. `min` is 320x240 for every window.

| id | Legacy alias | Title | Hosts | Default | Size | Instance | Popout | Content owner |
|---|---|---|---|---|---|---|---|---|
| `party` | `party-manager` | Party | rail-left, window, popout | rail-left | 420x640 | chat | yes | P5 |
| `lore` | - | Lore | rail-left, window, popout | rail-left | 420x640 | chat | yes | P5 |
| `queue` | - | Queue | rail-left, window, popout | rail-left | 380x560 | chat | yes | P5 shell over P3B data |
| `notifications` | `activity` | Notifications | rail-right, window, popout | rail-right | 420x720 | chat | yes | P3B body, P5 host |
| `media` | `media-rail` | Media | rail-right, window, popout | rail-right | 720x520 | chat | yes | P5 |
| `history` | `chat-history` | History | window, popout | window | 420x720 | chat | yes | P5 |
| `turn-detail` | `turn-detail` | Turn details | window, popout | window | 720x640 | chat + turn | yes | P5 |
| `context` | `context` | Context | window, popout | window | 720x640 | chat | yes | P5 |
| `starred` | `chat-starred` | Starred | window, popout | window | 420x560 | chat | yes | P5 |
| `lorebook` | `chat-lorebook` | Lorebook | window, popout | window | 1100x760 | chat | yes | P4B body, P5 host |
| `chat-settings` | `chat-settings` | Chat settings | window, popout | window | 720x640 | chat (+tab) | yes, blocked when dirty | P5 |
| `settings` | `settings` | Settings | page, window, popout | page | 960x720 | global (+tab) | yes | P4A |
| `guided` | - | Guided | window | window | 960x720 | transient | no | P4B |

Not surfaces, mapped by the legacy table only: `global-lorebook` -> `/library/lorebook` (P4B), `debug` -> `/window/settings?tab=debug` (P4A), `about` -> `/settings/about` (P4A), `ui-kit` -> P1's existing dev-only kitchen-sink path (the `host/url.ts` constant; do not invent a second `/dev/...` route) in dev builds only.

Every row's root renders `data-ui-surface="<id>"`; its state blocks carry `data-ui-state`; the mounted rail/window/page/popout root sets `data-ui-ready="surface"` (5.3).

**Rail defaults (spec 1.10, P2 7.5):** left `[party, lore, queue]`, right `[notifications, media]`. P4A editors never dock (`allowedHosts` excludes rail). P5 supplies the panels; P2 supplies the shells and the empty-rail state.

**Transfer matrix**

| Surface | Dock | Expand | Pop out | Notes |
|---|---|---|---|---|
| party, lore, queue | left | no | yes | last rail width restored on dock |
| notifications, media | right | no | yes | survive rail collapse (job dock stays independent) |
| history, starred, context, turn-detail, lorebook | no | no | yes | window-native readers; no rail destination |
| chat-settings | no | no | yes (clean only) | dirty blocks popout per P4A E-06 |
| settings | no | yes (page) | yes | `/settings/<tab>` is the page host |
| guided | no | no | no | transient, no route, no reload restore |

**Instance rules**

- Rail-hosted instances follow the active chat (D-17): one tab keyed `kind@chat` per rail surface, rebound on chat switch after flushing its `surfaces/<key>` row at `scope=chat:<old>`. Switching chats never accumulates rail tabs.
- Window and popout instances pin `chatId` at open time and never retarget (D-17).
- A rail tab whose host is `popout` keeps its slot with a placeholder (title, "Popped out", Focus, Dock) and does not mount its body (D-18).
- `turn-detail` is the only `chat+turn` instance; `settings` is the only `global` instance; `guided` is `transient` and supplies an opaque `key` (`guided@chat:12#universe#greeting`), never restored across reload.
- `turn-detail` popouts carry the `turn` segment (R-1) so several detail windows can be open at once; `context` is one per chat and needs no extra segment.
- One live host per tab id: when a surface pops out, the in-app host unmounts, so exactly one document writes that surface's suffix.

**Why `settings` is a kind:** P4A defines `/window/settings?tab=<tab>` for its window host and the page host for its route host. The kind exists so the legacy `?window=settings` value and the window host have one entry, not a second settings router.

---

## 7. Legacy `?window=` normalization

P1's normalizer owns the hook; P5 supplies the table. Inputs: the legacy `window` value, plus `chat`, `tab`, `turn`. Output: a P1 path or `null` ("drop the window value, keep `chat`").

| Legacy value | Destination |
|---|---|
| `chat-history` | `/window/history?chat=<id>` |
| `party-manager` | `/window/party?chat=<id>` |
| `media-rail` | `/window/media?chat=<id>` |
| `activity` | `/window/notifications?chat=<id>` |
| `context` | `/window/context?chat=<id>` |
| `chat-starred` | `/window/starred?chat=<id>` |
| `chat-lorebook` | `/window/lorebook?chat=<id>` |
| `turn-detail` | `/window/turn-detail?chat=<id>&turn=<n>` (`turn` required; absent -> `/window/turn-detail?chat=<id>` renders "No turn selected") |
| `chat-settings` | `/window/chat-settings?chat=<id>&tab=<general\|party\|images\|history\|regex\|compression>`; invalid/absent -> `general` |
| `settings` | `/window/settings?tab=<mapped>` for the window host; mapping: `appearance`/`history` -> `chat-config`, `generation` -> `connections`, old `defaults` -> `connection-roles`, valid P4A ids pass through, else `chat-config` |
| `debug` | `/window/settings?tab=debug` (legacy sub-tabs `overview\|capture\|images\|terminal` are dropped; optional `&section=` if P4A adds it) |
| `global-lorebook` | `/library/lorebook` |
| `ui-kit` | P1's dev-only kitchen-sink path in dev builds; `null` (keep chat) in production |
| unknown | `null`; `chat` preserved, no error screen |

Rules:

- Normalization is idempotent and runs once before the router mounts (P1 `normalizeLegacyRoute`); P5's `legacyWindowTarget` is pure and table-driven. **Landed early (R2.1, 2026-12-13):** `host/url.ts` owns the table; the caller supplies the legacy `?chat=`/`?tab=`/`?turn=` values, and a current kind name (`?window=party`) passes through with the chat.
- `turn` is parsed only for `turn-detail` (parity with the old `router.ts`).
- Master-only overlays that are not window values map in the app, not in the URL: `library` -> `/library/<kind>`, `users` -> `/settings/users`, `connection-guide` -> composer missing-connection state (P3B); `preview` (payload preview) folds into the chat context inspector for chat payloads, and an editor-local preview uses the P2 dialog family in its owning P4 surface; `history` overlay -> `history` window.

---

## 8. Routing and host plumbing

### 8.1 Popout route

- `/window/<kind>` is the **popout document only**; `canWriteHistory` is false there (P1). It renders the surface at `window` host inside a compact shell: no rails, no composer, no master bar; a 48px surface header with title/transfer actions/close (P1 popout shell).
- Unknown `kind`: `redirect(chatPath(chat))` when `chat` exists, else `/`. A surface that requires a chat (all but `settings`) redirects to `/` when `chat` is absent. No "unknown window" dead end.
- The route opens nothing; it renders the surface directly. In-app windows are not addressable and are restored from the `windows` entry, not from the URL. Restore skips `route: false` and `transient` entries and drops keys for surfaces that no longer exist after an upgrade.

### 8.2 Registration flow

```text
surface def -> registerSurface(def)
  -> TabRegistry.register({ id: tabIdFor(instance), kind, title, icon, defaultHost, defaultSize, render })
  -> WindowManager reads def.size/transfers when the host is window
  -> popout reads def.popout + def.route
  -> rails seed from defaultRailTabs()
  -> Spotlight/menu commands from registerSurfaceCommands()
```

- A tab id **is** `surfaceInstanceKey(instance)` (`party@chat:12`, `turn-detail@chat:12#turn:7`, `settings@global`); there is no second id format. Opening an existing id activates it; opening the same id at another host moves it.
- `?tab=` writes the active tab for `settings` and `chat-settings` only; other surfaces have no tab search param.
- Rail seeding creates tab records without mounting bodies; bodies mount on first activation (P2 lazy/keep-alive).

### 8.3 Window chrome

- Title bar: icon, title, status badge; then `Dock` (if `transfers.dock`), `Pop out` (if `popout`), `Expand` (if `transfers.expand` and the host is the master), `Close`. No Tools button (P2 disables it). A popout omits `Expand` and `Dock`: it has no master route and no rail to dock into.
- With more than `MAX_WINDOWS` open, the prompt offers "Dock the oldest" only when that surface can dock; otherwise "Close the oldest" / "Replace". Never a silent refusal.
- Geometry is restored per `windows/<surfaceKey>` (P2) and clamped on mount and container resize; a window with < 64 px visible returns to the cascade origin.
- `Esc` closes the focused window only when `overlay-stack.top()` is that window (P2). A menu/popover inside the window closes first.
- Closing a popout restores the host it came from (P1 `POPOUT_CLOSED`), so the rail slot or in-app window returns without a second open.
- A dirty surface's close, dock, expand, popout, reload, logout, and UI switch run the P4A guard.

### 8.4 Cross-window behavior

- **Durable UI state** is one store per row ([ui-state-store.md](ui-state-store.md) 13): `theme/active`, `layout/shell`, `tabs/rails`, `windows/registry`, `windows/<surfaceKey>`, `windows/popouts` (P2), plus `prefs/<name>` and `surfaces/<surfaceKey>` (P5). Each uses `persist` over a one-row adapter (rehydrate before paint, 300 ms debounced write). A surface store is created on first use; boot hydrates the UI's `surfaces` rows for the active scopes in one batch read. Hydration is explicit (`skipHydration`, then `rehydrate()`) before first paint, so no component renders a default then jumps.
- **Why not one merged store.** The namespace groups entries for access, caps, bulk export, and per-entry revisions; it is not a client object. A single object would need a splitter adapter and manual patching on every partial re-read, and one entry's remote update would rewrite the whole blob. Mirroring entry granularity makes a re-read a whole-store replace and a write a single-row update. Cross-entry actions (`tabs` + `windows` on host transfer) write both stores in the same tick; React batches the render, and P1 never offered a multi-entry transaction.
- **One writer per entry, one live host:** a surface is mounted in exactly one document. Popping out unmounts the in-app host and makes the popout the writer; docking reverses it. Two documents must never write the same surface suffix.
- **Cross-window updates** use P1 `UI_STATE_CHANGED` -> re-read one row -> `setState` on the local slice. The message carries `{uiId, namespace, key, scope, revision, sourceId}` only; the body is never trusted. Self-echoes are filtered by `sourceId`.
- **Conflicts:** P1 `update` retries a 409 up to three times; selection/filter values are small and idempotent, so a retry is cheap. A retry-exhausted write keeps the local value for the session and marks the entry stale (visible only in the surface header tooltip, not a toast).
- **No storage-event bus:** the localStorage mirror is offline-only. `storage` events fire unpredictably for large values, do not cross a popout's separate context reliably, and would duplicate the channel.
- **Ephemeral coordination** (focus, "is this surface open", lightbox ownership) needs no synced store: focus and jump go through `APP_INTENT`, and P1 owns popout open/close. If a genuinely shared ephemeral value appears later, one non-persisted slice may use `zustand-sync-tabs` 0.2.3 (peer `zustand <6`, 8.7 KB) behind a spike with `partialize` whitelisting, a per-UI channel name, a self-echo filter, and no `persist`. `shared-zustand` 2.1.0 is rejected: 361 KB unpacked, a v4-era peer range, and a whole-store API that would sync chat state by accident.
- **Data:** chat rows/turns via P3A's stream/Query; jobs via P3B; libraries via their Query with invalidation. A popout keeps its own Query client and refetches on mount and `visibilitychange -> visible`.
- **Toasts** stay per window (P3B `shouldToast`); the job feed remains server-driven. No duplicate completion toast across windows.
- **Cross-window intents:** `APP_INTENT` (D-19) is the only way a popout asks the master to jump the stream, insert composer text, or focus. The master validates `chatId`, applies it to the P3A jump target / P3B draft, then focuses; the intent is idempotent and carries ids or text only. If the master shows another chat, the intent is dropped silently (the popout keeps Copy). P1 owns the message type; P5 owns producer and consumer.
- **Cross-window data:** `DATA_CHANGED { domain, chatId?, sourceId }` (D-20) invalidates matching Query keys in every window; the writer re-reads over REST. Domains: `chat-settings`, `lorebook`, `party`, `favorites`, `images`, `characters`. No records travel on the channel, and turns stay on the P3A sync stream.
- The master owns URL history; a popout never pushes a route.

### 8.5 Store model note (authoritative contract moved)

The exact schema, row catalog, namespace semantics, and write path are re-planned in `docs/plans/ui-state-store.md` (supersedes `ui-host.md` section 8). The invariants this page depends on:

- A UI-state row is addressed by `(ui_id, namespace, key, scope)`; `ui_id` is the UI folder id, namespace is the concern group (`theme`, `layout`, `tabs`, `windows`, `surfaces`, `prefs`), key is the specific record underneath it, and scope is `ui` or an entity reference such as `chat:<id>`.
- `ui_id` is the same string the static host resolves as a theme segment, validated by the single `themeID` rule and `reservedSegments` list in `server/src/themeid`. The store must not restate or narrow that regex; namespace, key, and scope syntax are store-owned and separate from it.
- Profile isolation is the `profile.db` file; `ui_id` scopes one UI folder inside that profile. A small, fixed set of UI folders (shipped default plus one replacement, at most a handful) shares one schema; isolation is a key column, not a scaling problem.
- Scope exists so cleanup is not key parsing: deleting a chat deletes its scoped rows across the UIs that stored any. A UI uninstall path does not exist today; when it ships, deleting the folder deletes its rows in the same operation. No orphan GC or re-adoption policy is designed in advance.
- Values stay opaque to the server (JSON), but a write may carry a merge patch so a drag or tab switch does not rewrite unrelated fields in the same row.
- Boot hydration is one batch read; cross-window sync re-reads one row; bulk write exists only if import/reset consumes it.
- Caps are simple guards (one row cap and one byte cap per UI, plus the profile total), not a per-namespace matrix. No count is derived from a paging default or any other unrelated constant.

---

## 9. Thin specializations

Each surface is a component on `SurfaceFrame` plus registry data. State comes from Query/P3 stores; only durable UI state (D-16) is local.

### 9.1 Party (`surfaces/party/`)

- **Roster mode.** Pinned user row: avatar/name from the chat persona, read-only except the persona picker (a command). Member rows: avatar, character name, badges (`Party`, connection override, state `present/offstage`, disabled), kebab. Footer primary "Add member". Header actions: Party settings (opens `chat-settings` at `tab=party`), refresh, filter, overflow.
- **Member config**: a dialog (640 max) with enabled, triggers (same shape as the current trigger modal), connection override, state. Each change writes through `PUT /chats/{id}/party/{memberId}` immediately and reports inline; no draft, no guard. Commands: enable/disable, on/off stage, remove (confirm, names the member).
- **Add member**: dialog with a Mantine `Combobox` over profile-character search (query -> character list, single selection, default config) + `POST /chats/{id}/party` with `{ persona, config }`. Quick-create and card import are library flows (P4B); the dialog links to `/library/characters` instead of embedding them. No new picker primitive.
- **Data**: one TanStack Query, `['chat', id, 'party']` over `GET /chats/{id}/party`, seeded from the chat session snapshot when that snapshot carries `party` and invalidated after each mutation. Server state never goes into Zustand; no second roster copy.
- **Badges**: roster length (members only, not the user row).

### 9.2 Lore (`surfaces/lore/`)

- Chat lorebook attachment set: attached books with entry counts from the lorebook list API, attach/detach as commands (full-array `PATCH { lorebook_refs }`), no per-book enable flag (the ref array has none). "Attach lorebook" uses a searchable Combobox over available books (profile + chat scope), not a new picker primitive. A selected book shows a short read-only entry preview (first N + "Open book") so the rail does not become a second editor. Activation counts live in the context/turn-detail surfaces, not here. Footer "Open lorebook" -> `lorebook` window.
- No notes section (D-7). Empty copy: "No lore attached to this chat." + "Attach lorebook".
- Read refresh on `lorebook` invalidation; cross-window edits arrive by refetch, not a channel.

### 9.3 Queue (`surfaces/queue/`)

- Thin projection of P3B `selectFeed(chatId)` filtered to `queued` and paused/offline records only, newest first; rows are the P3B `JobCard` in a compact variant (request R-17; do not fork a second card vocabulary). Running records stay in the dock and Notifications, so the same record is not shown three ways at the same tier. Stop/Cancel dispatch P3B job intents; no second store, no second toast path.
- No footer unless P3B exposes a "cancel all queued" intent; do not invent "clear completed" for a queue that never shows completed records.
- Empty: "No queued generations. Long-running work appears in the dock." (copy adjusted from spec 3.10 for correctness).

### 9.4 Notifications (`surfaces/notifications/`)

- Host frame + header/badge only; the body is P3B's feed component (P3B owns contents, filters, group headers, clear completed, 50-item cap). P5 must not render job cards of its own.
- Badge: `selectCounts(chatId)` (active + terminal-undismissed), per window.

### 9.5 Media (`surfaces/media/`) and the lightbox

- Body: turn-grouped sections; each section has a header (turn ordinal, count, "Open turn") and a `SimpleGrid` of tiles. Tile: `AspectRatio` reserved from `width/height` or 1:1, `Image` from `url`, status overlay (`queued`, `generating`, `error`, `cancelled`, `ready`), variant count badge.
- Paging: `GET /chats/{id}/images?before=<cursor>&limit=100`; infinite query; "load older" sentinel; no nested scroll. Regenerate/delete invalidates the whole images key prefix (all pages), and the inline media/stream rows refetch through their owner.
- Collapsed group state is session UI state keyed by the media surface, in memory only; a reload starts expanded. It is never persisted, so there is no turn-count cap to choose or borrow.
- "Open turn" jumps locally in the master or sends `APP_INTENT` from a popout; the media panel never scrolls the stream itself.
- Clicking a ready tile opens the lightbox at that index; variant arrows move within the `variant_of || id` group. A job-card thumbnail opens a single-slide lightbox unless the image is present in the loaded gallery, in which case it opens its variant group.
- `MediaInspectorDialog`: metadata (status, prompt, negative, focus, size, seed, steps, cfg, model, provider, anchor turn, created/updated, id) + overrides that feed `POST /images/{id}/regenerate` + delete (confirm). Editing does not persist a patch, matching the server contract.
- `src/media/lightbox.tsx`: `LightboxHost` (mounted once at the app root) + `openMediaLightbox(slides, index)` + `mediaSlides(images)`. P3A inline media and P3B job thumbnails call the same facade (integration edits in section 13, Phase 3).

### 9.6 History (`surfaces/history/`)

- One window, one persistent index: a search input above the turn list; results replace rows in place, never the whole view; clearing restores the index. The search field is focused on open ("search-first"), the index stays visible below it while typing, and the header shows "N of M turns". Esc clears the query, then closes.
- Index rows: ordinal (from the shared ordinal helper, R-18), boundary preview (first line), tail summary (Universe/Party n/Follow-up), badges (branch, stale, image count, tokens, `Live`), time. The current turn is present because its boundary row is persisted; its transient tail is summarized, and the `Live` badge marks it. Rows are never omitted to hide the live turn.
- Search: `GET /search` with chat scope, debounced 300 ms, filters by role/origin; result rows show a matching excerpt; "Clear filters" restores the index.
- Virtualized above 50 rows (`@tanstack/react-virtual`, overscan 6, stable `turn:<boundaryId>` key), `aria-setsize`/`aria-posinset`.
- Jump: `requestJumpToTurn(chatId, boundaryId)` (P3A `stream-ui`) when the surface is hosted in the master; in a popout, send `APP_INTENT { intent: "jump" }` and leave the master to scroll. Then close or keep per `prefs.historyCloseOnJump` (default keep; the toggle lives in the header menu). No scroll manipulation in the browser window.
- Search results must resolve to a boundary id (server field or a client lookup through loaded pages); a result for an unloaded turn requests the page load first, then jumps, or reports "Turn not loaded" when the page fails.
- Paging: `fetchNextPage` on the P3A `turns` query; "load older" shows when `hasNextPage`.
- Empty: "No turns yet." / search empty: "No matches for '<query>'." + Clear filters.

### 9.7 Turn details (`surfaces/turn-detail/`)

- Sections: Overview (role, origin, speaker, id, position, time, edited, token counts, model/connection when recorded), Prompt (collapsed, the stored prompt when present), Compressed (collapsed, compressed text or "not compressed" with reason), System rows (identity/position/preview, never rendered as messages), Lore/context counts, Raw JSON (`JsonViewer` from `@mantine/code-highlight`, lazy).
- Read-only. Actions: copy id, copy raw, "Open in stream" (a local jump in the master, `APP_INTENT` in a popout), refresh. No edit/delete (those belong to turn cards).
- Host identity: per turn in both hosts (`turn-detail@chat:<id>#turn:<n>`), so two can be compared in-app or on two monitors; the popout title carries the ordinal (D-4).
- States: loading skeleton, "Turn not found" empty, error + retry, stale badge when `prompt.stale`.

### 9.8 Context (`surfaces/context/`)

- Read-only payload inspector: identity, scope/precedence summary, message list with role/origin/token counts, budget meter (used/total, compressor state), lore activation list, warnings (missing connection, compressed vs raw). Blocks are collapsible; the message list virtualizes above 50 rows.
- Data: `GET /chats/{id}/context` via Query, fetched when the window opens; explicit Refresh only; header shows "as of <time>" and the applied-scope summary. No focus/visibility auto-refetch: the server assembles the payload, and a window-focus storm would rebuild it repeatedly.
- No save/reset (D-11); footer link "Compression" opens `chat-settings` at the Compression tab.
- Empty: "No payload yet. Send a message or generate a reply." Error + retry.

### 9.9 Starred (`surfaces/starred/`)

- List rows: entry name, excerpt, badges (missing, transient), move up/down actions, remove (confirm). Insert into the composer (P3B draft API in the master, `APP_INTENT` from a popout); the composer keeps focus.
- "New entry" dialog (name + note text, mapped onto the chat book's transient entry spec with the current defaults for keys/position/priority; advanced fields stay in the lorebook window): creates a chat-scope lorebook entry, then `POST /favorites`. Cap 24: add disabled with a reason and a count "n / 24".
- Missing favorite: row stays with a `missing` badge and "Remove" only.
- No drag-reorder; reorder is `POST /favorites/reorder` with the new id order.

### 9.10 Lorebook window (`surfaces/lorebook/`)

- Host only: window/popout 1100x760 containing P4B's lorebook book workspace scoped to the chat (`chat` book set + attached user books). P4B owns books/entries/editor panes, the 760 container switch, and the attachment command; P5 owns the window kind, chrome, Esc/focus, and "Open from Lore panel".
- No page route (the global library is `/library/lorebook`).

### 9.11 Chat settings (`settings/chat/`)

- Host: `EditorShell scope="chat"` in a window (720x640) or popout. Not a rail tab, not a page route (D-5).
- Tab map (`chat-tab-map.ts`): `general` General, `party` Party, `images` Images, `history` History, `regex` Regex, `compression` Compression. `?tab=` validated; unknown -> `general`.
- One `EditorSurface` (`chat:<id>:settings`) with six channels and one draft. Switching tabs does **not** prompt; the window is dirty when any channel is dirty, and Save writes every dirty channel sequentially (P4A E-12). The guard runs on close, Esc, tab close, popout, reload, logout, and UI switch only.
- **Party** channel: the chat party override (`party` patch): enable, trigger defaults, global overrides. One Save; no immediate writes. Member-level config stays in the party panel (D-8).
- **General** channels: `connection_id`; `instructions`/`post_instructions` toggles; `promptbook` attach/mute membership. One draft, one Save. Attach/detach and toggles are draft edits; the old immediate `PATCH` paths are retired. "Reset section" resets the draft fields, not the server. The attach picker is a searchable, virtualized menu over the profile promptbook, never an inline copy of the library.
- **Images**: sparse `image` override draft + "Reset to inherited" as a draft edit (clear list) + Save.
- **History**: main pull, browser pull, default filter draft + Save.
- **Regex**: read-only list of profile rules with per-rule chat enable/disable toggles (draft over `regex_disabled`) + Save + "Edit rules" link to `/settings/regex`. Reuses the P4B regex row rendering, not a new collection.
- **Compression**: the chat-scope browser-compression override that today lives only in the context inspector. Eight fields from `CompressorSettingsPatch`: `enabled`, `rate`, `keep_turns`, `min_chars`, `chunk_size`, `chunk_overlap`, `model`, `quantize`. Core group (enabled, rate, keep_turns) visible; `min_chars`, `chunk_size`, `chunk_overlap`, `model`, `quantize` under an Advanced disclosure inside the same tab. One draft + Save. When server compression is active the tab stays present, shows a "browser only; server compression is active" notice, and disables its controls (do not hide the tab: a vanished tab looks like a bug). No server consumer is added; provider/model ownership is unchanged.
- Dirty guard: `registerDirtyPredicate(tabId)`; close/Esc/tab-close/popout/reload/logout/UI-switch all run it. Popout is blocked while dirty.
- Entry points: main bar "Chat settings" (P2 action), context inspector link, composer overflow.

### 9.12 Settings kind (`surfaces/settings/`)

- Definition only: `render` delegates to P4A `SettingsPage` with the `tab` param; hosts page/window/popout; `transfers.expand` is the page route. P5 adds no settings content.

---

## 10. Responsive and compact contract

- **Shell class drives layout** (P2 `useShellClass`: `xl|wide|laptop|compact|overlay`); P5 surfaces never read viewport width. Inside a window, a container query on the surface root drives its internal switch.
- **Thresholds inherited:** 280 (rail header -> icon + count), 520 (actions -> kebab / variants menu), 560 (two-row footer, destructive to overflow), 760 (list <-> detail; lorebook 3-level), 960 (drawers).
- **Rail panels at 220-280:** title truncates first; badges cap at two; kebab always visible on coarse pointers; footer primary stays one line with an icon + label until 220, then icon + `aria-label`.
- **Media window 720x520:** grid `repeat(auto-fill, minmax(140px,1fr))`; below 480 container `minmax(110px,1fr)`; captions hide below 400.
- **History 420x720:** single column; filters collapse into a menu below 480; row meta line truncates.
- **Turn details/context 720x640:** sections stack below 560; code/JSON blocks scroll horizontally only (never the page).
- **Lorebook 1100x760:** P4B's 760 container switch; the window shows all three panes above it.
- **Starred 420x560:** single column list; insert action moves to the row kebab below 360.
- **Chat settings 720x640:** P4A nav-as-Select and two-row footer below 760/560 respectively.
- **Drawer mode (<960):** rail surfaces render in the P2 drawer (one open at a time, scrim, Esc, focus trap); a drawer body must not assume a resizable splitter.
- **Zoom:** 200% and 320 CSS px must not hide a primary action; the composer and footer never clip.
- Window minimum is 320x240; a surface designed below its minimum is a spec bug.

---

## 11. Accessibility contract

### 11.1 Announcer (`src/a11y/announcer.tsx`)

- One polite region and one assertive region at the app root (P2 shell mount), `aria-atomic="true"`, visually hidden.
- `announce(message, { key, politeness })`: dedupes identical `key+message` within 1500 ms; replaces a pending message rather than queueing a backlog; no token-by-token speech.
- Consumers: P3A ("Universe is generating", "Reply complete", "Generation stopped", "Generation failed"), P3B (job terminal transitions, stop acknowledged), P4A ("Saved", "Save failed"), P5 (search result count, media ready, "Window closed" is not announced).
- The announcer is the only live-region writer for status text; toasts keep their own `role="status"` per Mantine.

### 11.2 Focus and landmarks

- Master landmarks: `header` main bar, `nav` per rail with `aria-label="Left rail"/"Right rail"`, `main` stream, `form` composer; each rail panel is a `region` labelled by its title. Floating windows are dialogs, not landmarks. P5 patches attributes on P2 components only; no layout change.
- Skip links first in the tab order: "Skip to chat stream", "Skip to composer".
- Each window root: `role="dialog"`, `aria-modal="false"`, `aria-labelledby` its title. Focus moves to the title bar on open and returns to the trigger/tab on close. Verify the `@gfazioli/mantine-window` chrome does not conflict; wrap if it does.
- Rail toggles: `aria-expanded`, `aria-controls`, `aria-label` with the tab count.
- Drawer and dialog focus trap per P2; `Esc` closes exactly one layer.
- Overlay panels keep the last focus target when reopened from the same trigger.

### 11.3 Keyboard

`KeyScope` (P5 lands the API in `src/shell/key-scope.ts` per D-14):

```ts
type Scope = 'global' | 'surface' | 'overlay';
registerShortcut(scope, combo, handler, { whenEditable?: boolean, description: string });
useShortcutScope(scope);        // mount/unmount precedence entry
helpEntries(): HelpEntry[];      // drives the help sheet
```

- Precedence: `overlay` > `surface` > `global`; a shortcut fires only at the highest mounted scope that matches.
- Editable suppression: global hotkeys are suppressed inside editable elements except the allowlist (`Ctrl/Cmd+Enter`, `Ctrl/Cmd+S`, `Ctrl/Cmd+K`).
- No override of browser-reserved combos (`Ctrl+W`, `Ctrl+T`, `Ctrl+L`).
- P5 completes the spec 4.8 map: `Alt+Up`/`Alt+Down` previous/next turn, `Alt+End` jump to latest, `Alt+Left`/`Alt+Right` previous/next variant on the focused message, `?` help. P2 keeps `Ctrl+K`, `Ctrl+B`, `Ctrl+Shift+B`; P3B keeps `Ctrl+J`, composer keys; P4A keeps `Ctrl+S`, `Esc`.
- The help sheet is generated from `helpEntries()` + P2/P3/P4 registrations; no hand-written list.

### 11.4 Visual and motion

- Global `prefers-reduced-motion: reduce` rule in the `ui-base` layer: no transitions/animations on windows, docks, jumps, lightbox, or caret; `scroll-behavior: auto`.
- State is never color alone: every badge carries text; focus ring 2 px accent (+2 offset), 3 px in contrast mode.
- Target sizes: 44 px for icon-only rail items, 32 px for dense list actions; no < 24 px hit areas.
- Contrast: AA for text on `--ui-bg`/`--ui-panel`/`--ui-panel-raised` in all three schemes; check the media tile overlay against the image with a scrim.

### 11.5 Testable assertions (no new dependency)

- Component tests assert roles, labels, `aria-expanded`, `aria-selected`, `aria-busy`, `aria-setsize`/`posinset`, and focus return using the runner P2 scaffolds (no new a11y dependency is introduced here).
- Axe automation is P6's Playwright harness (`@axe-core/playwright`); P5 supplies the target list: shell, party, media+lightbox, history, turn details, context, starred, chat settings, drawer mode, all three schemes.

---

## 12. State coverage matrix

| Surface | Empty | Loading | Error + retry | Stale / offline | Locked |
|---|---|---|---|---|---|
| party | "No party members yet. Add characters to this chat." + Add | skeleton rows | `ErrorBlock` with retry; roster keeps last known | "Updated 30s ago" + refresh; offline disables add/remove with reason | user row not removable; character deleted -> row shows missing persona and Edit |
| lore | "No lore attached to this chat." + Attach | skeleton rows | `ErrorBlock` + retry | attachment list stale marker + refresh | book without entries -> "No entries in this book"; attach disabled offline |
| queue | "No queued generations. Long-running work appears in the dock." | skeleton cards | `ErrorBlock` + retry | offline: jobs keep last state, stop disabled with reason | no queue-wide action unless P3B exposes it |
| notifications | "No active jobs." (P3B copy) | P3B skeleton | P3B `ErrorBlock` | P3B stale/offline | filter-empty + Clear filters |
| media | "Images generated in this chat will appear here." | reserved tiles | tile error box + Retry (regenerate) / inspector | missing/404 tile with retry+remove; offline read-only | queued/generating tiles non-interactive except Stop via job |
| history | "No turns yet." | virtualized skeleton rows | `ErrorBlock` + retry | sync gap banner + "Refresh history" | search filter-empty + Clear filters |
| turn-detail | "No turn selected." / "Turn not found." | skeleton | `ErrorBlock` + retry | `prompt.stale` badge + refresh | read-only (no delete/edit) |
| context | "No payload yet. Send a message or generate a reply." | skeleton meter + sections | `ErrorBlock` + retry | stale payload banner + refresh | read-only |
| starred | "No starred entries." | skeleton rows | `ErrorBlock` + retry | missing favorite badge + remove only | 24-item cap: add disabled + "n / 24" |
| lorebook | P4B empty states | P4B skeleton | P4B `ErrorBlock` | P4B stale | P4B |
| chat-settings | clean/dirty/saving/saved/error/validation/conflict per P4A 3.8 | header+body skeleton | footer `Alert` + Retry, stays dirty | offline: Save disabled with reason | no chat -> redirect; admin-only rows absent |
| settings | P4A | P4A | P4A | P4A | P4A |
| guided | P4B | P4B | P4B | P4B | P4B |

Cross-surface rules: every state block keeps height parity with the loaded content (P2); no state replaces a draft or in-progress text with an empty box; every error carries a copyable request id when the server returns one. Every cell renders through the P2 state kit with `data-ui-state`; each surface root carries `data-ui-surface` and `data-ui-ready` per 5.3.

---

## 13. Phases

Each phase is independently verifiable. Lit is a source reference only after D-169. The only Lit build is the optional local `build:classic` -> gitignored `classic-dev/` for comparison against a pre-cutover data copy; it is not served, tested, packaged, or promised runnable, and CI never builds it (I-32/I-42). No phase starts before P1-P4B gates close.

### Phase 1 - Registry, kind table, legacy normalization, host plumbing (base)

**Session split (2026-12-13).** P5.1 lands the kind table only: 13 definitions, the size table, instance keys, `openSurface`, the window-route resolution, and the registry invariants - the exact set the Phase 1 exit ("add a surface with one definition and one component") can be verified against. `surfaces/legacy.ts` is **not** created: RM-4 gives the legacy `?window=` map to `host/url.ts` (R2.1 landed `legacyWindowTarget` there), and a second copy would restore the kind-authority defect R2 removed. `surface-state.ts`, `commands.ts`, `intents.ts`, `invalidation.ts`, tab seeding from `defaultRailTabs()`, and the `key-scope.ts` D-14 API move to **P5.1b**, landing with Phase 2's first consumer (rail panels) so no module ships without an acceptor. `host/popouts.ts` `turn` (R-1) also lands in P5.1b with the `turn-detail` popout. Two seams P5.1 surfaced and did not patch: `WindowLayer` supplies no `popoutTarget`, so the popout host receives the instance key with no `?chat=`/`?tab=` projection and P5.1b must wire it (R-1's `turn` segment included); and `SurfaceInstance.chatId` is numeric while `host/url.ts` `isChatId` accepts alphanumeric ids, so a non-numeric chat id is rejected as `bad-scope` until P5.1b widens the instance segment.

**P5.1 landing notes (2026-12-13).** Verification: `tsc` clean; 208 files / 1861 tests; `build:react` clean with `guided-*.js` 33.05 kB and `placeholder-*.js` 0.32 kB as their own chunks; `docsgen -check` clean. Landed: the 13-row table plus the `dev` seed, `sizes.ts` as the only size table, `instances.ts`/`open.ts`, `surfaceByLegacy`, `defaultRailTabs()` derived from `defaultHost`, placeholder bodies, and the rehearsal test "phase 1 exit: one def plus one component". `validateSurface` refuses duplicate kind/alias, a `defaultHost` outside `hosts`, a transfer whose prerequisite host is absent, `route: false` with a legacy alias or a `page` host, and `transient` with a page/popout transfer.

- `transfers` keeps R1's `("left"|"right"|"page"|"popout")[]` because `windows/**` reads it (and stays frozen); 5.1's `{dock, expand}` object is superseded, with the host consistency moved into `validateSurface`.
- `dev` is registered by the dev entry, not `surfaces/index.ts`, so production `listSurfaces()` is 13 and a dev document is 14; `sizes.test.ts` covers `dev`.
- `host/url.ts` gained `lore`/`queue`/`settings` in `WINDOW_ROUTE_KINDS` (the table's exhaustive assertion required them) and `host/router.tsx` gained one branch: a `route: false` kind renders `WindowUnavailable` instead of mounting a layer, closing the `/window/guided` empty-window path.
- `jobs/job-phase-guard.test.ts` carries one scoped allowance: its ghost-field grep matched `sizes.ts`'s `queue` key.
- `mantine-contextmenu` was removed from `package.json`/`node_modules` by an unauthorized working-tree edit mid-session while `main.ts:8` still imported its stylesheet, so `build:react` failed; the package was reinstalled at `^9.9.1` and the build re-verified. `webui/package.json` and the lockfile belong to the session that owns the dependency, not to incidental phases.

**P5.1b landing notes (2026-12-13).** Verification: `tsc` clean; 210 files / 1877 tests; `build:react` exit 0 with `guided-*.js` 33.05 kB and `placeholder-*.js` 0.32 kB still their own chunks and no surface body in the entry; `docsgen -check` clean.

- The bridge lives in `surfaces/open.ts`: `openSurface` registers the instance key's `TabDef` (title from the function form with the key, `defaultHost` mapped through the existing `TAB_HOST`, `defaultSize` from the def, `render` closing over the instance) before it opens, and `adoptSurfaceTabs(tabs, extraKeys?)` reconciles the rail order, the tab hosts, and the published manager's open set. The module follows the document port (guided's `syncPort` pattern), so a reload, a window restore (`windows/window-host.tsx` calls it before `manager.restore`), and a popout document all get their defs without a second body path; defs it did not register are never pruned.
- The body loads through `def.load()` inside `render()` behind `Suspense` with a `SkeletonBlock` fallback; a rejected import is caught by the local `SurfaceBody` boundary and renders `ErrorBlock` + Retry, which builds a fresh `lazy` so the cached rejection is not replayed.
- Seeding marker: `seeded: true` beside `rails` in the one `tabs/rails` row (`shell/tabs/seed.ts`, catalog default `seeded: false`). The row already owns the rail order, `readRails` ignores keys it does not own, and a merge patch preserves the marker, so no second `prefs` row records the same fact. `seedRailTabs` answers `seeded` (both rails written), `marked` (a pre-P5.1b order: marker only, order untouched), or `skipped`. It runs in `host/host-boot.ts` after the batch read and writes nothing without a chat id, because every rail kind is chat-scoped and the marker must not be written before the tab can be keyed.
- Popout projection: `surfaces/instances.ts` `popoutTargetFor` parses the one key and yields `{kind, chatId?, turn?}`; `WindowLayer` passes it as `popoutTarget`, `popouts.ts` serializes `kind:chat[:tab][:turn<n>]` (R-1) and `windowPath` carries `?turn=`, and the child's `POPOUT_CLOSED` emitter rebuilds the same key from `?chat`/`?tab`/`?turn`. `tab` is not projected: it is a search param, not identity.
- Widened to the router's chat-id alphabet: `SurfaceInstance.chatId` is `number | string`, `parseSurfaceInstance` accepts any `isChatId` segment (raw, never rewritten) and returns `bad-scope` only for what the router rejects.

**Files**

- `app-react/src/surfaces/types.ts`, `registry.ts`, `instances.ts`, `sizes.ts`, `legacy.ts`, `surface-frame.tsx`, `surface-state.ts`, `commands.ts`, `intents.ts`, `invalidation.ts`, `open.ts`, `index.ts` (definitions with placeholder bodies only where the surface lands later: a `SkeletonBlock` body is allowed for a phase where the surface has not landed yet).
- `app-react/src/routes/window.$kind.tsx` (or the route object in P2's router module).
- Integration edits: `host/url.ts` (+ `windowPathFor`), `host/popouts.ts` (+ `turn` in `popoutKey`, R-1), `host/sync.ts` (+ `APP_INTENT`, R-16; + `DATA_CHANGED`, R-21), `host/normalize` hook (consume `legacyWindowTarget`), `shell/tabs` seeding from `defaultRailTabs()`, `shell/key-scope.ts` (D-14 API).
- Tests: `surfaces/registry.test.tsx`, `instances.test.ts`, `legacy.test.ts`, `sizes.test.ts`, `intents.test.ts`, `invalidation.test.ts`, `routes/window.test.tsx`.

**Invariants**

- 13 definitions registered; every `defaultHost` in `hosts`; every transfer has its prerequisite host; no duplicate id/alias.
- Alias map total over the 13 legacy values + `unknown`; every destination parses in P1's grammar.
- No size literal outside `sizes.ts`; `sizeFor` never falls back.
- Same instance opened twice focuses one host; opening at a new host moves, never clones.
- `route: false` surfaces are unreachable by URL.
- One popout key per instance, including the `turn` segment for `turn-detail`; the key and the route params derive from the same instance object.
- `APP_INTENT` has exactly one handler (the master); a popout never mutates stream or composer state directly.
- `DATA_CHANGED` carries a domain and ids only; a receiving window invalidates and refetches, never applies a payload.
- Every registered surface root renders `data-ui-surface`; state-kit blocks render `data-ui-state`; the ready boundary sets `data-ui-ready="surface"`. No test selects a Mantine class.

**Exit:** a reviewer can add a future surface by adding one definition and one component; the router, tabs, windows, popouts, menus, and rails pick it up with no other edits.

### Phase 2 - Rail panels: party, lore, queue, notifications mount

**Session split + contract (2026-12-13).** P5.2a is party (data + panel + badge); P5.2b is lore/queue/notifications. They run **sequentially** because both own `surfaces/index.ts` (body wiring) and `surfaces/badges.ts`, and neither may fork those. Depends on P5.1b's surface->`TabDef` bridge; a panel that cannot render in a rail is not verifiable.

**Party server contract (verified, so the client is the only gap):**

| Operation | Route | Result | Note |
|---|---|---|---|
| list | `GET /chats/{id}/party` | 200 `{party:[{id,persona,config?}]}` | read order is `ORDER BY id` |
| add | `POST /chats/{id}/party` `{persona, config?}` | **201** | server assigns the row id (`NextPartyID`, never recycled); `persona<1` or unknown character is 400 |
| edit | `PUT /chats/{id}/party/{memberID}` `{persona, config?}` | **204** | row id addressable, `0` is the user placeholder; storage upserts, so a PUT for a missing id may create rather than 404 |
| remove | `DELETE /chats/{id}/party/{memberID}` | **204** | `0` allowed |
| reorder | **absent** | - | `party(id, persona, config)` has no position column and read order is the id; section 9.1 does not ask for drag order, so none is planned |

- `config` is an opaque JSON blob the server preserves (unknown keys survive `normalizePartyConfig`); the typed shape is `{enabled?, triggers?, connection_id?, state?}` where `state` (`present`, `last_spoke_turn`) is **server-owned runtime** and must be written back unchanged, never authored by the panel.
- Mutations publish `scroll.Change{Kind: ChangeParty}` **internal to the prompt engine only**; no client-visible event exists, so the panel owns `invalidateQueries(['chat', id, 'party'])` after each write. That is the first client-side party query key (`chat/data/keys.ts` has none today).
- The client currently has **zero** party mutations; only `POST /party/generate` exists (`chat/host/actions.ts:104`).

**`surfaces/surface-state.ts` is not built in Phase 2.** No surface in 9.1-9.12 declares durable UI state: media's collapsed groups are deliberately session-memory (9.5), and the rail panels' filters are transient. Building it with no declaring surface is the no-acceptor debt this program keeps removing; it lands when a surface names a durable field and the `surfaces/<key>` row gets its first writer.

**P5.2a landing notes (2026-12-13).** Verification: `tsc` clean; 214 files / 1902 tests; `build:react` clean with `party-panel-*.js` 21.07 kB as its own chunk; `docsgen -check` clean. Landed: `surfaces/party/*` (one `['chat', id, 'party']` query shared by panel and badge, `party-config.ts` writes with panel-owned invalidation, a member dialog that writes immediately, a Combobox add picker, kebab actions), `surfaces/badges.ts` (registry + party entry), and D-17 rebinding (`shell/tabs/rebind.ts` + `TabRegistry.rekeyRailTabs`, run from `host/router.tsx` in a layout effect so the previous chat's panel is never painted). Entry grew 1.4 kB raw / 0.44 kB gzip because a rail renders its badge before any body is visited, which puts the shared query hook on the entry path - structural, not a leak.

- `config` writes start from the server-returned record and merge one leaf, so `state.last_spoke_turn`, `triggers.toggle.active`, and unknown keys round-trip untouched; the panel authors only `state.present`.
- Deliberate omissions: no reorder (no position column); the "Party settings" header action waits for Phase 5's `chat-settings` body, because an action that opens a placeholder is a dead end. The header carries refresh/filter/overflow instead.
- **Open:** 9.1's user-row persona picker is not wired (the pinned user row is read-only), and 9.1's stale/offline banner needs an offline signal that does not exist yet.

**P5.2b landing notes (2026-12-13).** Verification: `tsc` clean; 217 files / 1923 tests; `build:react` exit 0 with `lore-panel` 7.53 kB, `queue-panel` 2.42 kB, `notifications-panel` 4.33 kB, and the shared `job-actions` 11.39 kB as their own chunks; the entry contains no `job-card`/`job-feed` body module; `docsgen -check` clean. Landed: `surfaces/lore/**` reuses `useChatLorebookAttachments` for the ref set and the one full-array `PATCH { lorebook_refs }`, reads counts from the shared `["lorebook","books"]` query, previews at most five entries, and opens the `lorebook` window kind; `surfaces/queue/**` renders `selectQueued` (a new pure projection over `selectFeed` in `jobs/job-selectors.ts`) through `JobCard compact` and dispatches the existing `jobStore.cancel`/`cancelQueued` intents; `surfaces/notifications/**` mounts P3B `JobFeed` and starts no poller or stream lease; `surfaces/badges.ts` holds the lore/queue/notifications badge bodies beside party; `surfaces/chat-scope.ts` and `surfaces/job-actions.ts` are the shared numeric-scope and cancel adapters.

- `LorebookAttachments` (the presentational strip) did not fit the rail: it is a chip/attach-button strip with no entry counts or preview, so only its hook and one PATCH writer are reused.
- `JobCard compact` carries every action (Stop, Regenerate when available, Open, Dismiss, then copy-id) in the one kebab and renders no inline button row: the inline row was 150-170 px beside the body and overflowed a 220 px rail. Both renderings read one action list and keep the same `data-job-action` ids, and a wide compact host keeps the menu rather than re-introducing a breakpoint; the dock and the floating feed stage are non-compact and unchanged.
- **Open:** `shell/job-surfaces.tsx` remains the single poller/stream-lease owner but is not yet mounted by the production router; the Notifications panel deliberately reads `JobFeed` only, so the app-wide mount is still later host wiring, not a second owner. `lorebook_refs` attaches named user lorebooks (server comment and legacy picker), so the attach Combobox offers user books; 9.2's "profile + chat scope" wording overstates the attachable set. The `lorebook` instance key has no book segment, so "Open book" opens the chat-scoped books pane rather than a preselected book. P3A's "Open scrolls to the turn" seam is unavailable to a non-hosted rail body, so Notifications Open routes to the `turn-detail` window (with a target turn) or `history`. The reused attachment hook exposes no read status; the panel reads that same cache entry for loading/error and surfaces a failed read as `ErrorBlock` with retry.
- **Open (state coverage):** the queue has no error or offline cell because the job store exposes neither a transport error nor an offline signal; it keeps the last store state and leaves Stop enabled, so 12's "stop disabled with reason" is not expressible without a new signal. `JobFeed` fills its host (`width: 100%`, `minWidth: 0`) and declares no clamp, but its cards are non-compact and keep the inline action row, so a 220 px Notifications rail is the one remaining narrow-host gap (the kebab path is `compact` only); the 18-26 rem feed width lives only on the floating stage in `shell/job-surfaces.tsx`, which is the single owner of that floating appearance. P3B's feed also owns the loading/error cells through the poller rather than rendering them itself.

**Files**

- `surfaces/party/{party-panel.tsx, party-roster.tsx, party-row.tsx, party-member-dialog.tsx, member-picker.tsx, party-queries.ts}`
- `surfaces/lore/{lore-panel.tsx, attachment-row.tsx, entry-list.tsx, lore-queries.ts}`
- `surfaces/queue/{queue-panel.tsx}`
- `surfaces/notifications/{notifications-panel.tsx}` (mount + header only)
- `surfaces/badges.ts` (registry `badge` functions), `shell` rail-default wiring.
- Tests: `surfaces/party/*.test.tsx`, `surfaces/lore/*.test.tsx`, `surfaces/queue/*.test.tsx`, `surfaces/badges.test.ts`.

**Invariants**

- One roster source (snapshot or Query), never both; mutations invalidate, no optimistic clone.
- One action region per mounted mode; settings mode never writes live.
- Queue reads P3B selectors; no job record copy, no second stop path.
- Notifications is a mount, not a reimplementation.
- Badges are per window and derive from the same selectors as the panel.

**Exit:** the left rail (Party, Lore, Queue) and right rail (Notifications, Media placeholder) are usable at 220, 280, and 420 container widths with full state coverage.

**Phase 2 status: LANDED (2026-12-13).** Panels: Party (roster, member dialog writing immediately, Combobox add, kebab actions, member-only badge), Lore (attachment set over the one `lorebook_refs` writer, book counts, bounded preview, "Open lorebook"), Queue (`selectQueued` projection, `compact` `JobCard`, cancel through the P3B intent), Notifications (host frame over P3B `JobFeed`, no second poller, `selectCounts` badge). Rails seed once ever and rebind on chat switch (D-17). Width: the feed fills its host, compact cards carry every action in one kebab, so nothing in either rail exceeds its minimum. `Media` remains the placeholder this exit allows. Verification: `tsc` clean; 218 files / 1939 tests; `build:react` clean with each panel its own chunk; `docs/generated` regenerated; `docsgen -check` clean.

**Open after Phase 2** (recorded, not deferred silently):

| # | Open item | Owner when it is taken up |
|---|---|---|
| O-1 | 9.1's user-row persona picker is not wired; the pinned user row is read-only | party panel follow-up |
| O-2 | No offline/transport signal exists in the job store, so 9.1's stale/offline banner and 9.3's error/offline cells cannot be expressed | `jobs/` store |
| O-3 | `lorebook_refs` attaches **user** lorebooks only; 9.2's "profile + chat scope" overstates the attachable set | 9.2 wording or server contract |
| O-4 | The `lorebook` instance key has no book segment, so "Open book" opens the chat-scoped books pane and cannot preselect a book | instance grammar |
| O-5 | A rail-hosted Notifications "Open" cannot scroll the stream; it opens `turn-detail`/`history` instead (the P3A jump seam is master-hosted) | P3A jump seam |
| O-6 | P3B's T0 action bar is unconsumed (`usePendingBoundary`/`actionBar` never passed by `ChatStreamHost`), so Branch/Continue/Move have no affordance | P3B parity |
| O-7 | `chat-ready` performance mark is absent although P6 P-1 expects it | P6 entry gate |
| O-8 | If `JobSurfaces` is ever mounted at shell level as well as in the page, `jobs.toggleDock` registers twice and the chord toggles twice | next host-wiring phase |
| O-9 | A non-compact `JobCard` overflows a host narrower than ~260 px; no current surface does this, but a new narrow host must use `compact` | whoever adds the host |

### Phase 2c - Chat page assembly (P5-owned; the mount P3A/P3B deferred)

`/chat/<id>` renders `EmptyRoute` today, so no chat UI is reachable even though P3A and P3B landed. Every owning plan assigns this composition to P5 - `ui-chat-stream.md:290` ("A1 mounts no shell surface"), the host's own header ("no route (P5 owns the mount point)"), `ui-composer-jobs.md:638/659/761`, and `ui-editor-shell.md:471` - yet the P5 phase list never itemized it. This phase is that composition.

Two hard blockers, both here:

1. **The shell has no centre slot.** `AppShell` hardcodes its centre (`shell/app-shell.tsx:286`) and `ShellLayout` renders the route `<Outlet/>` as a *sibling* of the shell (`host/router.tsx:160-175`), so a route body cannot paint into the workspace. The shell owns its regions: it gains an optional centre slot and the layout supplies the route element into it. The `WindowLayer` stays a sibling of the shell (R2.3) and never moves inside, and the centre remains the one scroll region.
2. **No page component composes the stream and composer.** `ChatStreamHost` (`chat/host/chat-stream-host.tsx:70`) and `ChatComposer` (`chat/composer/composer.tsx:299`) are each tested in isolation and imported by no production module.

Seam decided in the page: the route/shell chat id is a **string** (`isChatId` accepts alphanumerics; `/chat/a-b` is pinned valid by `host/router.test.tsx:202-206`) while the chat stack requires a **number**. A non-numeric id renders an unavailable state in place - it never redirects and never breaks the shell.

Also composed here: `JobSurfaces` exactly once per chat (the only poller/stream-lease owner), the one `KeyScope` (shell + composer + job bindings; `composerBindings` and `jobBindings` are currently imported by nothing), and a `key={chatId}` remount because `useChatStream` keeps unkeyed stream-UI state.

**Exit.** `/chat/<id>` renders stream, composer, job surfaces, and the rails rebind on switch; exactly one poller per chat; a chat switch leaks no stream state; `/chat/a-b` shows an unavailable state and keeps its URL.

**Not this phase:** P3B's T0 action bar (`usePendingBoundary`/`actionBar` are still unconsumed by the host, so Branch/Continue/Move have no affordance) and P6's `chat-ready` mark. Both stay open below.

**P5.2c landing notes (2026-12-13).** Verification: `tsc` clean; 218 files / 1939 tests; `build:react` clean; `docsgen -check` clean. Landed: `AppShell.center?: ReactNode` (the shell owns the region, the layout supplies the route element), `ShellLayout` passing `<Outlet/>` into it for chat while the settings/library overlay branch keeps an empty centre, `chat/host/chat-page.tsx` (`/^\d{1,9}$/` numeric chat id; non-numeric renders `data-ui-state="empty"` "This chat cannot be opened" in place with the URL intact), and the page composing stream + composer + `JobSurfaces` once each, keyed by chat id.

- Bindings are registered by their **owners** through `shell/key-scope.ts` `registerBindings` (`ChatComposer` -> `composerBindings(commit)`, `JobSurfaces` -> `jobBindings(toggleDock)`), matching the settings/library page precedent; lifetime is page-scoped and the disposer unregisters on unmount. No second scope, no second listener.
- Router tests `vi.mock` the page module, so `/chat/*` cases issue no session/turn/sync/job requests; the shell-identity loop and the pinned `/chat/a-b` case stay green.
- **Entry grew 327.89 kB raw / 99.24 kB gzip** because the chat stack previously had **no production importer**: the stream, cards, markdown pipeline, composer, and jobs contributed nothing to the shipped bundle, and only the dev kitchen sink referenced them. Mounting the page is what makes the chat UI exist in production at all. `@mantine/code-highlight` arrives as new lazy chunks (63.24 kB JS + 23.94 kB CSS), not entry payload.
- Open: if `JobSurfaces` is later mounted at shell level, `jobs.toggleDock` would register twice and the chord would toggle twice - the next host-wiring phase must own exactly one mount. A chat switch deliberately drops `ChatComposer`'s local state (the draft store is per chat and safe).

### Phase 3 - Media family: panel, lightbox, inspector

**Session split (2026-12-13).** P5.3a is the facade: `src/media/{media-slides,lightbox,media-inspector,media-facade}` plus the two integration edits (P3A `chat/stream/media-block.tsx`, P3B `jobs/job-card.tsx` thumbnail), with `LightboxHost` mounted once at the app root. Its acceptor is the stream and the job card, so it is verifiable without any new surface. P5.3b is the panel: `surfaces/media/*` over an infinite `?before=&limit=100` query, turn-grouped tiles, session-memory collapsed groups, and "Open turn" - which makes `surfaces/intents.ts` (the `APP_INTENT` producer/consumer deferred since P5.1) land with its first real consumer. Data already exists: `GET /chats/{id}/images` envelope (`chat/data/wire.ts:420`), key (`chat/data/keys.ts:12`), query (`chat/data/use-chat-queries.ts:116`), and `MediaItem` (`chat/stream/media-block.tsx`); `@mantine/lightbox` is installed.

**P5.3a plan (locked 2026-12-13).** Facade only. `surfaces/**` is untouched (the `media` row keeps `loadPlaceholder`); P5.3b owns the panel and `intents.ts`. Data facts the design rests on: `ChatImage` (`chat/data/wire.ts:394-418`, the client name for the brief's `ImageView`) carries `variant_of`, all metadata, and no chat id; `getChatQueryClient()` (`chat/data/query-client.ts:21`) is the document Query singleton, so the facade reads the loaded gallery and invalidates `chatKeys.images(chatId)` with no provider and no new cache; `@mantine/lightbox` 9.9.1 is a static-store controller (`Lightbox.open({slides, startIndex})`) that needs exactly one mounted `<Lightbox.Provider/>`; the `lightbox` overlay kind and rank already exist (`shell/overlay-stack.ts:22,24-29`); `JobView`/`JobRecord` carry no image id, so `JobRecord.thumbnailUrl` (built by `chat/image.go` `imageView` as `/chats/<id>/images/<id>`) is the only job -> image link.

| # | File | Contract |
|---|---|---|
| 1 | `src/media/media-slides.ts` | `MediaSlide { id: number; src: string; alt: string; group: number; width?: number; height?: number }`; `mediaSlides(images: readonly ChatImage[]): MediaSlide[]` sorts by `(position, id)`, groups by `variant_of ?? id`, orders groups by their oldest member and keeps each group contiguous so variant arrows move inside a group; `slideIndexOf(slides, imageId): number`. Pure, no React, no fetch. |
| 2 | `src/media/lightbox.tsx` (own chunk) | `LightboxHost` renders the one `<Lightbox.Provider/>`; `openLightbox(slides, index)` calls `Lightbox.open`, `closeLightbox()` calls `Lightbox.close()`. While `opened` (via `useLightboxStore(lightboxStore)`) the host pushes one `overlayStack` entry `{kind:"lightbox", onEsc: closeLightbox}` and removes it on close, so Esc closes exactly the lightbox and the next Esc reaches the window beneath. No `zIndex` prop: the library default 400 is the band `design/z-index.ts:2-4` documents, and that file forbids further constants. The package stylesheet (`@mantine/lightbox/styles.layer.css`) is imported in this module only (the `code-block.tsx` precedent), so `main.ts` and `layers.test.ts` stay untouched. |
| 3 | `src/media/media-inspector.tsx` (own chunk) | `MediaInspectorDialog` + `openMediaInspectorDialog(image, chatId)`. Metadata rows: status, prompt, negative, focus, size (`width`x`height`), seed, steps, cfg, model, provider, anchor turn, created/updated, id (plus `error` when set). Override form feeds `POST /chats/{id}/images/{imageID}/regenerate` (edited fields only, 202) and delete uses `DELETE /chats/{id}/images/{imageID}` (204) behind a `confirm` naming the image id; both invalidate `chatKeys.images(chatId)` through `getChatQueryClient()`; no patch is persisted and the source row is untouched (server contract). Hosted by `shell/dialogs.tsx` `dialog()`/`confirm()`; no new dialog primitive. Hooks: `data-media-inspector`, `data-media-field="<name>"`, `data-media-action="regenerate|delete"`, `data-media-error`. |
| 4 | `src/media/media-facade.ts` | The only import the two integrations use: `openMediaLightbox(images: readonly ChatImage[], imageId)` (groups then opens at that image's slide index), `openMediaThumbnail(url: string \| undefined)` (parses the thumbnail URL, opens that image's variant group when the `chatKeys.images(chatId)` cache holds it, else one slide built from the URL), `openMediaInspector(image, chatId)`. It imports 2 and 3 dynamically so neither reaches the entry chunk; one `reportMediaError` seam logs a failed chunk load (P6's announcer replaces it). |
| 5 | Integration (no local viewer) | `chat/stream/media-block.tsx`: tile open -> `openMediaLightbox(items' source images, clicked id)`; a per-tile inspect action -> `openMediaInspector`. `jobs/job-card.tsx`: thumbnail click -> `openMediaThumbnail(record.thumbnailUrl)`; the card renders no viewer of its own. |

**Required wiring outside `src/media` (reported, minimal):** `MediaItem` (`chat/stream/media-block.tsx`) gains optional `image: ChatImage` and `chatId: number`; `chat/host/use-chat-stream.ts` fills both on the item it already maps (2 fields), so the stream block has the inspector metadata and chat scope without a second image read. `design/mantine-provider.tsx` mounts `<LightboxHost/>` once behind `lazy()` + `Suspense` beside `SpotlightShell`, making it document-global (master and popout), above the window layer, and out of the entry chunk. No `surfaces/**`, `windows/**`, `host/**`, `shell/job-surfaces.tsx`, or other `chat/host/**` change.

**Tests.** `media/media-slides.test.ts` (variant grouping, group-contiguous order, id -> index); `media/lightbox.test.tsx` (opens at the clicked index, `Lightbox.next` stays inside the group, Esc closes only the lightbox: `overlayStack.top()` is `lightbox` while open and a window entry beneath is never invoked); `media/media-inspector.test.tsx` (every metadata row, regenerate body, delete behind confirm, delete failure keeps the dialog with `data-media-error`); `media/media-facade.test.ts` (gallery hit -> variant group, miss -> single slide, unparseable URL -> single slide); `media-block.test.tsx` and `job-card.test.tsx` (both call the facade and render no local viewer). Selectors are `data-ui-*`/`data-media-*` only; the lightbox is asserted through `lightboxStore`/`overlayStack`, never through Mantine classes; no snapshots.

**P5.3a landing notes (2026-12-13).** Verification: `tsc` clean; 222 files / 1970 tests; `build:react` clean with `lightbox-*.js` 47.97 kB (+ 4.04 kB CSS) and `media-inspector-*.js` 6.05 kB as their own chunks; `docsgen -check` clean. The entry keeps only the dynamic specifiers (`import("./lightbox-<hash>.js")`, `import("./media-inspector-<hash>.js")`) and the lazily read `LightboxHost` property: zero `@mantine/lightbox` code, and `main.ts`'s CSS list is untouched.

- `design/dependency-manifest.test.ts` lost its `@mantine/lightbox` whitelist row. That is the gate's own rule ("has an import and a whitelist entry: remove the entry, the import owns it now") and the only edit outside the listed files; the package had no importer before this phase.
- The inspector's transient state rides a session object created by `openInspectorDialog` and read through `useSyncExternalStore`. Recorded deviation from "values live in `useState` inside the dialog body": `ModalsProvider` renders one `Modal` and swaps its content for the newest sheet, so the delete `confirm` unmounts the inspector body; without the session the typed overrides and the delete outcome (the required `data-media-error` state) were discarded on remount. The delete-failure test asserts both survivors.
- A gallery row without an asset (`url === ""`) is not a slide, so `slideIndexOf` answers -1 and the caller opens a single slide; the variant arrows never point at a blank frame. `mediaSlides` otherwise maps every given row, and the caller decides which rows are ready.
- **Recorded limitation: the job -> image link is URL-derived.** `JobView`/`JobRecord` carry no image id and there is no job-filtered images endpoint, so `openMediaThumbnail` parses `JobRecord.thumbnailUrl` (`/chats/<chat>/images/<image>`, built by `chat/image.go` `imageView`). A URL that does not parse opens one slide from itself, and a thumbnail whose chat gallery was never loaded opens single instead of grouped; grouping needs the `chatKeys.images(chatId)` cache, which only the stream (and P5.3b's panel) fill.
- `MediaBlock.onOpen` stays an embedding override; the default path goes through the facade, and a group with no source rows (kitchen sink, tests) opens one slide from the tile URL, because a `ChatImage` cannot be synthesized.
- Review correction after the implementor receipt: `use-chat-stream.ts` `imagesByTurn` now lists `chatId` in its memo deps (the two new `MediaItem` fields capture it); `tsc` and `media chat jobs shell` re-ran green.
- **Discovered drift (not P5.3a's to fix):** `design/dependency-manifest.test.ts` is live and green with R0-R4 `closed`, while `ui-integration-remediation.md` R4-D and RM-6 record the manifest gate as withdrawn. The whitelist row removed here follows the gate's implemented rule ("an import owns the package now"). Owner: the R4 ledger or the gate itself.
- Deliberate omissions: `surfaces/**` is untouched (the `media` row keeps `loadPlaceholder`), and the panel, `surfaces/intents.ts`, `invalidation.ts`, `commands.ts`, `surface-state.ts`, and the D-14 key scope stay with P5.3b. `reportMediaError` is the only failure seam (one `console.error`); P6's announcer replaces it.

**P5.3b plan (locked 2026-12-13).** Panel + landing seam. `surfaces/media/*` over one infinite images query, the `media` row's `load` swap, session-memory collapsed groups, and "Open turn" - which lands `surfaces/intents.ts` (`APP_INTENT` producer + master consumer) and the master jump target the intent needs, because neither exists (P5.3a's note called `requestJumpToTurn` "named"; in code `chat/state/stream-ui.ts:22` `pendingScroll` has no writer and no reader, and `use-stream-scroll.ts:187-211` `scrollToTurn` is unreachable outside a live `ChatStream` mount). `src/media/**` is imported, never rebuilt.

**Resolved decisions** (the three the facade phase deferred):

| # | Decision | Resolution | Why not the alternative |
|---|---|---|---|
| D-A | Images cache shape vs. paging | The one `chatKeys.images(chatId)` key (`chat/data/keys.ts:13`) becomes an **infinite** query; `chat/data/paging.ts` gains `ImagePages`/`fetchImagePage`/`nextImagePageParam`/`flattenImages`, `useChatImages` becomes `useChatImagePages`, and the two flat readers adapt (`use-chat-stream.ts:193`, `media-facade.ts:82`). **One** images key, one writer, all pages invalidated by the existing `invalidateQueries({queryKey: chatKeys.images(id)})`. Cost: a one-line cache-read adaptation inside `media-facade.ts` (a read shape, not a facade change) - the only edit in `src/media/**`, explicitly approved 2026-12-13. | A separate paged key duplicates the gallery cache the invariant forbids and leaves `openMediaThumbnail` grouping blind to panel pages; keeping the flat query cannot page (`limit` is fixed at the server default 100, `storage/image.go:127`), and two queries on one key desynchronize. Facade re-reads via `getChatQueryClient()`, so a stale-shaped cache read fails silently - hence the adaptation is mandatory, not optional. |
| D-B | How "Open turn" reaches the master stream | New `chat/state/turn-jump.ts`: memory-only one-shot `{chatId, turnKey}`, `requestTurnJump(chatId, turnKey)`, `subscribeTurnJump`, `takeTurnJump(chatId)` (returns and clears only for the matching chat). `use-chat-stream` drains it into the existing `stream-ui.pendingScroll` slot; `ChatStream` reads that slot and calls `scroll.scrollToTurn` (`chat-stream.tsx:231` already holds `ui`), then `clearPendingScroll`. A popout routes the same call through `APP_INTENT`; the master handler (D-19) validates and calls `requestTurnJump` + `window.focus()`. The panel never scrolls. | Writing `scrollTop` from a surface breaks the one-scroll-owner invariant; driving the jump through URL history duplicates routing; calling the stream store directly across documents is impossible; leaving `pendingScroll` dead means "Open turn" only works while the target stream is already mounted. |
| D-C | Collapsed-group session memory owner | New `surfaces/media/media-collapse.ts`: module-scoped `Map<chatId, Set<turnId>>` + `useSyncExternalStore`, `isCollapsed(chatId, turnId)`, `toggleGroup(chatId, turnId)`. Survives a rail/window/popout host swap inside one document, resets on reload, never persisted. No `surface-state.ts`, no `ui_state` row. | `useState` inside the panel loses the state on every re-host (the panel body unmounts on transfer); `surface-state.ts` is deferred by Phase 2's note and a session-only set would be its first - and only - non-durable occupant; persisting contradicts 9.5 ("a reload starts expanded"). |

**Data facts the panel rests on:** `GET /chats/{id}/images` takes `turn`/`before`/`limit` (`httpapi/image_routes.go:15-57`), the cursor is the **float display position** (exclusive `position < ?`, `storage/image.go:108-144`), the envelope is `{images, has_more, next_before}` (`wire.ts:420-425`), pages arrive newest-page-first with each page ascending by `(position, id)`, and the cap is 200 (default 100). Groups keyed by `anchor_turn_id` can split across pages, so the panel merges before grouping. `ChatImage` carries no chat id and no ordinal (`wire.ts:393-418`). `anchor_turn_id` is the turn opener id the stream already keys `turn:<id>` on (`project-stream.ts:89`, `use-chat-stream.ts:191-212`).

**Panel contract:**

| # | File | Contract |
|---|---|---|
| 1 | `chat/data/paging.ts` | `ImagePages = InfiniteData<ImagesWindow, number \| undefined>`; `fetchImagePage(chatId, before?)` -> `/chats/{id}/images?limit=100` plus `&before=<n>` only when defined; `nextImagePageParam(last) = last.has_more ? last.next_before : undefined`; `flattenImages(data?: ImagePages): ChatImage[]` (`pages.flatMap`, first-wins dedupe by id). Mirrors `TurnPages`/`nextTurnPageParam`. |
| 2 | `chat/data/use-chat-queries.ts` | `useChatImages` -> `useChatImagePages`, `useInfiniteQuery` on the same `chatKeys.images(chatId)`, `initialPageParam: undefined`, `getNextPageParam: nextImagePageParam`. No second images key. |
| 3 | `surfaces/media/media-queries.ts` | `useMediaGallery(chatId)` wraps 2. `mediaGroups(images, ordinals)`: group by `anchor_turn_id` (missing -> bucket `0`), tiles inside a group ordered `(position, id)` ascending, groups ordered by their **max** `position` descending (newest turn first, matching page direction so "Load older" appends at the bottom). `variantCount(images)` counts each `variant_of ?? id` family over the loaded rows. Pure, no fetch, no component. |
| 4 | `surfaces/media/media-turn-group.tsx` | Root `data-ui-media-group={turnId}`, header with `Turn {ordinal}` (or `Earlier turn` when the turn is not in the loaded turn pages), the group count, a collapse toggle (`aria-expanded`, `data-ui-media-collapse`), and "Open turn" (`data-ui-media-open-turn`). Body is the grid `data-ui-media-grid`. |
| 5 | `surfaces/media/media-tile.tsx` | Aspect frame from `width`/`height` (1:1 fallback, per 9.5) + `Image` (`loading="lazy"`, `objectFit:"cover"`), so no layout shift. Status overlay for `queued`/`generating`/`error`/`cancelled` (`data-ui-media-status={status}`); variant badge when the family has >1 loaded row. Ready tile -> `openMediaLightbox(rows, image.id)`; inspect action on every status -> `openMediaInspector(image, chatId)` (regenerate/delete already live in the inspector). Non-ready tiles open no viewer. No local image viewer, no scroll, no mutation. |
| 6 | `surfaces/media/media-collapse.ts` | D-C store; `data-ui-media-collapsed` on the group body when collapsed. |
| 7 | `surfaces/media/media-panel.tsx` | Default export `ReactElement`, `SurfaceProps`. `numericChatOf(windowKey, "media")` (`chat-scope.ts:28-31`); null chat -> header + `EmptyStateBlock` "No chat selected". Root `data-ui-surface="media"` + `data-ui-ready` on first frame; `RailPanelHeader`/`RailPanelBody` chrome verbatim from party (the rail body is the only scroll owner); count = loaded rows, `onRefresh` -> `refetch`. States: `SkeletonBlock variant="media"` (first consumer), `ErrorBlock` + retry with no data, non-blocking error above stale data, `EmptyStateBlock` "Images generated in this chat will appear here."; content = groups + a `Button` "Load older images" (`data-ui-media-older`) rendered when `hasNextPage`, disabled while `isFetchingNextPage` (mirrors history's `fetchNextPage` affordance; no IntersectionObserver - one scroll owner, no happy-dom stub). `MEDIA_CSS` + idempotent `ensureMediaCss()` (the `COLLECTION_CSS` pattern) sets `container-type:inline-size` on the root and `repeat(auto-fill,minmax(140px,1fr))` on the grid, `minmax(110px,1fr)` below 480 container px. |
| 8 | `surfaces/index.ts:89-101` | `const loadMedia = () => import("./media/media-panel")` and `load: loadMedia`; update the module header comment's body list. Nothing else in the row changes (`sizeFor("media")` = 720x520, rail-right, popout, legacy alias already correct). |
| 9 | `chat/stream/project-stream.ts` | Export `turnOrdinals(rows: readonly ChatTurn[]): Map<number, number>` built from the **same** `dedupeRows`/`isSystemRow`/`buildItems` path `projectStream` uses, indexed the way it indexes `TurnItem.ordinal` (orphan included). One ordinal rule, no second sort. The panel calls it with `turnPages.data.pages.flatMap(p => p.turns)`. |
| 10 | `chat/state/turn-jump.ts` | D-B one-shot target; memory only, no persist, no fetch. `requestTurnJump` overwrites (latest wins), `takeTurnJump` clears only on chat match. |
| 11 | `chat/host/use-chat-stream.ts` | Drain 10 into `ui.setPendingScroll({turnKey, highlightUntil: Date.now()})` (the scroll hook owns the real highlight timer); `images.data?.images` -> `flattenImages(images.data)` at `:193`, sort unchanged. |
| 12 | `chat/stream/chat-stream.tsx` | Read `pendingScroll` from the `ui` it already resolves (`:231`); an effect calls `scroll.scrollToTurn(target.turnKey)` then `ui.clearPendingScroll()`. |
| 13 | `host/sync.ts` | Add `APP_INTENT` to `HostMessage`, `isHostMessage` (require `intent` in `jump\|insert\|focus`, `string` `sourceId`, `uiId`), and `publishIntent(intent)` next to the other publishers. Sender echo and foreign `uiId` filtering already exist (`:146-151`). |
| 14 | `surfaces/intents.ts` | `sendIntent(intent)`, `installIntentHandler(sync): () => void` (binds the transport for producers, subscribes only in the master via `windowKindFromPath(url.pathname, uiId) === null`, `host/url.ts:229-241`), `isMasterDocument()`, and `openTurn(chatId, turnId)` = master -> `requestTurnJump(chatId, \`turn:${turnId}\`)`, popout -> `sendIntent({intent:"jump", ...})`. Handler validation: `isChatId(String(chatId))`, positive safe int via `numericChatId`, `parseTurnKey`, and the master's own active chat must match - otherwise drop silently (the popout keeps Copy, D-19). On success `requestTurnJump` + `window.focus()`. Idempotent, ids only. |
| 15 | `host/router.tsx` `RootLayout` | One effect calls `installIntentHandler(host.sync)` and disposes on unmount; `RootLayout` runs in both documents, so the producer binds everywhere while only the master subscribes (no effect-ordering dependency on `ShellLayout`). |

**Files (P5.3b):** `chat/data/{paging.ts, use-chat-queries.ts}`, `chat/host/use-chat-stream.ts`, `chat/state/turn-jump.ts`, `chat/stream/{chat-stream.tsx, project-stream.ts}`, `host/sync.ts`, `host/router.tsx`, `surfaces/index.ts`, `surfaces/intents.ts`, `surfaces/media/{media-panel.tsx, media-turn-group.tsx, media-tile.tsx, media-queries.ts, media-collapse.ts}`, plus the one-line `media-facade.ts` cache read (D-A).

**Tests.** `chat/data/paging.test.ts` (cursor only when defined, flatten dedupe, termination); `surfaces/media/media-queries.test.ts` (group split across pages merges, newest-turn-first order, unanchored bucket, variant counts); `surfaces/media/media-panel.test.tsx` (loading/empty/error/content, `data-ui-ready`, group labels incl. `Earlier turn`, Load older appends once and disables while fetching, collapse survives remount, tile -> `openMediaLightbox` with the loaded rows, inspect on an error tile, no local viewer, `data-ui-surface`/`data-ui-state` only); `surfaces/media/media-collapse.test.ts`; `chat/stream/project-stream.test.ts` (`turnOrdinals` equals `projectStream` ordinals, orphan case); `chat/state/turn-jump.test.ts` (one-shot, chat mismatch retained, latest-wins); `chat/stream/chat-stream.test.tsx` (a pending target scrolls once and clears); `host/sync.test.ts` (APP_INTENT accepted, malformed rejected, echo dropped); `surfaces/intents.test.ts` (master calls the jump target + focuses, popout publishes, wrong-chat/unknown-chat/malformed-turn dropped, dispose stops delivery); `media/media-facade.test.ts` (seed an `ImagePages` cache instead of a flat window). Selectors `data-ui-*`; no snapshots.

**Verification.** `cmd /c npm run test:react -- src/surfaces/media src/chat/state src/chat/stream src/chat/host src/host src/media`; then `cmd /c npm run test:react`; `cmd /c npm run build:react` (tsc + build: the panel must be its own async chunk behind `load()`, entry unchanged); docsgen `-check` as in P5.3a. `sizes.test.ts:42-71` scans `src/surfaces/**` for numeric `width:`/`height:` style literals - the new panel/tile must use CSS vars, `%`, `calc`, or JSX props instead.

**Invariants (P5.3b).**

- One images key (`chatKeys.images`) holds the infinite pages; no second gallery cache, no flat duplicate.
- The panel never scrolls the stream and never mutates a turn: "Open turn" only requests a target; `ChatStream`/`use-stream-scroll` remains the only `scrollTop` writer.
- One ordinal rule: group labels come from `turnOrdinals`, never a locally re-derived sort.
- Collapsed groups are memory-only, per document, per chat; a reload starts expanded.
- `APP_INTENT` has exactly one handler (the master), is ids-only and idempotent, and drops a foreign chat.
- `src/media/**` stays the only viewer; the panel imports the facade and adds no second lightbox/inspector path.

**Recorded limitations (not silently dropped).**

- Image rows carry no job id and there is no job-filtered images endpoint, so a `queued`/`generating` tile renders status only - the state-matrix cell's "Stop via job" is satisfied by the job dock/Notifications, not the panel.
- No image SSE and no `image_done` invalidation exists (`use-chat-feed`/sync invalidate turns, not images), so a completed generation reaches the panel through `refetchOnWindowFocus` or the header Refresh, exactly as it reaches P3A's inline block today. Owner: the images invalidation work (P5.3a notes left `invalidation.ts` to P5.3b; this phase records it rather than inventing a job-kind heuristic).
- A gallery group whose turn is older than the loaded turn pages is labelled `Earlier turn`; "Open turn" still pages it in or reports `Turn not loaded`.
- `commands.ts` and `surface-state.ts` stay unbuilt: P5.3b has no command row and no durable surface field.

**P5.3b landing notes (2026-12-13).** Verification: scoped `src/surfaces/media` 3 files / 23 tests; full `test:react` 227 files / 2018 tests; `build:react` tsc clean with `media-panel-*.js` 7.87 kB as its own chunk and the entry holding only the dynamic specifier; docsgen `go run ./cmd/docsgen -root .. -check` prints `docs: up to date` + curated checks (`scripts/docs.ps1` is execution-policy blocked here, so the scripted step was run directly). Foundation receipt: 330 scoped tests, tsc/vite clean.

- Tile props are `{image, variantCount, onOpen, onInspect}` - no `chatId`: the panel binds both callbacks and `noUnusedParameters` rejects an unused prop. `MediaTurnGroup` likewise takes `onOpen`/`onInspect` rather than the loaded rows, so the group has one path to the facade's list and no second grouping.
- `variantCounts(images)` returns the per-id family size (the badge's own count); a single `variantCount` scalar cannot serve every tile.
- Collapse replaces the `Set` per toggle instead of mutating it: an in-place mutation keeps the snapshot reference and `useSyncExternalStore` bails out. `resetCollapsed` exists for tests only.
- Unanchored rows (no `anchor_turn_id`) render under `No turn` with no "Open turn"; 9.5 names only `Turn n`/`Earlier turn`.
- `[data-ui-media-grid][hidden] { display:none }` is required because the author `display:grid` beats the UA `[hidden]` rule.
- **Recorded gap:** a group whose turn is older than the loaded turn pages calls `openTurn` -> `requestTurnJump`, and `ChatStream` reports the existing "Turn not loaded" notice; nothing pages turns for a jump yet (`chat/data/paging.ts` `createTurnPager` is the seam, unwired from `ChatStreamHost`). Owner: the reader phases that wire a real jump loader. **Corrected 2026-12-13 (P5.4a discovery):** the pager is wired (`chat-stream-host.tsx:154,176` -> `use-chat-stream.ts:328-343` -> `paging.ts:165-234`); the standing gap was a missing end-to-end test, not a missing wire. Closed in P5.4a's `lifecycle-flows` case.

**Files**

- `src/media/{lightbox.tsx, media-slides.ts, media-inspector.tsx, media-facade.ts}`
- `surfaces/media/{media-panel.tsx, media-turn-group.tsx, media-tile.tsx, media-queries.ts}`
- Integration edits: P3A `media-block.tsx` calls `openMediaLightbox` + `MediaInspectorDialog`; P3B `job-card` thumbnail calls `openMediaLightbox` (no local viewer). **P5.3a supersedes these names:** both integration sites import only `src/media/media-facade.ts` (`openMediaLightbox(images, imageId)`, `openMediaThumbnail(url)`, `openMediaInspector(image, chatId)`); the inspector dialog is reached through the facade.
- Tests: `media/*.test.tsx`, `surfaces/media/*.test.tsx`.

**Invariants**

- One fullscreen viewer; `LightboxHost` mounted once; slides built from `ImageView[]` (`ChatImage` client-side, `chat/data/wire.ts:394`; P5.3a).
- Reserved aspect ratio on every tile/block; no layout shift when an image loads.
- Inspector does not persist overrides; regenerate creates a variant; delete confirms with the image id.
- Panel is read-only for turn mutations; it deep-links "Open turn" instead.
- Paging uses the `before` cursor; no duplicate image cache key beside P3A's stream rows.

**Exit:** every spec 3.9 state is reachable; lightbox opens from panel, inline media, and job thumbnail; no nested scroll.

### Phase 4 - Chat readers: history, turn details, context, starred

**Session split (2026-12-13).** 4a is history + turn details; 4b is context + starred. They do **not** run on one worktree: the file intersection is real (see the 4b verdict at the end of the 4a block). 4a owns both `surfaces/index.ts` row swaps and `surfaces/surface-frame.tsx`; 4b reports its two rows and its frame usage instead of editing them, and only runs in parallel from its own worktree with a named merge step.

**P5.4a plan (locked 2026-12-13).** Scope: `surface-frame.tsx` (the two bodies' shared chrome), the history browser, the turn-detail inspector, and the one read seam turn-detail needs. No server change.

**Corrections to upstream records (verified against the working tree, 2026-12-13).**

| # | Record | Verified fact | Consequence |
|---|---|---|---|
| C-1 | P5.3b note: "`createTurnPager` ... unwired from `ChatStreamHost`" | **False.** Wired: `chat-stream-host.tsx:154,176` -> `use-chat-stream.ts:328-343` -> `paging.ts:165-234`; `requestTurn` accepts, then `showNotice("Turn not loaded")` only when the pager resolves `false` (`use-chat-stream.ts:335-338`); `scrollToTurn` retries through `pendingTurnRef` on `handleGrowth` (`use-stream-scroll.ts:187-211`, `chat-stream.tsx:300-302`) | 4a **verifies and tests** the chain; it does not re-wire it. The real gap is a missing end-to-end test (`paging.test.ts:62-116` asserts cache shape only). |
| C-2 | Section 5.1/5.2: `SurfaceDef.render`, `surfaces/surface-frame.tsx` exists, frame owns Suspense + error boundary | `SurfaceDef` has no `render`; a body is `ComponentType<SurfaceProps>` receiving **only** `{windowKey, kind}` (`types.ts:61-64,107`; `open.ts:95-110`). `surface-frame.tsx` does not exist. `open.ts` already supplies the body's `Suspense` + `SkeletonBlock` fallback and its own `ErrorBlock` + Retry boundary (`open.ts:95-110,157-204`) | Bodies resolve chat/turn from `parseSurfaceInstance(windowKey)`. `SurfaceFrame` is created in 4a and adds **no** second Suspense/error boundary. |
| C-3 | Section 8.1: `/window/<kind>` validates `?chat`/`?turn` | The route declares **no `validateSearch`** (`router.tsx:267-271`); `?turn=` is consumed only by the popout-closed key rebuild (`host-boot.ts:231-244`) and `windowPath` (`url.ts:28-40`). The rendered instance comes from the shared `windows/registry` open set (`window-host.tsx:215-217`) | Turn identity is the instance key `#turn:<n>`, never `location.search`. A body that read the URL would work in a popout and break in-app. |
| C-4 | Section 9.7/instance grammar: `#turn:<n>` = a turn | It is a **`ChatTurn` row id**: every legacy producer passes `turn.id` (`chat-turn-row.ts:104`, `history-browser.ts:429`, `last-reply-views.ts:54`), and `GET /chats/{id}/turns/{turnID}` returns one row (`turn_routes.go:145-159`, bare `ChatTurn` body; legacy `api.chats.turn`) | Turn detail fetches its row directly. "Open in stream" must translate row -> owning **opener**, because the pager only resolves boundary rows (`paging.ts:172-178`). |
| C-5 | Section 9.6: virtualize above 50 rows; header "N of M turns" | Code's stream threshold is 60 (`SEALED_VIRTUALIZE_THRESHOLD`, `project-stream.ts:21`); no total-turn count endpoint exists | History owns `HISTORY_VIRTUALIZE_THRESHOLD = 50`. "N of M" is matches over **loaded** rows. |

**Resolved decisions.**

| # | Decision | Resolution | Why not the alternative |
|---|---|---|---|
| D-4a-1 | History's row source | `projectStream` over one literal sealed `ProjectionInput` built from `pages.flatMap(p => p.turns)` (`annotation:null`, `anchorId:null`, `placeholders:[]`), rows from items of kind `turn|greeting`, ordinal from `item.ordinal`. Ordering is `dedupeRows`' global `position` sort (`project-stream.ts:55-57`), so appended pages land in the right place. `Live` badge = `sync.current_turn.anchor_id` (`wire.ts:117-123`). No overlay store, no `useChatStream`, no SSE lease. | `useChatStream` mounts SSE and the job feed in a reader; `useChatOverlay` starts the stream lease (`use-chat-queries.ts:191-215`). An in-flight tail has no committed id to key a row on, and history must not render streaming state. |
| D-4a-2 | Filters | Search-mode only: `role`/`origin`/`member` are sent to `GET /search`. The index is the stream's **unfiltered** `chatKeys.turns` infinite query. | Legacy browse filters (`history-browser.ts:258-264,273-277`) need a second filtered turns read, i.e. a second cache key over the same rows - the one-cache rule this phase inherits from P3A. Recorded as a deliberate parity delta, not an omission. |
| D-4a-3 | Search hit -> turn key | `role:"user"` hit resolves to `turn:<turn_id>` directly; any other hit resolves to the nearest preceding `isBoundaryRow` row by `position` among the surface's own pages, paging with `fetchNextPage()` while `hasNextPage` and none exists; exhausted -> "Turn not loaded" notice. | `createTurnPager` needs a boundary id, which a non-user hit does not carry (`SearchHit` has only the matched row id). A new `?focus=` read would add a second turn window. |
| D-4a-4 | Turn detail's data read | New `chatKeys.turn(id, turnId)` + `fetchTurn` -> `GET /chats/{id}/turns/{turnID}` + `useChatTurn`. One row, one key, dormant until the window opens. | Reading the pages or the sync snapshot fails exactly where the reader is opened from a notification for an old turn (`notifications-panel.tsx:53`) and in a popout with no stream. The endpoint already exists. |
| D-4a-5 | "Open in stream" from turn detail | Boundary row -> `openTurn(chatId, row.id)`. Non-boundary -> find the item whose `tail` contains the row id in the same `chatKeys.turns` pages and use `item.opener.id`. Unresolved -> the action renders disabled with "Turn not loaded in the stream". | Passing a tail row id to `openTurn` can never resolve (`hasTurn` requires `isBoundaryRow`), and silently doing nothing is a dead control. Deriving the owner from `parent_id` is wrong (branch parent, not turn opener). |
| D-4a-6 | Virtualizer | Widen `useSealedVirtualizer`'s `items` to `readonly {key: string}[]`; stream call sites pass `TurnItem[]` unchanged. History supplies its own threshold (50) and row estimate. | `virtualizer.ts` is documented as the only virtualizer in the app, and the plan bans a second one. |
| D-4a-7 | Durable state | None. Query text, filters, and scroll are session state; no `surfaces/history` row, so `surface-state.ts` stays unbuilt (Phase 2's no-acceptor rule). `prefs.historyCloseOnJump` is deferred: no catalog row exists (`ui-state-catalog.ts:64-67`) and the 9.6 default ("keep") ships. | D-16's surface row holds selection/filters/search/collapse, not preferences; a session-only toggle that resets on reopen is worse than no toggle. |
| D-4a-8 | Turn-detail section set | Legacy's six capabilities + a row overview: Overview, Original, Compressed, Summary, Thinking, Prompt metadata, Raw JSON, Request. 9.7's "System rows" and "Lore/context counts" are **payload-scope** (they live in `GET /chats/{id}/context`) and move to 4b; 4a renders no "Inspect context" link (a link to a placeholder body is a dead end). "edited" does not exist on `ChatTurn`; `meta.prompt.stale` is the only edited signal. | A per-row lore/system count has no source: `ChatTurn` carries `meta.prompt` and no activation list, and system rows are sibling transcript rows, not children of the inspected row. |

**Contract.**

| # | File | Contract |
|---|---|---|
| 1 | `surfaces/surface-frame.tsx` (new) | `SurfaceFrame({ surface, icon?, title?, meta?, search?, actions?, footer?, bodyRef?, children })`. Renders a header row (icon, optional title, `meta` count slot, `search` slot, `actions`), a body that is the only scroll owner (`min-height:0; overflow:auto`) carrying `bodyRef`, and an optional footer. Root carries `data-ui-surface={surface}`; `data-ui-ready="surface"` is set by the body after its first content frame (the `media-panel` precedent), never by the frame. **No** Suspense or error boundary (C-2). `title` is omitted by both 4a bodies because window chrome draws it. |
| 2 | `chat/data/keys.ts` | `turn: (id: number, turnId: number) => ["chat", id, "turn", turnId]`. |
| 3 | `chat/data/paging.ts` | `fetchTurn(chatId, turnId): Promise<ChatTurn>` -> `GET /chats/${id}/turns/${turnId}` (bare row, no envelope). Export `isBoundaryRow` (currently module-private, `:33-35`) for the detail's opener lookup. |
| 4 | `chat/data/use-chat-queries.ts` | `useChatTurn(chatId: number \| null, turnId: number \| null)`: `enabled` only when both are positive; no polling, no focus refetch. |
| 5 | `chat/data/wire.ts` | `SearchHit` / `SearchResponse` matching `storage/search.go:39-49`: `turn_id`, `role`, `member?`, `origin?`, `position`, `created_at`, `score`, `snippet`, `highlights?`, `chat_id`, `chat_name`, `owner`; envelope `{hits, chats_searched, truncated}`. |
| 6 | `chat/data/search.ts` (new) | `fetchChatSearch(chatId, {q, role?, origin?, member?, limit, offset})` -> `GET /search?scope=chat&chat=<id>` plus only defined params; `SEARCH_PAGE_SIZE = 20`. Never called with an empty `q`. |
| 7 | `chat/stream/virtualizer.ts` | `items: readonly {key: string}[]` (D-4a-6). No rename, no behavior change, no new constant. |
| 8 | `surfaces/history/history-rows.ts` (new, pure) | `historyRows(items: readonly TurnItem[], liveAnchorId: number \| undefined, imageCounts: ReadonlyMap<number, number>): HistoryRow[]`. `HistoryRow {turnKey, openerId, ordinal, preview, tail:{universe,partyCount,followup}, live, stale, tokens?, imageCount, ts}`; `preview` = first line of `opener.text`, capped; `tokens` = sum of tail `meta.prompt.total_tokens`; `stale` = any tail row stale; `live` = `openerId === liveAnchorId`; `kind:"orphan"` items are excluded from rows but their ordinals still shift later rows (the projection already did that). No sort. |
| 9 | `surfaces/history/history-browser.tsx` | Default export `SurfaceProps`. `numericChatOf(windowKey, "history")`; null -> frame + `EmptyStateBlock` "No chat selected." Owns `useChatTurnPages`, `useChatSync`, `useChatImagePages` + `flattenImages` (same `chatKeys.images`, the media-panel precedent; a failed image read removes the badge, never the index). Header: focused `TextInput` (`data-ui-history-search`), search-mode filter menu, "N of M" meta, Refresh. Body: `TurnIndex`; footer "Load older" (`data-ui-history-older`) when `hasNextPage`, disabled while `isFetchingNextPage`. States: `SkeletonBlock variant="rows"`, `ErrorBlock` + retry, "No turns yet.", search-empty "No matches for '<q>'." + Clear filters. |
| 10 | `surfaces/history/turn-index.tsx` | Exports the one list used by both modes: `IndexList({rows, estimate, threshold, label})` where `rows: {key: string; node: ReactNode; ariaLabel?: string}[]`; it calls `useSealedVirtualizer` with `getScrollElement` bound to the frame's `bodyRef`, `HISTORY_VIRTUALIZE_THRESHOLD = 50`, and a row estimate, and renders a plain list when the hook returns `null`. Turn rows: ordinal, preview, tail chips (Universe / Party n / Follow-up), badges (`Live`, stale, image count, tokens), time; `aria-setsize={rows.length}` / `aria-posinset`; `data-ui-history-turn="<openerId>"`. Click = jump; secondary action `data-ui-history-detail` = open `turn-detail` for the same opener id. |
| 11 | `surfaces/history/history-search.tsx` | 300 ms debounce over `fetchChatSearch`; hits render through the same `IndexList` so results replace the index in place (the index returns on clear); hit row shows owner, role, origin, snippet with `highlights` (rune ranges) and time; `data-ui-history-hit`; "Load more" while more hits and the server's `offset` cap allows. An unloaded-owner hit pages the turn query (D-4a-3) then jumps; if the surface is a popout the jump is `openTurn`'s `APP_INTENT` branch. |
| 12 | `surfaces/history/jump.ts` | `resolveHitTurnKey(items|pages, hit): number \| null` implementing D-4a-3, and `jumpToTurn(chatId, openerId)` = `openTurn(chatId, openerId)` (never a direct scroll, never a route push). |
| 13 | `surfaces/turn-detail/turn-detail.tsx` | Default export `SurfaceProps`. `parseSurfaceInstance(windowKey)` -> `numericChatId(chatId)`, `turnId`. No turn -> `EmptyStateBlock` "No turn selected."; no numeric chat -> "No chat selected."; `useChatTurn`; header meta (owner/role/origin/time, stale badge) + actions Copy id, Copy raw, "Open in stream", Refresh (Mantine `CopyButton`; no new dependency). Sections render from the fetched row; `data-ui-turn-*` hooks on every section and action. |
| 14 | `surfaces/turn-detail/overview.tsx` | Stat grid: id, role, origin, member/owner, position, time, prompt/completion/total tokens, model, connection, `meta.job_id`, token source, stale. `summary` and `compressed` render only when the server set them, each with the legacy "not compressed"/"no summary" reasons. |
| 15 | `surfaces/turn-detail/prompt-section.tsx` | The legacy `renderPrompt` payload as structured rows (cache read/created + ratio, time to generate, first token, generated/finished, model/connection, source, job) plus Original/Compressed/Summary/Thinking bodies. Collapsed by default except Original. |
| 16 | `surfaces/turn-detail/raw-json.tsx` | Lazy chunk: `JsonViewer` over the row JSON; when `meta.prompt.request` exists, a second "Request" block with the exact body, plus the truncation (`request_truncated`/`request_bytes`) and "storage off" notices from legacy `renderPayload`. Dynamic import + package stylesheet inside this module only (`code-block.tsx:58-95` precedent). |
| 17 | `surfaces/index.ts` | `history` and `turn-detail` rows: `load: () => import("./history/history-browser")` / `("./turn-detail/turn-detail")`. No other field changes (sizes, hosts, instance rule, legacy alias are already correct). |
| 18 | `chat/host/jump-pager.test.tsx` (new, test-only) | New case: `/chats/1/turns` returns a newest page with `has_more:true` and the target only on `?before=<cursor>`; jump via `requestTurnJump`; assert the appended row mounts. Keep the turn count below the virtualization threshold so the DOM path is used (happy-dom has no layout for `scrollToIndex`). |

**Implementation order (one phase, three steps).** (1) `surface-frame.tsx` + `chat/data` seams (keys, `fetchTurn`, `useChatTurn`, search wire/fetch, `isBoundaryRow` export, virtualizer widening) with their unit tests. (2) History: rows, index, search, jump, the two row swaps it does not own yet - history's `load`. (3) Turn detail: body, overview, prompt, raw JSON, the `turn-detail` `load`. Both rows swap in this phase; a half-swapped registry is not a landing state.

**Tests.** `surfaces/history/history-rows.test.ts` (ordinal parity with `projectStream`, preview first line, tail chips from `meta.slot`, live by anchor, stale/tokens, orphan excluded, empty pages); `surfaces/history/jump.test.ts` (user hit direct; assistant hit nearest preceding boundary; hit older than loaded pages resolves only after the page loads; exhaustion -> null); `surfaces/history/history-browser.test.tsx` (loading/empty/error/content, `data-ui-ready`, chat missing, search focused on open, search replaces rows and clear restores the index, filters reach `/search` only, "N of M", Load older appends once, virtualization off at 50 / on at 51 with `aria-setsize`, jump calls `openTurn` with the opener id, detail action opens `turn-detail` with the same id, popout path publishes `APP_INTENT`); `surfaces/turn-detail/turn-detail.test.tsx` (fetch by id, every section field, compressed-absent copy, stale badge, request block + truncation copy, raw JSON lazily imported, no-turn and no-chat empties, 404 -> "Turn not found.", other error -> `ErrorBlock` + retry, boundary-row Open in stream, tail-row owner resolution, unresolved disabled reason, Refresh refetches); `chat/host/jump-pager.test.tsx` (the C-1 chain); `chat/data/paging.test.ts` (+`fetchTurn` path, `isBoundaryRow`); `chat/stream/virtualizer.test.ts` (widened item type, unchanged stream behavior). Selectors only `data-ui-*`; no snapshots.

**Verification.** From `webui/`: `cmd /c npx tsc -p app-react --noEmit`; `cmd /c npm run test:react -- src/surfaces/history src/surfaces/turn-detail src/chat/data src/chat/stream src/chat/host src/surfaces`; then `cmd /c npm run test:react`; `cmd /c npm run build:react` (`history-*` and `turn-detail-*` must be their own async chunks and the JSON viewer its own; entry unchanged apart from the two row swaps); `go run ../server/cmd/docsgen -root .. -check` (or `scripts/docs.ps1`). `sizes.test.ts:42-71` scans `src/surfaces/**` for numeric `width:`/`height:` literals - the frame, rows, and detail sections use CSS vars, `%`, `calc`, or JSX props.

**Invariants (P5.4a).**

- One turn source: `chatKeys.turns` infinite pages, read through `projectStream`; history issues no independent turn fetch and no filtered turns request.
- One ordinal rule: `TurnItem.ordinal`; no local sort, no second index.
- History never scrolls the stream and never pushes a route; every jump is `openTurn` (master `requestTurnJump`, popout `APP_INTENT`).
- A search hit resolves through the nearest preceding boundary row; a non-boundary id is never passed to `openTurn`.
- Turn detail is read-only: one `GET /chats/{id}/turns/{turnID}`, no PATCH/DELETE, no compression write, no context fetch.
- Turn identity is the instance key `#turn:<rowId>`; no body reads `location.search`.
- One virtualizer; one `SurfaceFrame`; one search API seam; no second picker/dialog/scroll container.
- No size literals in `src/surfaces/**`; state blocks keep height parity.

**Recorded limitations (not silently dropped).**

- Legacy browse filters (`role`/`member`/`origin` over turns) are dropped; filters exist in search mode only (D-4a-2).
- `prefs.historyCloseOnJump` is deferred; a jump keeps the window open (9.6's default).
- Turn detail shows no per-row lore/context counts and no payload system rows; both are 4b's context inspector (D-4a-8).
- History indexes persisted turns only; the in-flight tail has no committed id and is not a row, and only the `Live` badge marks the current turn.
- The image-count badge counts loaded image pages; a failed or unloaded gallery removes the badge rather than failing the index.
- "N of M turns" counts loaded rows; no total-turn count endpoint exists (C-5).
- A deep stream jump walks turn pages sequentially (`createTurnPager`, no cap, bounded by `has_more`); the legacy `?focus=` window would be O(1) but cannot be appended to the infinite cursor chain. Not changed here; C-1's chain is now tested.
- `surface-state.ts` stays unbuilt; history/turn-detail persist nothing.
- `/window/turn-detail` without `turn` renders "No turn selected." rather than a redirect (section 7).

**P5.4a landing notes (2026-12-13).** Verification: `tsc` clean; scoped `src/surfaces/history src/surfaces/turn-detail src/chat/data src/chat/stream src/chat/host/jump-pager` 36 files / 287 tests; full `test:react` 237 files / 2090 tests; `build:react` exit 0 with `history-browser` 14.74 kB, `turn-detail` 14.76 kB, `surface-frame` 1.37 kB, and the `@mantine/code-highlight` `esm` chunk 63.23 kB as their own chunks (no reader body in the entry); docsgen `docs: up to date` plus the curated checks. Landed: `surfaces/surface-frame.tsx`, `chatKeys.turn`/`chatKeys.search`, `fetchTurn`, `useChatTurn`, `SearchHit`/`SearchResponse` + `fetchChatSearch`/`MAX_SEARCH_OFFSET`, the `useSealedVirtualizer` item widening, `surfaces/history/**`, `surfaces/turn-detail/**`, both registry row swaps, and the C-1 chain test.

- `isBoundaryRow` was already exported (`paging.ts:42`); the "export it" contract row was a no-op.
- The history implementor read `total_tokens` structurally because the projection's `TurnPromptMeta` named only `stale`; the merge widened `TurnPromptMeta` with `total_tokens?` instead (the rows are the wire objects at runtime, so the field is present) and dropped the cast.
- Search ownership tightened at the merge: the query key is `chatKeys.search(id)` plus term/filters/token, and `MAX_SEARCH_OFFSET = 500` moved into `chat/data/search.ts` beside `SEARCH_PAGE_SIZE` because it is a server cap (`search_routes.go`), not a surface constant.
- Contract row 18 landed as `chat/host/jump-pager.test.tsx` (2 cases: the off-window target paged through `?before=` and centered with no notice; an already-loaded target answering from cache with zero cursor requests).
- `ProjectionInput.structureRev` is required, so both readers pass `0`; it only keys `createProjectionCache` and the readers call `projectStream` directly.
- Turn detail distinguishes 404 through `ApiError.status` (`api/http.ts` keeps the status), rendering "Turn not found." rather than `ErrorBlock`.
- Reader tests import `../index` before parsing an instance key: `surfaces/index.ts` is the only `registerSurface` caller, so an unseeded registry rejects the key.
- The history virtualization test stubs `clientHeight`/`scrollTop`/`offsetHeight`; happy-dom has no layout, and the virtualizer caches a zero measure for a zero-height scroller.
- Entry is 1869.30 kB raw / 571.98 kB gzip with the pre-existing >500 kB warning; 4a adds no body to it (every new module is behind `load()` or a lazy `import()`).
- **Open:** nothing invalidates `chatKeys.search` after a turn edit (the P3A mutation path invalidates turns only), so a hit snippet can lag until the header Refresh bumps the search token. Owner: whoever adds search invalidation; `DATA_CHANGED` has no domain for it.
- **4b handoff:** 4a owns `surfaces/index.ts`, `surfaces/surface-frame.tsx`, `chat/data/keys.ts`, `chat/data/wire.ts`, and `chat/data/use-chat-queries.ts`. 4b adds `context`/`starred` rows by report, extends the same three chat/data modules, and must not fork the frame or the search/turn read.

**P5.4b plan (locked 2026-12-13).** Scope: the context inspector, the starred list, and the two seams they need (`insertComposerText`, the `insert` intent consumer). No server change. Runs **after** 4a in this worktree; it extends `chat/data/{keys,wire}.ts` and `surfaces/index.ts`, which 4a already touched.

**Verified facts.**

| Fact | Source |
|---|---|
| `GET /chats/{id}/context` returns a bare `scroll.Payload` (`blocks`, `main`, `total_tokens`, `max_window`, `budget?`, `warnings`, lore fields, rebuild fields); `Block` = `{section, source, name, role, turn_id, member, tokens, compressed, scope?, text}`; `BudgetReport` carries `hard`/`targets`/`used`/`compression`/`summary_on`/`warnings`/`at` | `httpapi.go:226`, `chat_routes.go:94-104`, `scroll/payload.go:71-138`, `scroll/budget.go:44-67` |
| No client type, key, or hook exists for either endpoint | `chat/data/**`, `api/**` (grep) |
| Favorites: `GET` -> `{favorites: FavoriteView[]}`; `POST {scope,book,entry}` -> 201 `FavoriteView`; `DELETE /{favoriteID}` -> 204; `POST /reorder {ids}` -> 204; `FavoriteView` = `{id,scope,book,name,position,missing?,spec?}` | `favorite_routes.go:21-66`, `favorites.go:19-55` |
| Cap 24 is server-side (`ErrValidation`, 400 "at most 24 starred entries"); re-adding an existing `(scope,book,name)` is idempotent and bypasses the cap | `favorites.go:93-102` |
| Chat-scope entry creation is `POST /lorebook/entry?scope=chat&chat=<id>&entry=<name>` with a `LorebookSpec` body; client helper `createEntry("chat", String(chatId), name, spec)` | `lorebook_routes.go:240-257`, `api/entities.ts:479-489` |
| Legacy new-note flow: pick a free `note <n>` name, `createEntry(..., defaultNoteSpec())` (409 -> next name), then `addFavorite({scope:"chat", book:String(chatId), entry:name})`; `defaultNoteSpec()` = `{description:"New note", enabled:true, transient:true, ignore_budget:true, on_turn_count:1, priority:10000}` | `chat-starred-panel.ts:216-249,396-405` |
| **Legacy starred has no insert action** (the prompt bar only opens the panel). 9.9's "insert into the composer" is a new capability, so it has no legacy cursor semantics to match | `chat-starred-panel.ts`, `prompt-bar.ts:330` |
| The draft store holds text only: `setText(chatId, text)` replaces and deletes on `""`; no cursor/selection state; `insertComposerText` does not exist | `chat/composer/draft-store.ts:23-41,169-176` |
| `AppIntent` = `{intent: "jump"|"insert"|"focus", chatId?, turnKey?}` - **no text field**, so the `insert` consumer has no payload to apply | `host/sync.ts:19-25,72-82` |

**Resolved decisions.**

| # | Decision | Resolution | Why not the alternative |
|---|---|---|---|
| D-4b-1 | Composer insert | `insertComposerText(chatId, text)` in `chat/composer/draft-store.ts`: append with a blank-line separator (`current` trimmed of trailing whitespace, then `"\n\n" + text`; the text alone when empty). No replace, no focus move, no cursor placement. | Cursor insertion needs the textarea selection, which lives in the composer, and a second selection owner would duplicate P3B's control. Insert-at-cursor is not in the plan text, and 9.9's capability is new (no legacy parity). |
| D-4b-2 | Intent payload | `AppIntent` gains `text?: string`, validated as non-empty and at most 8 KiB in `isHostMessage`. Master `insert` branch: require a matching active chat and a text, call `insertComposerText`, then `window.focus()` (D-19). | Sending a favorite id forces the master to read the favorites list it may never have opened; D-19 explicitly allows ids **or text**. |
| D-4b-3 | Context read model | `chatKeys.context(id)` + `fetchContext` + `useChatContext`; one fetch on open, explicit Refresh only, `refetchOnWindowFocus:false`, no polling. "as of" = the local successful-read stamp (`query.dataUpdatedAt`), never re-stamped on re-render. **Correction (verified while landing):** `BudgetReport.at` is the AT **token** target (`scroll/budget.go:58`), not a timestamp, and `scroll.Payload` carries no time field, so the read stamp is the only source. | A second compression writer is the D-166 defect; a focus refetch rebuilds the payload on every window switch (D-11). |
| D-4b-4 | Favorites data home | Key + `FavoriteView` in `chat/data`; list/mutation hooks in `surfaces/starred/starred-queries.ts` with invalidate-after-write (the party-panel precedent). | A chat/data CRUD module would be surface semantics in the transport layer; two homes for one concern is what the party row already avoids. |
| D-4b-5 | Cap | Count comes from the list; at 24 the New entry action is disabled with "24 / 24" and its reason. A server 400 still renders inline (defence in depth). | Hiding the action makes the cap look like a bug; optimistic decrement duplicates server truth. |
| D-4b-6 | New entry | Dialog: name (prefilled `note <n>` = first free, so the legacy flow is one click) + note text. Step 1 `createEntry("chat", String(chatId), name, {...LEGACY_NOTE_SPEC, description: note})`; step 2 `addFavorite({scope:"chat", book:String(chatId), entry:name})`; then invalidate both keys. A 409 stays inline (no auto-rename loop: the user chose the name). Step 1 succeeds + step 2 fails -> dialog stays open with "entry created; starring failed" and a Retry that repeats **only** step 2. | Renaming behind the user hides a collision; a silent orphan entry is worse than an explicit retry. Advanced spec fields stay in the lorebook window (9.9). |
| D-4b-7 | Reorder | Up/Down only, disabled at the bounds; one `POST /favorites/reorder {ids}` with the full new order, then invalidate. No drag. | Drag needs the pointer/drag machinery P5 bans (O-16). |
| D-4b-8 | No `CollectionList` reuse | Starred renders plain rows. | `CollectionList` is the 760-container list/detail workspace; a 420x560 window with reorder and insert is not that shape, and forcing it would add a second layout mode to P4A. |
| D-4b-9 | Context virtualization | The block list virtualizes above 50 rows through the same `useSealedVirtualizer` (plain list below), with the frame body as its scroll element. | A second virtualizer is banned; 9.8 names the 50-row switch. |
| D-4b-10 | No cross-window favorites ping | Local invalidation only; no `publishDataChanged("favorites")` because `surfaces/invalidation.ts` was never built (deferred with `commands.ts`/`surface-state.ts`). | Shipping one domain of a deferred module is the no-acceptor debt this program removes. Recorded, not silently dropped. |

**Contract.**

| # | File | Contract |
|---|---|---|
| 1 | `chat/data/keys.ts` | `context: (id) => ["chat", id, "context"]`, `favorites: (id) => ["chat", id, "favorites"]`. |
| 2 | `chat/data/wire.ts` | `ScrollPayload`, `PayloadBlock`, `BudgetReport`, `FavoriteView` mirroring the Go structs above (optional where the server omits; comment each source). |
| 3 | `chat/data/context.ts` (new) | `fetchContext(chatId)` -> `GET /chats/{id}/context`; `useChatContext(chatId \| null)` on `chatKeys.context`, enabled only for a positive chat, `refetchOnWindowFocus:false`, no interval. |
| 4 | `chat/composer/draft-store.ts` | `DraftStore.insertComposerText(chatId, text)` + module export `insertComposerText(chatId, text)` bound to `useDraftStore.getState()`; no-ops on a non-positive chat or empty text; comment D-4b-1. |
| 5 | `host/sync.ts` | `AppIntent.text?: string`; `isHostMessage` requires `intent === "insert"` to carry a non-empty `text` (<= 8192), and keeps `jump`/`focus` text-free. |
| 6 | `surfaces/intents.ts` | `insertComposer(chatId, text)` producer (master local call, popout `sendIntent`); `receiveIntent` gains the `insert` branch (master only, matching active chat, valid text -> `insertComposerText` + focus); unknown kinds still dropped. |
| 7 | `surfaces/context/context-inspector.tsx` | Body over `SurfaceFrame`; chat from `numericChatOf(windowKey, "context")`; header shows "as of <time>" + Refresh; sections: identity/scope summary (`kind`, `prefix_hash`, `main_key`, rebuild counters), budget meter, warnings, lore (`lore_baked_tokens`, `lore_budget`, `lore_dropped`, `lore_warning`), blocks; `data-ui-surface="context"`, `data-ui-ready`, `data-ui-context-section` hooks. States: empty "No payload yet. Send a message or generate a reply.", skeleton, `ErrorBlock` + retry. |
| 8 | `surfaces/context/payload-view.tsx` | Block list in prompt order: section, source, name, role, member, `turn_id`, tokens, `compressed`, `scope`, text (collapsed to a preview, expandable). Virtualized above 50. Renders `main` after `blocks` with its own label. |
| 9 | `surfaces/context/budget-meter.tsx` | `total_tokens`/`max_window`, `budget.compression`/`mode`/`preset`, `used` and `targets` rows, `hard` limits, `summary_on`, `hard_error`, warnings. Read-only; absent `budget` -> "No budget report". |
| 10 | `surfaces/starred/starred-queries.ts` | `useFavorites(chatId)`, `addFavorite`, `removeFavorite`, `reorderFavorites`, `createNoteEntry`; each mutation invalidates `chatKeys.favorites` (and `["lorebook","books"]` for the note create). |
| 11 | `surfaces/starred/starred-panel.tsx` | Body over `SurfaceFrame`; chat from `numericChatOf(windowKey, "starred")`; header count "n / 24" + New entry (disabled at cap with reason); list of rows; states empty "No starred entries.", skeleton, `ErrorBlock` + retry, inline mutation error. |
| 12 | `surfaces/starred/starred-row.tsx` | Name, note excerpt, badges (`missing`, `transient`), actions Insert, Up, Down, Remove (confirm naming the entry); `missing` -> Remove only. Hooks `data-ui-starred-row`, `data-ui-starred-action`. |
| 13 | `surfaces/starred/new-entry-dialog.tsx` | Mantine dialog per D-4b-6 with the inline collision and step-2 retry states; no new dialog primitive (use `shell/dialogs.tsx` or Mantine `Modal` as the media inspector does). |
| 14 | `surfaces/index.ts` | Swap `context` and `starred` `load` to dynamic importers; no other row change. |

**Tests.** `chat/composer/draft-store.test.ts` (+append, trailing-whitespace trim, empty text, non-positive chat, empty draft); `host/sync.test.ts` (+`insert` text accepted/rejected, `jump` unaffected); `surfaces/intents.test.ts` (+master applies insert for its own chat and focuses, popout publishes `{intent:"insert", text}`, foreign chat/malformed/oversize dropped, no other kind applied); `chat/data/context.test.ts` (path, one fetch, no focus refetch config); `surfaces/context/*.test.tsx` (loading/empty/error/content, as-of from `budget.at` and the fallback, budget fields, lore fields, block order incl. `main`, expand/collapse, >50 virtualizes, Refresh refetches, no PATCH issued); `surfaces/starred/*.test.tsx` (list, cap-locked add, insert master vs popout, move up/down full order + bounds disabled, remove confirm, missing row, new entry two-step, step-2 failure retry repeats only the favorite, 409 inline, no drag).

**Verification.** `cmd /c npx tsc -p app-react --noEmit`; `cmd /c npm run test:react -- src/surfaces/context src/surfaces/starred src/chat/composer src/chat/data src/host src/surfaces/intents`; full `test:react`; `build:react` (`context-*` and `starred-*` as own chunks, entry unchanged); docsgen `-check`.

**Invariants (P5.4b).**

- Context is read-only: one fetch, no PATCH, no compression writer, no focus refetch.
- One composer write path: `insertComposerText`; no surface touches `setText` for insertion.
- The `insert` intent is ids/text only, has exactly one consumer (the master), and drops a foreign chat.
- Favorites mutations invalidate; no optimistic clone of the list.
- Cap 24 is a locked add state plus the server 400 path; a `missing` favorite is removable only.
- One virtualizer; one `SurfaceFrame`; no second dialog, list, or picker primitive.
- No size literals under `src/surfaces/**`.

**Recorded limitations.**

- Insert appends at the end of the draft; it does not place text at the cursor (D-4b-1).
- Starred has no entry-spec editor; note text is set at creation and edited in the lorebook window (9.9).
- No cross-window favorites ping (D-4b-10): a starred edit in a popout reaches the master on its next read, not by broadcast.
- Context blocks that name a `turn_id` do not link to turn detail (9.8 does not ask for it; the inspector stays a payload view).
- Reorder is up/down; no drag (O-16).
- The new-entry name is user-chosen and a collision is an inline 409, not an automatic `note <n>` retry.

**P5.4b landing notes (2026-12-14).** Verification: `tsc` clean; scoped context 7 files / 43 tests, starred + composer + host + intents 38 files / 327 tests; full `test:react` 244 files / 2148 tests; `build:react` exit 0 with `context-inspector` 11.66 kB and `starred-panel` 8.53 kB as their own chunks (entry +1.08 kB from the insert seam; no body in it); docsgen clean.

- `BudgetReport.at` is a token count, not a timestamp, so D-4b-3 was corrected while landing: the context header stamp is the local successful read (`dataUpdatedAt`) and the meter shows `at` as the AT target.
- Context sections are rows of the single block list (identity/budget/warnings/lore, then `blocks`, then `main`) so the one virtualizer measures the frame body from row 0; all six `data-ui-context-section` markers exist. One post-mount re-render is required because the frame's `bodyRef` attaches after child layout effects; without it a warm-cache open leaves the virtual list empty.
- The starred dialog rides `shell/dialogs.tsx` `dialog()` with an opener-owned session read through `useSyncExternalStore` (the media-inspector pattern: `ModalsProvider` is a sibling of the Query provider and swaps the sheet body). The panel passes write thunks, so the panel's query client owns invalidation. Step 1 success freezes the fields; a step-2 failure keeps "entry created; starring failed" with a favorite-only Retry.
- `receiveIntent` reuses `host/sync.ts` `isIntentText` (non-empty, `<= INTENT_TEXT_MAX` 8192) so the channel validator and the consumer cannot drift; the closed-kind gate also rejects a stray `text` on `jump`/`focus`.
- One existing intents case ("insert dropped as consumerless") became a `focus`-only drop case now that `insert` has a consumer.
- Reused `entryExcerpt` and `LOREBOOK_BOOKS_KEY` from `surfaces/lore/lore-queries` instead of a second excerpt or prefix.
- **Phase 4 (4a + 4b) is complete.** Open: no `publishDataChanged("favorites")` (D-4b-10, `invalidation.ts` still unbuilt), insert appends at the end of the draft (D-4b-1), and the new-entry name is user-chosen with an inline 409 (D-4b-6).

**Files**

- `surfaces/history/{history-browser.tsx, turn-index.tsx, history-search.tsx, jump.ts}` (4a adds `history-rows.ts`)
- `surfaces/turn-detail/{turn-detail.tsx, overview.tsx, prompt-section.tsx, system-rows.tsx, raw-json.tsx}` (4a supersedes this list: `system-rows.tsx` is not created - D-4a-8 moves payload-scope system rows to 4b's context inspector)
- `surfaces/surface-frame.tsx` (4a base: shared header/search/actions/scroll body for the two window-native readers)
- `surfaces/context/{context-inspector.tsx, payload-view.tsx, budget-meter.tsx}`
- `surfaces/starred/{starred-panel.tsx, starred-row.tsx, new-entry-dialog.tsx, starred-queries.ts}`
- Tests for each folder + `surfaces/history/jump.test.ts`.

**Invariants**

- History renders from P3A's ordered turn rows with the one shared ordinal rule; it never fetches turns independently and never scrolls the stream itself.
- Jump uses the P3A pending target in the master and `APP_INTENT` in a popout; `Alt+Up/Down` and `Alt+End` route through the same API.
- Turn details/context are read-only; context has no compression writer.
- Starred inserts through P3B's draft API in the master and `APP_INTENT` from a popout; reorder is up/down; cap 24 is a locked state.
- Virtualized lists expose `aria-setsize`/`posinset` and keep focus after deletion.

**Exit:** a user can find a turn, inspect it, inspect the payload, and manage starred prompts without touching the chat stream's scroll state.

### Phase 5 - Chat settings host

**P5.5 plan (locked 2026-12-14).** Scope: the six-tab chat-settings window, the `tab` carriage it needs, E-06's popout gate, and the three entry points. No server change. Three implementation passes (A seams+General, B Party/Images/History, C Regex/Compression+entries+row); each ends green, and the surface keeps `loadPlaceholder` until pass C so a half-built tab set is never shippable.

**Corrections to the brief (verified 2026-12-14).**

| # | Brief | Verified fact | Consequence |
|---|---|---|---|
| C-6 | Six tabs exist in the legacy chat-settings page | Legacy has **four** (`general`, `images`, `history`, `regex`: `chat-settings.ts:21-28`). Party settings are the party panel's own tab (`party-manager-views.ts:247-251`, `party-settings-form.ts`); compression is the context inspector's Settings tab (`context-views.ts:157-222`) | Party and Compression port from those two sources; the six-tab IA is the D-6 merge, not a rename |
| C-7 | Compression tab = 8 compressor fields + a "server compression active" notice | The legacy chat form is 10 fields: the 8 compressor keys **plus** `context.max_tokens` / `context.rebuild_turns` in one form and one PATCH blob (`context-inspector.ts:325-389`). No chat-scope read exposes a server-compression flag without fetching `/context`; no such notice exists in chat scope | The tab keeps both `context` fields (capability preservation) and ships no server-compression banner (no source) |
| C-8 | Image "blank means inherit" | Legacy number fields record blank as `0`; only an explicit per-field reset emits a `clear` key (`override-views.ts:279-295`) | Inheritance is an explicit reset, never an empty value |
| C-9 | `tab` reaches the window and the popout | Nothing carries it: `surfaceInstanceKey`/`parseSurfaceInstance` ignore `tab` (`instances.ts:13-14,68-102`), `SurfaceProps` has no tab, `popoutTargetFor` projects only `kind/chatId/turn` (`:172-181`), `openSurface({tab})` drops it, and the window route has no `validateSearch` | D-5a-1 below builds the carrier; the popout-key mismatch (`host-boot.ts:237-242` rebuilds with `?tab=`, master does not) is fixed by the same change |
| C-10 | Dirty blocks popout | `usesDraft` has no reader, `WindowManager.popout` is synchronous and guard-free (`window-manager.ts:530-545`), `windowActions` never consults `isTabDirty` (`window-actions.ts:36-38`), and `TransferActions`' window branch has no production consumer | E-06 is enforced at the two P5-owned entry points (D-5a-10) |
| C-11 | A dirty popout can block its own close | The Mantine frame X and `window.close` are inert for a popped-out record: `createPopoutRegistry` is built without `onCloseRequest` (`window-host.tsx:131-134`), so `requestClose` is a no-op and the master frame never clears (`window-manager.ts:465-471`). Only the browser/OS close fires `pagehide` -> `POPOUT_CLOSED` (`host-boot.ts:231-244`), behind the per-document `beforeunload` guard (`main.ts:42`, `unload-guard.ts:95-128`) | Phase 5 guards the shell's popout Close action (it exists and is guarded, `editor-shell.tsx:103-127,257-263`) and relies on the browser prompt for an OS close; the frame X stays a pre-existing P2 gap |
| C-12 | `EditorShell`/page-kit can host a chat scope | `EditorSurfaceId` is `settings:*|library:*` (`editor-surface.tsx:22`); `SettingsPageDef.id` is `SettingsTabId`, `SettingsPageContext.surfaceId`/`host` are page-scoped, `SettingsPageHost` hardcodes `host="page"` (`settings-page.tsx:309`) | A chat page composes `EditorShell` directly and gets `HostContext`/auth/Query from the root providers (both documents inherit them) |
| C-13 | PATCH returns the updated session | `PATCH /chats/{id}` responds with `SessionInfo` **without `turns`** (`chat_routes.go:58-66`), while `ChatSessionResource` requires `turns` (`wire.ts:326`) | A write invalidates `chatKeys.session`; it never adopts the response as the session cache |
| C-14 | R-6: widen `EditorSurfaceId` for chat scope | `useDraft`, `ActionRegion` and `EditorShell.surfaceId` all take `string`, while `assertCanLeave(tabId)`, `isTabDirty(key)` and the popout gate address the **tab instance key** | A `chat:<id>:settings` draft id splits the guard from the tab, so tab close, the window menu and the popout gate all find no predicate. R-6 is satisfied by the string-keyed API; the union stays page-scope (D-5a-3) |

**Resolved decisions.**

| # | Decision | Resolution | Why not the alternative |
|---|---|---|---|
| D-5a-1 | Tab carriage | New `surfaces/instance-tab.ts` (memory-only): `tabFor(key, fallback)`, `setTab(key, tab)`, `peekTab(key)`, `subscribeTab`, `clearTab`. `openSurface` writes `instance.tab` before opening/focusing. `popoutTargetFor` adds `tab: peekTab(key)` so the popout key and URL carry it. `host-boot` seeds it in a popout document from the already-parsed `?tab=`. The body reads and writes it. Instance key unchanged: `chat-settings@chat:12` stays one window per chat. | Encoding tab in the instance key creates one window per tab (violates section 16), and a body reading `location.search` breaks the in-app window and the `surfaces/AGENTS.md` tripwire. A per-surface durable row needs `surface-state.ts`, still unbuilt. |
| D-5a-2 | Shell composition | `EditorShell host={isMasterDocument() ? "window" : "popout"}`, `sections` = the six tabs, `activeSection`/`onSectionChange` drive the tab store, `actions={actionRegionProps(surfaceId, draft, {saveModel:"draft", title:"Chat settings"})}`. The window host renders no header (chrome owns it); the popout host renders the shell header and its guarded Close. | `nav` is the settings page list; `sections` is the in-entity strip the shell already supports, and mixing both is a shell warning. Re-hosting `SettingsPageHost` is impossible without widening four page-scope types (C-12). |
| D-5a-3 | Identity and guard | The draft, dirty predicate, save handler, leave guard and popout gate all use the **instance key** (`chat-settings@chat:12`), because `assertCanLeave(tabId)` on tab close, `isTabDirty(key)` in the window menu, and `openSurface`'s popout gate address that one id. `useDraft(instanceKey, channels)` is the only registrar; the body never calls `registerDirtyPredicate`. **Reconciled in pass A:** R-6 needs no `EditorSurfaceId` widening (`useDraft`, `ActionRegion`, `EditorShell.surfaceId` all take `string`), and a `chat:<id>:settings` id would have left every E-06 gate dead. | A separate editor id splits the guard from the tab, so close and popout become silently unguarded; widening the union produced only an unused producer (removed). |
| D-5a-4 | Transport | One `chat/data/chat-settings.ts`: `patchChatSettings(chatId, patch)` -> `PATCH /chats/{id}` and `invalidateChatSettings(client, chatId, {turns?, images?})` -> invalidate `chatKeys.session` (plus turns/images only for history). No optimistic session clone. | Adopting the response drops `turns` from the cache (C-13); a second session key would split the chat read. |
| D-5a-5 | General channel | Value = the general block (`name`, `scenario`, `connection_id`, `instructions`, `post_instructions`, `promptbook`, `promptbook_refs`); the writer diffs against the loaded baseline and sends **only changed top-level keys**. `scenario` is never sent unless changed. Reset toggles sends `{instructions:{}, post_instructions:{}, promptbook:{}}` (empty maps, legacy contract). | Sending `scenario` unconditionally resets `greeting_index` server-side (`settings.go:105-129`); a `clear` list has no meaning for these maps. |
| D-5a-6 | Sparse tabs | Images and History drafts hold override keys only; each field shows the server inherited value as a placeholder and a per-field reset that adds the key to a local `clear` set; Save sends `{image|history: {...changed, clear:[...]}}`; reset-all sends `clear: <all keys>`. Blank never becomes an override. | Blank-means-inherit is the legacy `0` bug (C-8) and cannot express "inherit" distinctly from zero. |
| D-5a-7 | Party channel | Value = the effective chat party settings; writer emits one full `{party: patch}` with `clear:["party_response_connection","party_generation_connection"]` when the generation connection is `-1`, plus the derived `group_connection` (`"party"` when a chat connection is set). | `PUT /chats/{id}/party` is roster-only; a per-field diff would need 20 baselines for one block. |
| D-5a-8 | Regex tab | Rows merge card rules (`GET /universes/{universe}` `regex`) first, then profile rules (`GET /user` `config.regex`); a row is enabled when `!id || !disabled.includes(id)`; toggling writes the whole `{regex_disabled:[ids]}` array. Rules without an id render disabled with the "save the rule to assign an id" badge. | Rule editing stays in the profile/card editors (9.11); re-deriving ids client-side is the only source, since no chat regex route exists. |
| D-5a-9 | Compression channel | Ten fields in two groups: "Window budget" (`context.max_tokens`, `rebuild_turns`) and the browser compressor (8 snake_case keys), Advanced holding `min_chars`/`chunk_size`/`chunk_overlap`/`model`/`quantize`; inherited values come from the profile compressor (`GET /user`); one Save writes `{context: ..., compressor: ...}` with `clear` for reset keys. No profile write. | Dropping the two `context` fields leaves the legacy inspector's budget overrides unreachable (C-7). A server-compression banner would need the `/context` payload in a settings window. |
| D-5a-10 | E-06 gate | Two P5-owned entry points: `windowActions` omits/disabled the Pop out action when `isTabDirty(key)` with a reason, and `openSurface`'s popout branch runs `assertCanLeave(key)` first. `WindowManager.popout` keeps its synchronous signature. | Changing `popout` to async touches every caller and P2 tests; both UI paths are covered by the two edits. A programmatic caller bypassing both is recorded. |
| D-5a-11 | Main-bar action | `AppShellProps` gains `actions?: ToolbarItem[]` rendered in the existing header `OverflowToolbar`; `ShellLayout` supplies one "Chat settings" item on `/chat/<id>` that calls `openSurface({kind:"chat-settings", chatId, tab:"general"})`. | There is no main-bar registration path today (no `MenuKind`, no prop); the toolbar already exists and is the one render point. |
| D-5a-12 | Entry points | Main bar (D-5a-11), the party panel's "Party settings" header action (closing P5.2a's deliberate omission), and the context inspector's footer "Compression" link (9.8). The composer overflow entry is deferred to P3B's menu owner. | A composer item would be a second edit inside P3B's action list. |
| D-5a-13 | `settings` kind and R-19 | Deferred. The `settings` row still loads the placeholder, so the host-aware `SurfaceNav` defect is unreachable; it lands with that body, not with the chat host. | Editing `SurfaceNav` now has no consumer and cannot be verified. |
| D-5a-14 | Draft lifetime | No teardown on unmount (P4A invariant: the slice survives host transfer). Slices live for the document session, as settings pages already do. | Clearing on unmount loses unsaved edits on a clean popout transfer and breaks the E-04 survival contract. |

**Contract (by pass).**

| # | Pass | File | Contract |
|---|---|---|---|
| 1 | A | `surfaces/instance-tab.ts` (new) | The D-5a-1 store; no persist, no fetch; unknown key -> fallback. |
| 2 | A | `surfaces/instances.ts` | `popoutTargetFor` projects `tab: peekTab(key)` when present; key grammar unchanged. |
| 3 | A | `surfaces/open.ts` | Write `instance.tab` into the store before `manager.open`/`focus`; popout branch awaits `assertCanLeave(key)` and returns `"rejected"` on refusal; non-master window open is unaffected. |
| 4 | A | `host/host-boot.ts` | In a popout document, seed the tab store for a tab-bearing kind from the `?tab=` value it already parses (`chatSettingsTab` normalizes). |
| 5 | A | `windows/window-actions.ts` | Pop out action disabled with a reason when `isTabDirty(key)`; other entries unchanged. |
| 6 | A | `shell/app-shell.tsx` + `host/router.tsx` | `actions?: ToolbarItem[]` prop rendered in the header toolbar; `ShellLayout` supplies the chat-settings action on a chat route. |
| 7 | A | `editor/editor-surface.tsx` | **Withdrawn after pass A** (D-5a-3/C-14): no union widening and no `chatSettingsSurfaceId`; the draft/guard id is the instance key. |
| 8 | A | `chat/data/chat-settings.ts` (new) | `ChatSettingsPatch` (the fields the six tabs write) + `patchChatSettings` + `invalidateChatSettings`. |
| 9 | A | `surfaces/chat-settings/{chat-tab-map.ts, chat-settings-body.tsx}` | Six-row tab map (label/icon/`render`); body composes `EditorShell` per D-5a-2 and registers the channels present in that pass. |
| 10 | A | `surfaces/chat-settings/general-tab.tsx` + `channels/general.ts` | General per D-5a-5: name, scenario picker (card scenarios), connection picker, instruction/post-instruction toggles (required renders a label), promptbook attached rows with mute toggles and chat-ref remove, attach picker over unattached refs, "Reset toggles". Defaults from `GET /universes/{universe}`; profile refs from `GET /user`. |
| 11 | B | `channels/party.ts` + `party-tab.tsx` | Party per D-5a-7: General / Party generation / Universe generation sections, the two collapsed instruction sets, `-1` inherit, `0` chat-connection, derived `group_connection`. |
| 12 | B | `channels/images.ts` + `images-tab.tsx` | Images per D-5a-6: 16 fields in Connections / Prompt generation / Image model variables / Network groups, inherited placeholders from `image_inherited`, per-field reset. |
| 13 | B | `channels/history.ts` + `history-tab.tsx` | History per D-5a-6: five bounded fields, `default_filter` options, per-field reset; save invalidates turns+images. |
| 14 | C | `channels/regex.ts` + `regex-tab.tsx` | Regex per D-5a-8. |
| 15 | C | `channels/compression.ts` + `compression-tab.tsx` | Compression per D-5a-9. |
| 16 | C | `surfaces/party/party-panel.tsx`, `surfaces/context/context-inspector.tsx` | "Party settings" header action (set tab + `openSurface`), footer "Compression" link (set tab + `openSurface`). |
| 17 | C | `surfaces/index.ts` | Swap the `chat-settings` row's `load`; no other field change. |

**Tests.** Per pass, scoped. A: tab store, `popoutTargetFor` tab, `openSurface` tab seeding + popout refusal, host-boot seeding, `windowActions` dirty disable, AppShell action rendering, `chatSettingsSurfaceId`, transport paths + invalidation, General channel diff (scenario only when changed, empty-map reset), General tab render. B: party patch builder (`-1` clear, derived `group_connection`), images/history sparse payload + clear sets + bounds, each tab render + inherited placeholders + reset. C: regex merge order + id-only writes + unassigned-id rows, compression ten fields + `clear`, tab map completeness (six), body tab switch without prompting, guard registration, entry points, registry row swap. Body tests assert `data-ui-surface="chat-settings"`, `data-ui-ready`, and that Save is disabled while clean.

**Verification.** `cmd /c npx tsc -p app-react --noEmit`; per pass `cmd /c npm run test:react -- src/surfaces/chat-settings src/chat/data src/surfaces src/shell src/windows src/host src/editor`; full `test:react`; `build:react` (`chat-settings-*` its own chunk); docsgen `-check`.

**Invariants (P5.5).**

- One draft, six channels, one Save; no immediate `PATCH` from any tab.
- One write endpoint; a write invalidates the session and never adopts the PATCH body as the session cache.
- `scenario` is sent only when changed; General's reset sends empty maps.
- Sparse tabs send overrides plus `clear`; a blank field is never an override.
- Party sends one block with `clear` for `-1`; `group_connection` is derived, never a control.
- Regex writes ids only; compression writes chat scope only.
- One window per chat; `tab` is session state, never part of the instance key.
- E-06 is enforced at the two entry points; `WindowManager.popout` keeps its signature.
- `useDraft` is the only guard/save registrar; no tab clears its slice on unmount.
- No size literals under `src/surfaces/**`; one `SurfaceFrame`; no second dialog/picker/list primitive.

**Recorded limitations.**

- No "server compression active" banner in chat scope (no source without a `/context` read).
- `actions` (chat `<db>` toggles) and any patch field outside the six tabs are not surfaced.
- The Mantine frame X on a popped-out chat-settings window is inert, and a master close of a popout record is a no-op: `POPOUT_CLOSE_REQUEST` has no subscriber and the registry is built without `onCloseRequest` (pre-existing P2 gap). The shell's popout Close is guarded; an OS close relies on the `beforeunload` prompt.
- The `settings` kind body and R-19's host-aware `SurfaceNav` stay deferred (D-5a-13).
- The composer overflow entry is P3B's (D-5a-12).
- Party has no per-field resets in chat mode (legacy parity); image number fields use an explicit reset rather than blank-means-inherit.
- Draft slices persist for the document session; a per-chat teardown is a follow-up.

**P5.5 landing notes (2026-12-14).** Verification: `tsc` clean; pass suites A 52 files / 673 tests, B 14/97, C 20/130; full `test:react` 261 files / 2268 tests; `build:react` exit 0 with `chat-settings-body` 50.59 kB as its own chunk (entry +2.14 kB for the toolbar action and transport); docsgen curated checks passed.

- **D-5a-3 was reconciled in pass A.** The draft, dirty predicate, save handler, leave guard and popout gate all use the instance key (`chat-settings@chat:12`); a `chat:<id>:settings` id would have left `assertCanLeave(tabId)`, `isTabDirty(key)` and the popout gate with no predicate, so R-6's `EditorSurfaceId` widening was withdrawn and the unused producer removed (C-14).
- Tab carriage landed as designed: `surfaces/instance-tab.ts` is memory-only, `openSurface` seeds it from `instance.tab`, `popoutTargetFor` projects it into the popout key and URL, and `host/host-boot.ts` `seedPopoutTab` reseeds it from `?tab=` (reading `?chat=`, because `chatIdFromPath` is null on `/window/*`). `chatSettingsTab` was exported from `host/url.ts` rather than duplicated.
- E-06 landed at the two P5 entry points: `windowActions` keeps Pop out visible but disabled with `POPOUT_DIRTY_REASON`, and `openSurface`'s popout branch awaits `assertCanLeave(key)` before any store or host write. `WindowManager.popout` keeps its synchronous signature; a programmatic caller bypassing both paths stays ungated.
- Shared bases were added instead of copy-paste: `channels/sparse.ts` (`SparseValue` + `sparseFrom/setOverride/resetOverride/resetAllOverrides/sparsePayload`) and `sparse-field.tsx` (`SparseField` control + inherited hint + reset), used by Images, History and Compression.
- Party drops the Lit draft's duplicate connection field: one picker writes `party_response_connection` and `party_generation_connection` together, `-1` emits `clear` for the pair, `0` means the chat connection, and `group_connection` is derived. Instruction text is sent whole so a cleared append really clears.
- Inheritance sources: Images/History prefer `image_inherited`/`history_inherited` with a fallback to the effective block; Party selects read `session.party` while append boxes read `party_overrides`; Compression reads the profile compressor through the composer's `["user"]` key and renders plain `inherit` for `context.max_tokens`/`rebuild_turns` because the wire carries no inherited context layer.
- Regex rows merge card rules then profile rules per side; an id-less rule renders disabled with the assign-id badge, and a disabled id whose rule no longer exists has no row to re-enable it (legacy parity, recorded).
- Body readiness waits for all six channels; the active tab paints as soon as its own channel has a value, and a per-channel load error renders generic copy because `DraftController.loadError` exposes only the first message.
- Entry points: the main-bar toolbar action (D-5a-11), the party panel's "Party settings" header action (closing P5.2a's omission) and the context inspector's footer "Compression". The party action sits in `RailPanelHeader`'s menu slot, so it hides in `narrow` mode like the existing refresh/filter/overflow actions.
- The registry row test lives in the new `surfaces/index.test.tsx` and asserts the row loads `ChatSettingsBody`, not the placeholder.
- **Phase 5 is complete: P5 Phases 1-5 are landed, leaving Phase 6 (responsive, accessibility, docs, final verification).** Open: the `settings` kind body and R-19's host-aware `SurfaceNav` (D-5a-13), the composer-overflow entry (P3B), draft-slice lifetime per document (D-5a-14), `POPOUT_CLOSE_REQUEST` with no subscriber (pre-existing P2 gap), `image_focus_instructions` with no control, and the local image/image-text connection filter that should be lifted into `settings/page-kit.tsx`.


**Files**

- `settings/chat/{chat-settings-page.tsx, chat-tab-map.ts, general-tab.tsx, party-tab.tsx, images-tab.tsx, history-tab.tsx, regex-tab.tsx, compression-tab.tsx, channels.ts, chat-settings-queries.ts}`
- `surfaces/index.ts` row for `chat-settings` (render -> chat settings page).
- Integration edits: P4A `EditorSurfaceId` widened (section 17 R-6); P4A `SurfaceNav` host-aware links (R-19) so a window/popout switches tabs via `?tab=` instead of navigating to `/settings/<tab>`; main-bar "Chat settings" action opens `openSurface({kind:'chat-settings', chatId, tab:'general'})`.
- Tests: `settings/chat/*.test.tsx` (draft, dirty guard, tab routing, reset-as-draft, regex toggle channel).

**Invariants**

- One draft per surface, six channels; no immediate write; one Save; dirty guard on the P4A close paths; popout blocked while dirty; tab switches are not close paths and do not prompt.
- Tab set is fixed at six; unknown `?tab=` -> `general`.
- General's promptbook membership and toggles are draft fields, not commands.
- Party is the chat override only; member-level config stays in the party panel.
- Regex writes only `regex_disabled`; rule editing stays in `/settings/regex`.
- Compression is browser-scope only, uses the same draft/save model, and adds no provider or server write path.
- No page route; the P1 grammar is unchanged.

**Exit:** chat-scope settings reach parity with the six current chat-settings capabilities (General, Party, Images, History, Regex, Compression), with the D-166 save model, and no duplicate action bar.

### Phase 6 - Responsive, accessibility, docs, final verification

**P5.6 plan (locked 2026-12-14).** Scope: the cross-app accessibility modules, the completed shortcut registry, the reduced-motion layer, the P2 attribute patches, the two responsive defects found while locking, docs, and the final verification. No server change, no new surface, no visual redesign. Three passes (A keys+help, B announcer+consumers, C DOM/focus/motion/responsive), each green before the next; docs and full verification close the phase.

**Corrections to the brief (verified 2026-12-14).**

| # | Brief | Verified fact | Consequence |
|---|---|---|---|
| C-15 | `shell/key-scope.ts` API "landed in Phase 1" per D-14 | It landed with P2 as a **flat registry**: `KeyBinding {id,label,group,chord,allowInEditable,when,run}`, `createKeyRegistry`, `shellKeyRegistry`, `registerBindings`, `KeyScope`; no `scope`, no mounted-scope precedence, no `helpEntries`, no help sheet (`key-scope.ts:1-180`; only tests read `bindings()`) | Pass A adds the D-14 surface: scope field, scope mount, precedence, chord labels, help entries, and the `?` sheet |
| C-16 | One announcer at the app root | No `a11y/` tree. The only `aria-live` in the app is the job dock's summary (`shell/job-dock.tsx:99`, mounted only while `total > 0`); no `announce()` helper; `AppProviders` (`design/mantine-provider.tsx:61`) is the one app-root wrapper used by both documents | The announcer is new; the dock's private live region is retired into it (one live-region writer) |
| C-17 | Global reduced-motion rule in `ui-base` | Motion is handled per feature only (`windows/live-tail-border.tsx:30`, `chat/stream/use-stream-scroll.ts:69`); `ui-base` content is `design/tokens.css`; `design/layers.test.ts:39-51` pins the exact import order | The rule is a new layered CSS file imported by `main.ts`; the layer test's expected list gains it |
| C-18 | Alt+Up/Down/End and Alt+Left/Right are registered somewhere | No stream Alt binding; `use-stream-scroll.ts:274-281` handles unpin keys only; no message is focusable, no `data-turn-key` exists; turn wrapper carries `data-stream-turn`, card root `data-stream-row`; variant buttons carry labels but no data hooks (`variant-control.tsx:63-118`) | Pass A adds surface-scope stream bindings and one `data-ui-variant-*` hook per variant button; the "focused message" is the focused/clicked turn, never a new focusable card |
| C-19 | Windows are dialogs and focus returns | `@gfazioli/mantine-window` already sets `role="dialog"` + `aria-label={title}`; no `aria-modal`, no `aria-labelledby` (title is a plain `Text`), no focus move on open, no restore on close, and `WindowManager.focus()` is a repaint trigger with no DOM or snapshot effect (`window-manager.ts:271-283,372-380`) | Pass C patches the frame and adds a module-level focus-return store; it does not touch manager state |
| C-20 | Save outcome is observable once | The draft store is module-private and per-surface (`editor/draft-store.ts:54,125-133`); the one render point every editor surface shares is `ActionRegion` (`editor/action-region.tsx:284`), which already receives `status`/`error` | Save announcements are a status-diff effect in `ActionRegion`; no store widening |
| C-21 | Rail toggles and rail landmarks exist | Shell renders `<header>`/`<main>` through Mantine; rails are unlabelled `div`s, toggles have only `aria-label`, tablists have no accessible name, panel titles are spans, the expanded rail has no collapse control, and the hover close affordance is a non-focusable `span role="button"` nested in the tab button | Pass C patches attributes and adds the header chevron; the close affordance becomes pointer-only (keyboard close is `Alt+W`, 4.4) |
| C-22 | Media "ready" announcement | No image SSE and no images invalidation exist; the panel learns about a finished image by refetch/focus only (P5.3b recorded) | No media-ready announcement is possible without inventing a signal; recorded, not silently dropped |

**Resolved decisions.**

| # | Decision | Resolution | Why not the alternative |
|---|---|---|---|
| D-6-1 | Shortcut scopes | `KeyBinding.scope?: "global" \| "surface" \| "overlay"`, default `"global"`. One module-level mounted-scope multiset (`mountScope`, `useShortcutScope`). `handle` tries overlay, then surface, then global, and runs the first matching binding in registration order within the highest scope that matches; a mounted scope with no match never blocks a lower one. `helpEntries()` returns every binding plus `chordLabel(chord)`. | The existing flat registry cannot express precedence or an accurate help sheet; registering chat keys as global would let them fire from a settings page or a popout surface with no stream. |
| D-6-2 | Chat turn keys | New `chat/stream/stream-bindings.ts`: `streamBindings({previousTurn,nextTurn,latest,variant})` with `scope:"surface"`. `ChatStream` mounts `useShortcutScope("surface")` and registers them. Previous/next are computed from the rendered `[data-stream-turn]` elements around the current scroll offset (deterministic, no second turn store). `Alt+Left/Right` dispatch to the `[data-ui-variant-prev\|next]` control inside the focused (else last focused/clicked) turn and no-op when absent/disabled. | A second turn cursor duplicates P3A's ordinal/virtualizer state; making cards focusable changes the stream's tab order and selection behavior; calling variant handlers directly would need a second variant registry beside the existing control. |
| D-6-3 | Help sheet | New `shell/shortcut-help.tsx`: a Mantine `Modal` body listing `helpEntries()` grouped by `group`, opened by a global `?` binding registered through `shellBindings`, push/pop one `overlay-stack` `dialog` entry so Esc closes exactly it. Rendered once by `AppShell`; no hand-written list, no second dialog family. | A docs-only list drifts; `dialog()` cannot host a grouped table; the Spotlight is an action launcher, not a reference sheet. |
| D-6-4 | Announcer contract | New `a11y/announcer.tsx`: one polite and one assertive visually-hidden region mounted in `AppProviders`, `aria-atomic="true"`, `data-a11y-announcer="polite\|assertive"`. `announce(message,{key?,politeness?})` replaces the region text and dedupes identical `key+message` within 1500 ms; no queue, no token speech. The job dock's live summary (`job-dock.tsx:99`) is removed and routed through `announce` on change, so the announcer is the only live-region writer for status text. | A second live region double-announces and contradicts the invariant; queueing produces stale speech. |
| D-6-5 | Reply lifecycle announcements | New `chat/host/reply-announcements.ts` hook mounted once in `ChatStreamHost`: diff `useReplyJob().phase`. `idle -> queued\|running` = "Universe is generating"; `queued\|running -> idle` = "Reply complete"; `-> cancelled` = "Generation stopped"; `-> error` = "Generation failed". Keys are phase-derived so a repeated identical phase does not re-announce. | `ReplyJobState` collapses `done` into `idle` (`reply-job.ts:65-80`), so the collapse is the completion signal; adding `done` would change every `ACTIVE_PHASES`/pending consumer. |
| D-6-6 | Job announcements | New `jobs/job-announcements.ts` hook mounted beside `useJobToasts` in `shell/job-surfaces.tsx`: it keeps its own `Set<"<id>:<phase>">` of announced terminal transitions and announces title + outcome. It does not reuse `planJobToasts`' `toasted` set (which records before `shouldToast`, `job-toasts.ts:106-113`). | Reusing toast memory turns a suppressed toast into a permanently silent job, and the dock/feed already render the record. |
| D-6-7 | Save announcements | `ActionRegion` diffs `status` against a ref and announces "Saved" on `saved` and "Save failed" on `error` (message included, request id when present). The ref is initialized to the mount status, so a remount inside the 2 s saved hold does not re-announce. | A store-level feed would be a new cross-surface API with one consumer; a toast would duplicate the footer alert. |
| D-6-8 | Search count | `useHistorySearch` announces `${hits.length} results for "<term>"` once per completed non-empty query (`!pending`, term unchanged), keyed by the term. | Rendering the count through the announcer in the browser root would announce on every render. |
| D-6-9 | Window focus and dialog attributes | New `a11y/focus-return.ts`: `rememberFocus(key)` (activeElement if connected) and `restoreFocus(key)`. `WindowFrame` remembers on mount, focuses its inner `tabIndex={-1}` body, and restores on unmount (every close path ends in unmount). The frame passes `aria-modal="false"` and an `aria-labelledby` id attached to the title when the library forwards the props; otherwise the attribute is set on the frame element in one layout effect and the reason is recorded. | Manager state cannot represent DOM focus; a per-window React ref is lost when the host unmounts on transfer, and the frame already owns mount/unmount. |
| D-6-10 | Skip links and landmarks | New `a11y/skip-links.tsx`: two focus-visible links ("Skip to chat stream", "Skip to composer") rendered as the first children of `AppShell` when a centre (chat page) is present; targets `#chat-stream` (stream viewport) and `#composer` (composer root, which becomes `role="form" aria-label="Composer"`). Rails render `<nav id="rail-left\|right" aria-label>` with an `aria-labelledby` panel region; rail toggles gain `aria-expanded`/`aria-controls`/`aria-keyshortcuts`; the tab list gains `aria-label`; `live-tail`/tail container gains `aria-busy` while generating; reasoning/party/media disclosure toggles gain `aria-controls` with real ids. | These are attribute/label patches inside existing components; no layout change, and no generic landmark wrapper whose ordering would differ between hosts. |
| D-6-11 | Reduced motion | New `a11y/reduced-motion.css` (one `@layer ui-base` block): under `prefers-reduced-motion: reduce`, `scroll-behavior: auto` and `animation-duration`/`transition-duration` cut to `0.01ms` with `animation-iteration-count: 1`; caret blink is disabled by the same rule (`caret-color` untouched, `animation` none). Imported by `main.ts` immediately after `design/tokens.css`; `design/layers.test.ts` expected import list is updated. Per-feature `matchMedia` checks stay (they gate behavior, the layer is the blanket contract). | A top-level unlayered rule would outrank every layered sheet; putting it in `ui-components` would override Mantine components. |
| D-6-12 | Responsive defects | Two verified 320 px contradictions are fixed: the window frame passes `minWidth: "min(320px, 92vw)"` instead of the numeric 320 (`window-host.tsx:247-250` vs `window-geometry.ts:31-34`), and the tail details popover uses `w="min(320px, 92vw)"` (`tail-group.tsx:442`). No other fixed width was found inside a P5 surface; the section 10 matrix is otherwise the already-landed shell-class/container-query contract. | Leaving a min above the max makes the library clamp or warn at 320 px; a matrix rewrite would re-plan P2's responsive ladder. |
| D-6-13 | `surfaces/key-map.ts` | **Withdrawn.** The phase sketch named it, but the only missing 4.8 entries are owned by their hosts: chat Alt keys by `ChatStream` (D-6-2) and `?` by the shell (D-6-3). Creating a third registration module would be a second registry with no acceptor. | No-acceptor debt is what R0-R4 removed. |
| D-6-14 | Axe and the manual matrix | No axe spec and no browser matrix run in P5.6: `@axe-core/playwright` and the Playwright harness are P6's, and the section 14 rows that need a real browser are recorded as P6 parity inputs. P5.6 supplies the target list (shell, party, media+lightbox, history, turn detail, context, starred, chat settings, drawer, three schemes) in the landing notes. | P5 is barred from E2E harness work; a happy-dom "viewport pass" would assert nothing. |

**Contract (by pass).**

| # | Pass | File | Contract |
|---|---|---|---|
| 1 | A | `shell/key-scope.ts` | `KeyScopeName`, `KeyBinding.scope?`, `mountScope`, `useShortcutScope`, precedence in `handle`, `chordLabel`, `helpEntries`. Existing registrations keep default global; no behavior change when one scope is mounted. |
| 2 | A | `shell/shortcut-help.tsx` (new) | `ShortcutHelp` modal + `openShortcutHelp`/`closeShortcutHelp`; grouped rows from `helpEntries()`; one `overlay-stack` dialog entry; `data-ui-shortcut-help`, `data-ui-shortcut-group`, `data-ui-shortcut-row`. |
| 3 | A | `shell/app-shell.tsx` | `shellBindings` gains `openShortcutHelp` -> `?` (`{key:"?",shift:true}`, `allowInEditable` false); `<ShortcutHelp/>` mounted once. |
| 4 | A | `chat/stream/stream-bindings.ts` (new) | `streamBindings(actions)` with `scope:"surface"`: `Alt+Up/Down`, `Alt+End`, `Alt+Left/Right`, labels/groups. |
| 5 | A | `chat/stream/chat-stream.tsx` | Mounts `useShortcutScope("surface")` + `registerBindings(streamBindings(...))`; tracks the active turn from focus/click capture; previous/next resolve from `[data-stream-turn]` elements; variant dispatches the focused turn's `data-ui-variant-prev\|next`; latest calls `scroll.scrollToLatest`. |
| 6 | A | `chat/stream/variant-control.tsx` | Each arrow button carries `data-ui-variant-prev` / `data-ui-variant-next`; no behavior change. |
| 7 | B | `a11y/announcer.tsx` (new) | D-6-4 host + `announce`; `resetAnnouncer()` for tests; no host -> no-op. |
| 8 | B | `design/mantine-provider.tsx` | Mounts `<AnnouncerHost/>` beside `AppNotifications`. |
| 9 | B | `shell/job-dock.tsx` | Drops the local `aria-live`/`role="status"` span; announces its summary through `announce(..., {key:"job-dock"})`. |
| 10 | B | `chat/host/reply-announcements.ts` (new) + `chat/stream/chat-stream-host.tsx` | D-6-5 phase diff, mounted once. |
| 11 | B | `jobs/job-announcements.ts` (new) + `shell/job-surfaces.tsx` | D-6-6 terminal transition announcements with a private seen-set. |
| 12 | B | `editor/action-region.tsx` | D-6-7 status-diff announcements; no store change. |
| 13 | B | `surfaces/history/history-search.tsx` | D-6-8 count announcement. |
| 14 | B | `surfaces/history/history-browser.test.tsx` | The exactly-one-`role=status` assertion is scoped to the surface, so the global regions do not fail it. |
| 15 | C | `a11y/focus-return.ts` (new) | D-6-9 store; no React dependency beyond a hook wrapper if needed. |
| 16 | C | `windows/window-host.tsx` | Focus remember/move/restore; `aria-modal="false"`; title id + `aria-labelledby` (forwarded or effect-set, reason recorded); `minWidth` fix (D-6-12). |
| 17 | C | `a11y/skip-links.tsx` (new) + `shell/app-shell.tsx` | Skip links first when a centre exists; stream viewport `id="chat-stream"`; composer root `id="composer"` + `role="form"` + `aria-label`. |
| 18 | C | `shell/rail.tsx` | `<nav id aria-label>` per rail; panel `role="region"` named by its title; tab list `aria-label`; header collapse chevron (`aria-expanded`, `aria-controls`, label); close affordance `aria-hidden` + pointer-only. |
| 19 | C | `shell/app-shell.tsx` | Rail toggle `aria-expanded`, `aria-controls`, `aria-keyshortcuts`. |
| 20 | C | `chat/stream/live-tail.tsx` + `chat-stream.tsx` | `aria-busy` while generating on the live container; no token live region. |
| 21 | C | `chat/stream/reasoning-block.tsx`, `tail-group.tsx` (party), `chat/stream/media-block.tsx` | Disclosure toggles gain real `aria-controls` ids. |
| 22 | C | `a11y/reduced-motion.css` (new) + `main.ts` + `design/layers.test.ts` | D-6-11; import list updated in the same change. |
| 23 | C | `surfaces/history/history-search.tsx` remains untouched here; `surfaces/media/**` and `editor/bounds.ts` keep their existing container queries | Matrix row checks only, no rewrite. |
| 24 | D | Docs | `docs/subsystems/ui.md` owner rows for `src/a11y`, key scopes/help, stream bindings, window focus contract, dock announcement routing; `docs/subsystems/ui-styling.md` layer row for `a11y/reduced-motion.css`; this page's Phase 6 status; `PLAN.md`; changelog. |

**Tests.**

- A: `shell/key-scope.test.ts` (+scope precedence overlay>surface>global, mounted-only matching, absent scope falls through, chip unknown, `helpEntries` dedupe/order, `chordLabel`, `?` binding); `shell/shortcut-help.test.tsx` (groups/rows from the registry, Esc closes only the sheet, open from the binding); `chat/stream/stream-bindings.test.ts` (chords, labels, scope); `chat/stream/chat-stream.test.tsx` (+Alt+Up/Down from a stubbed turn list, Alt+End, Alt+Left/Right dispatch to the focused turn's variant button, no-op when absent/disabled).
- B: `a11y/announcer.test.tsx` (two regions, atomic, dedupe window, replacement, assertive); `chat/host/reply-announcements.test.tsx` (four transitions, no duplicate idle); `jobs/job-announcements.test.ts` (terminal only, seen-set, no toast-memory reuse); `editor/action-region.test.tsx` (+saved/error announcements, no announce on mount); `surfaces/history/history-search.test.tsx` (+count once per term); `shell/job-dock.test.tsx` (no aria-live remains, announce called).
- C: `a11y/focus-return.test.ts`; `windows/window-host.test.tsx` (+focus on open, restore on close, `aria-modal`, labelled title, dock transfer does not steal focus twice); `a11y/skip-links.test.tsx`; `shell/rail.test.tsx`/`app-shell.test.tsx` (+nav labels, toggle `aria-expanded`/`aria-controls`, tab list name, chevron); `chat/stream/*` (`aria-busy`); `design/reduced-motion.test.ts` (the file exists, one `ui-base` media block, imported by `main.ts` in order via the layers test); `windows/window-geometry.test.ts` (+the 320 px clamp case).
- D: matrix sweep `surfaces/matrix.test.ts`: the 13 registry rows match Phase 6's section-6 table (hosts, default host, size, instance, popout), and every row's `load()` resolves to a module with a component; no snapshot.

**Verification.** Per pass: `cmd /c npx tsc -p app-react --noEmit`; `cmd /c npm run test:react -- <pass scopes>`; then full `cmd /c npm run test:react`; `cmd /c npm run build:react`; docsgen `go run ./cmd/docsgen -root .. -check` (from `server/`; `scripts/docs.ps1` is execution-policy blocked in this environment).

**Invariants (P5.6).**

- One announcer; it is the only live-region writer for status text (toasts keep their Mantine `role="status"`); no token-by-token speech.
- One shortcut registry; a binding fires at the highest mounted scope that matches; help matches the registry with no hand-written list.
- Focus returns to the trigger/tab on every window close path; `Esc` closes exactly one layer.
- Every window is a labelled non-modal dialog; every rail is a labelled `nav`; skip links are first in the tab order.
- One global reduced-motion rule in `ui-base`; no smooth scroll or caret animation under reduced motion.
- No surface constant or second primitive is introduced; no server change.

**Recorded limitations.**

- Media-ready is not announced (no image completion signal).
- Tab close on keyboard remains `Alt+W`/middle-click; the hover close affordance is pointer-only (nested interactive control removed rather than restructured).
- `aria-labelledby` on the window frame depends on the library forwarding props; if it does not, the frame already has `aria-label` and the labelledby is effect-set (recorded at landing).
- The collapsed `IconRail` keeps `aria-pressed` for tab selection (it also expands the rail on click); it is not a tablist.
- The section 14 viewport/window/intent/legacy rows that need a real browser are P6 parity inputs, not P5.6 results; P5.6 supplies the target list and fixes the two verified 320 px contradictions.

**Exit:** the automated section 10/12 checks pass, the a11y modules and attributes are in place, docs are updated in the same change, and the browser-only matrix rows are recorded as P6 inputs.

**P5.6 landing notes (2026-12-14).** Verification: `tsc` clean; pass A 44 files / 466 tests (full 263 / 2286), pass B 111 / 1082 (full 266 / 2308), pass C 86 / 846 (full 270 / 2339), matrix sweep 1 / 16; full `test:react` 271 files / 2355 tests; `build:react` exit 0 (pre-existing >500 kB chunk warning); docsgen clean.

- Landed: `shell/key-scope.ts` scopes (`overlay > surface > global`) + `mountScope`/`useShortcutScope` + `chordLabel`/`helpEntries`; `shell/shortcut-help.tsx` (generated `?` sheet, one `overlay-stack` dialog entry); `chat/stream/stream-bindings.ts` + `ChatStream` registration and turn/variant navigation; `a11y/{announcer,focus-return,skip-links,reduced-motion.css}`; `AnnounceHost` in `AppProviders`; announcements for reply lifecycle, job terminals, editor saves, history search, and the dock summary (its local live region removed); window frame `aria-modal`/`aria-labelledby`/focus move + opener restore; rail `<nav>`/panel region/tab-list name/toggle attributes/header chevron; live-tail `aria-busy`; composer `role="form"` + `#composer`; `#chat-stream` skip target; disclosure `aria-controls`; `ui-base` reduced-motion layer; the two 320 px clamps; `surfaces/matrix.test.ts` (section-6 table lock).
- Current-turn rule: the reading line is the viewport's vertical **middle**, not the top edge, because `scrollToTurn` centers the target and a top-edge rule makes repeated `Alt+Down` oscillate. Virtualized turns render twice, so nodes are deduped by `data-stream-turn`; the click/focus ref seeds the newest turn when offsets are unmeasurable.
- `streamBindings` gates on `dialogOwnsFocus()` and calls `preventDefault()` on all five chords: `Alt+Left/Right` is the browser Back/Forward gesture and must not act behind a dialog or help sheet.
- Help sheet reads `helpEntries()` on open; the registry has no subscribe, so a binding registered while the sheet is open appears on the next open (recorded, not a bug).
- Window naming: Mantine `filterProps` drops `aria-label={undefined}` before the library's `...others` spread, so the library's `aria-label={title}` survived; the frame removes it in the mount effect and names the dialog through `aria-labelledby` to a hidden title span. `tabIndex` is also effect-set because `WindowProps` does not carry it.
- 320 px fix: the library's `minWidth` prop is a drag/resize gesture floor (`convertToPixels`, px/vw/vh/%/number only) and emits no CSS floor, so the root gets `min(<def width>px, 92vw)` and `minWidth` stays the numeric floor. The tail-details popover passes `min(320px, 92vw)` and a `maxWidth: 92vw` fallback (happy-dom drops `min()` from inline styles).
- Job dock is silent on mount (only later summary changes announce); history search gates on `!isPlaceholderData && data !== undefined` so `keepPreviousData` never announces the previous term.
- Recorded limitations (not dropped): media-ready has no signal and is not announced; the collapsed `IconRail` keeps `aria-pressed` (it also expands the rail) and is not a tablist; the hover tab-close affordance is pointer-only (`aria-hidden`) with keyboard close on `Alt+W`; the `settings` kind body and R-19 stay deferred; browser-only rows of the section 14 matrix (viewports, window drag/resize, intents, legacy aliases, sync) are P6 parity inputs, with P5.6 supplying the target list and fixing the two verified 320 px contradictions.
- **New parity blocker (O-10):** the `lorebook` registry row still loads `loadPlaceholder`. P4B's lorebook workspace is page-hosted only (`LibraryPageBody` hardcodes `host="page"` and `onClose` navigates), so the Lore panel's "Open lorebook" opens a placeholder body. The fix is a P5.7 window-body adapter that parameterizes the page body's host and close path (and the window/popout dirty guard), not a one-line row swap; P6 parity cannot sign while it stands.

### Phase 7 - Lorebook window body (O-10)

**P5.7 plan (locked 2026-12-14).** Scope: the `lorebook` window/popout body O-10 names, the reusable library host it needs, the one field widening that host requires, and the one registry row swap. No server change, no P4B content change, no P2 close-path change. Two passes, each green before the next: A = `library/surface-host.tsx` + page parity, B = `surfaces/bodies/lorebook.tsx` + the row swap + the new tests.

**Corrections to the brief (verified 2026-12-14).**

| # | Brief | Verified fact | Consequence |
|---|---|---|---|
| C-23 | "window close = `requestLeave(id, () => manager.close(key))`" | `WindowManager.close` already ends in `deps.tabs.close(tabId)` (`windows/window-manager.ts:472-475`), `TabRegistry.close` runs `confirmLeave` -> `assertCanLeave(id)` (`shell/tabs/registry.ts:164,263`), and a refused close keeps the window record (`:474-475`). The overlay entry's `onEsc` (`windows/window-host.tsx:230`) and the menu's `window.close` (`windows/window-actions.ts:60`) both go through the same call | No close wrapper and no P2 edit: registering the draft under the instance key **is** the dirty-close contract, on the frame X, the menu, and Esc alike. A second `requestLeave` around `manager.close` would re-enter the sheet the registry just answered |
| C-24 | `LibraryPageBody` is already a reusable host | It is module-private (`library/pages/library-page.tsx:97`), hardcodes `host="page"` / `scope="profile"` / `bounds="fill"` / `scroll="panes"`, and its `onClose` double-guards (`requestLeave` nested inside `EditorShell`'s own `requestLeave`, `editor-shell.tsx:257-263,293-296`) | Extract `library/surface-host.tsx`; the page supplies page/`profile`/navigate, the body supplies window-or-popout/`chat`/`window.close()`. The redundant inner `requestLeave` is dropped (the shell already runs it; the `leaving` flag made it a no-op) |
| C-25 | "body mounts the 3-pane workspace" | The panes are `LorebookWorkspace` reached through the surface module's `render` (`library/collections/lorebook/surface.tsx:69-74,552-571`), driven by `LibrarySurfaceDef.channels` | The body mounts the **surface def**, never the workspace directly, so the page and the window share one content path and one keyboard/command set |
| C-26 | the `lorebook` body is its own chunk | `host/router.tsx:42` statically imports `LibraryPageHost` -> `library/registry.ts:12` eager glob -> all four library surfaces are already in the entry graph (P4B) | The row swap adds no body chunk; `build:react` must stay exit 0 with a ~0 entry delta. Recorded, not asserted as a win |
| C-27 | a popout's close is guarded | A master-initiated popout close is inert: `createPopoutRegistry` is built without `onCloseRequest` (`windows/window-host.tsx:131-134`) so `requestClose` no-ops (`host/popouts.ts:300-303`); in the child document the frame X takes the same `host[key] === "popout"` branch | The popout's guarded Close is the shell header's (`host="popout"`); an OS/browser close relies on `beforeunload`. C-11 stands unchanged and is not this phase's to fix |
| C-28 | the body can build its context from the document host | `LibrarySurfaceContext.host: HostContext` is read for exactly one field (`library/collections/lorebook/surface.tsx:194`, `ctx.host.chatId`); `ctx.uiId` is read by no surface; and a body can obtain a `HostContext` only through `useHost()` (`host/router.tsx:70-77`), which throws outside a router mount, so the body would be untestable and a popout's `chatId` is `null` there anyway | The context carries `chatId: string \| null` instead of `host` + `uiId`; the page passes `host.chatId`, the body passes `String(chatId)`, and the surface reads `chatIdOf(ctx.chatId)`. One contract, one page line, one surface line, one test fixture |

**Resolved decisions.**

| # | Decision | Resolution | Why not the alternative |
|---|---|---|---|
| D-7-1 | Reusable host | New `library/surface-host.tsx`: `LibrarySurfaceHost({ ctx, def, host, scope, title, onClose })` where `host: EditorTransferHost` (`page\|window\|popout`) and `scope: EditorScope`. It owns the `selection` state, `useDraft(ctx.surfaceId, def.channels?.(ctx, selection) ?? [], { title })`, `useDraftKeyBinding` + `registerBindings`, both action-region projections (the full one for the detail footer, `mode:"command"` for the shell track), and one `EditorShell` at `bounds="fill"` / `scroll="panes"` / `surfaceId={ctx.surfaceId}`. `transfer` is rendered only for `page` and `popout`; a `window` host passes none because the P2 title bar owns Close | Copying the body forks the one-draft/one-footer contract; mounting `LorebookWorkspace` directly bypasses `LibrarySurfaceDef` and would need a second channel factory |
| D-7-2 | Page parity | `LibraryPageBody` stays the page **caller**: auth read, kind resolution, `PageErrorBoundary key={surfaceId}` and the redirect all remain there; it renders the host with `host="page"`, `scope="profile"`, `title={libraryTitle(ctx.kind)}`, `onClose={() => void navigate({ to: workspaceReturnPath() })}` | Pushing auth/redirect into the host would give the window body a page redirect (D-7-3 forbids one) and pull `["auth","status"]` into every host |
| D-7-3 | Chat pinning | `surfaces/bodies/lorebook.tsx` resolves `numericChatOf(windowKey, "lorebook")`; `null` renders `EmptyStateBlock` "No chat selected." in place with the key intact (no `Navigate`, no route push); otherwise `ctx = { isAdmin, kind: "lorebook", surfaceId: windowKey, chatId: String(chatId) }` (C-28), `host = isMasterDocument() ? "window" : "popout"`, `scope="chat"`, `onClose = () => window.close()` | A popout document has `host.chatId === null` by design (chat-settings precedent, `chat-settings-body.tsx:25-26,171-184`) and the instance key is its only chat source; a redirect would blank a popout document and break section 8.1 |
| D-7-4 | Draft and guard identity | The window body's draft, dirty predicate, save handler, leave guard and popout gate all use the **instance key** `lorebook@chat:<id>` (the D-5a-3 precedent). The page keeps `library:lorebook`. `library/surface.ts` `LibrarySurfaceContext.surfaceId` widens `EditorSurfaceId` -> `string`, with the two host forms documented on the field | `library:lorebook` would make the page and every chat's window share one dirty verdict (different chats, different selections, one sheet) and would leave `tabs.close`, `isTabDirty(key)` and `openSurface`'s popout gate with no predicate |
| D-7-5 | Close paths | Window: chrome X / menu Close / Esc -> `manager.close` -> `tabs.close` -> `assertCanLeave(key)` (C-23). Popout: the shell header's Close -> `requestLeave(key, () => window.close())` (the shell already wraps it), and `POPOUT_CLOSED` on `pagehide`. Pop out is refused while dirty at both P5 entry points (`windowActions` disabled, `openSurface` `assertCanLeave`). No `navigate` in any window or popout | A popout route push is barred by 8.1 and P1's `canWriteHistory`; wrapping `manager.close` gains nothing (C-23) |
| D-7-6 | Registry | `lorebook` row: `load` swaps to `() => import("./bodies/lorebook")` and nothing else changes - hosts, default host, size, instance rule, popout, legacy alias, `transfers` all stay. `usesDraft` is **not** added (it has no reader; `chat-settings` sets it only as documentation) | The row already declares window+popout, 1100x760, `chat`, poppable, so `matrix.test.ts` is untouched and stays 13 rows |
| D-7-7 | Auth scope | The window body reads `useAuthStatus(true)` and derives `isAdmin` fail-closed (`false` until the read answers) **without** blocking the workspace - no `SettingsSkeleton`, no gate | `LibrarySurfaceContext.isAdmin` must be truthful for the shared contract; the `["auth","status"]` key is the page's own cached read, and a 3-pane editor must not wait on an optional role flag |
| D-7-8 | Ready marker | Root `data-ui-surface="lorebook"`; `data-ui-ready="surface"` on the first animation frame (the media-panel precedent), because the workspace's own pane skeletons already cover the books read | Threading a readiness callback through `LibrarySurfaceDef` would widen a P4B contract for one test marker |

**Contract.**

| # | File | Contract |
|---|---|---|
| 1 | `library/surface-host.tsx` (new) | D-7-1. Imports `library/surface` (types), `collections/selection`, `editor/{draft-controller,editor-shell,types}`, `settings/page-kit` `actionRegionProps`, `shell/key-scope` `registerBindings`. No `library/registry` import and no concrete surface import, so a caller chooses its own content module. Root: `data-ui-library-surface-host={host}` (layout only; `data-ui-surface` belongs to the body) |
| 2 | `library/pages/library-page.tsx` | `LibraryPageView` unchanged (auth gate + `isLibraryKind` + unregistered -> `Navigate "/"` + `PageErrorBoundary`); `LibraryPageBody` reduces to the page caller of row 1 and keeps `librarySurfaceId(kind)` as the draft id |
| 3 | `library/surface.ts` | `LibrarySurfaceContext` drops `uiId` and `host: HostContext` and gains `chatId: string \| null` (C-28), and `surfaceId` widens `EditorSurfaceId` -> `string`; the field comments name the page form and the window/popout form (D-7-4) |
| 4 | `surfaces/bodies/lorebook.tsx` (new) | D-7-3. Imports `{ surface as lorebookSurface }` from `library/collections/lorebook/surface` by path (never the registry glob) and `library/surface-host.tsx`. States: no chat -> `EmptyStateBlock`; content -> the host. Root `data-ui-surface="lorebook"` + `data-ui-ready` on the first frame |
| 4b | `library/collections/lorebook/surface.tsx` | `chatIdOf(ctx.chatId)` replaces `chatIdOf(ctx.host.chatId)` (C-28). No other line changes |
| 4c | `library/collections/characters/channel.test.ts` | `fakeContext()` returns the new literal (no `host`), and its unused `HostContext` import goes |
| 5 | `surfaces/index.ts` | `const loadLorebook = () => import("./bodies/lorebook");`, the `lorebook` row's `load: loadLorebook`, and the module header's body list. No other row, no other field |

**Tests.**

| File | Cases |
|---|---|
| `library/surface-host.test.tsx` (new) | one `EditorShell` at `data-ui-editor-host=<page\|window\|popout>` and exactly one action region; the full footer Save enables only when the draft is dirty; `page`/`popout` render the transfer control and `window` renders none; a selection change re-derives `channels`; the `Ctrl+S` binding registers and its disposer removes it |
| `surfaces/bodies/lorebook.test.tsx` (new) | master document at `/react/chat/12`, key `lorebook@chat:12` -> three `data-ui-lorebook-region` panes and the attachment strip reading chat 12's `lorebook_refs`; key `lorebook@chat:abc` and a chat-less key -> `data-ui-state="empty"`, no workspace, key intact; popout document (`location.pathname = "/react/window/lorebook"`) -> `data-ui-editor-host="popout"` + the guarded Close; the draft id is the instance key (`isTabDirty("lorebook@chat:12")` true after an edit, `isTabDirty("library:lorebook")` false); a dirty `tabs.close(key)` is refused and a clean one removes the tab (the `createRowStore` + `createTabRegistry` double from `editor/leave-guard.test.tsx:123-146`); `windowActions(manager, key)` disables Pop out while dirty and `openSurface({kind:"lorebook", chatId:12}, "popout")` answers `"rejected"` |
| `library/pages/library-page.test.tsx` (extend) | the page still mounts `data-ui-editor-host="page"` and closes through the landing route; `library:lorebook` is still its draft id |
| `surfaces/matrix.test.ts` | unchanged and green: 13 rows, `lorebook` row data untouched |

**Verification.** From `webui/`: `cmd /c npx tsc -p app-react --noEmit`; `cmd /c npm run test:react -- src/surfaces src/library src/editor src/windows`; then the full `cmd /c npm run test:react`; `cmd /c npm run build:react`; docsgen from `server/` `go run ./cmd/docsgen -root .. -check` (`scripts/docs.ps1` is execution-policy blocked here). `sizes.test.ts` scans `src/surfaces/**` for numeric `width:`/`height:` literals: the body uses neither.

**Invariants (P5.7).**

- One library content path: the page and the window both render `LibrarySurfaceDef.render` through `LibrarySurfaceHost`; no second lorebook component.
- One draft/guard id per host: the page uses `library:lorebook`, a window uses its instance key; the two never share a dirty verdict, a channel id, or a sheet.
- The window body resolves its chat from `parseSurfaceInstance(windowKey)` only; it never reads `location.search`, never redirects, and never pushes a route.
- A dirty entry blocks every close path through the registry's `assertCanLeave`, and blocks Pop out at both P5 entry points; `WindowManager.popout` keeps its signature.
- No new `Alert`/`Modal`/splitter/virtualizer/scroll owner: the workspace's three regions stay the only pane scrollers.
- The registry row changes one field; `matrix.test.ts` stays 13 rows.

**Recorded limitations (not silently dropped).**

- The popout's frame X and a master-initiated popout close stay inert (C-11/C-27, a P2 gap); the guarded path is the shell header's Close plus the `beforeunload` prompt.
- Window selection is not restored: the instance key has no book segment (O-4) and `surfaces/<key>` state (`surface-state.ts`) is still unbuilt, so a reopened window starts at the books level.
- The page and a window can both hold a dirty draft of the same entry; the second Save gets the A-12 409 and the standard Reload/Overwrite choice. `Ctrl/Cmd+S` also saves only the first registered draft in the document (`key-scope` runs the first matching binding); the window's own footer Save is unaffected.
- The `lorebook` body lands in the entry's shared chunk because the library page already imports all four surfaces (C-26); no chunk split is claimed.
- `useAuthStatus` adds one `/auth/status` read in a popout document that never showed a library page; it is the shared `["auth","status"]` key and never blocks.

**P5.7 landing notes (2026-12-14).** Verification: `tsc` clean; scoped `src/library src/surfaces src/editor src/windows` 82 files / 675 tests; full `test:react` 273 files / 2364 tests; `build:react` exit 0 with `lorebook-*.js` 1.02 kB as its own async chunk and the entry at 1,882.55 kB / 576.34 kB gzip (the pre-existing >500 kB warning); docsgen `docs: up to date` plus the curated checks.

- Landed: `library/surface-host.tsx` (`LibrarySurfaceHost`), `LibraryPageBody` reduced to the page caller, `surfaces/bodies/lorebook.tsx`, the `lorebook` row's `load` swap, `LibrarySurfaceContext.chatId` (C-28), and the three new test files plus one page case.
- **The dirty close needed no wrapper (C-23).** `manager.close` ends in `tabs.close`, which already runs `assertCanLeave(key)`, so registering the draft under the instance key closes the frame X, the menu's Close, and Esc in one move; `windowActions` and `openSurface` gate Pop out from the same id. The brief's explicit `requestLeave(id, () => manager.close(key))` would have re-entered the sheet the registry just answered.
- **The page's close lost its double guard.** `EditorShell` runs `transfer.onClose` through `requestLeave(surfaceId, ...)` itself (`editor-shell.tsx:257-263,293-296`), and the page had nested a second `requestLeave` inside it. The nested call was unreachable (`leaving` was already set) and is gone; behavior is identical.
- **`LibrarySurfaceContext` carries values, not the document host (C-28).** `host: HostContext` was read for exactly one field and `uiId` for none, while a body can only obtain a `HostContext` through `useHost()`, which throws outside a router mount. The body would have been untestable and a popout's `chatId` is `null` anyway, so the context now carries `chatId: string | null`: the page passes `host.chatId`, the body passes `String(chatId)`, and `LorebookSurface` reads `chatIdOf(ctx.chatId)`.
- The body must be its own `[data-ui-surface="lorebook"]` root: `open.ts` renders the body under the window frame whose own root is `data-ui-surface="window:<key>"`, and the state-kit selector in section 5.3 names the surface id.
- `data-ui-ready` is a first-frame marker, not a books-read marker: the workspace's pane skeletons already answer loading, and threading a readiness callback through `LibrarySurfaceDef` would widen a P4B contract for one attribute.
- Identity assertions use the real seams rather than a dialog: `TabRegistry.close` (what the frame X ends in) refuses while dirty and succeeds after `clearDraft`, `windowActions` reports the Pop out entry disabled, and `openSurface` answers `"rejected"` before it touches the manager; the manager double only needs `subscribe`/`snapshot` because `guided/open.ts` and `surfaces/open.ts` observe the published port.
- The body's auth read is the page's own `["auth","status"]` key with a fail-closed default; it never blocks the workspace, so a slow or failing read cannot blank a 1100x760 editor.
- **O-10 is closed:** the `lorebook` row no longer loads `loadPlaceholder`, and the only remaining placeholder row is `settings` (D-5a-13). P6 parity has no open surface-body blocker from P5.

---

## 14. Verification

Scoped per phase, from `webui/`:

```powershell
cmd /c npx tsc -p app-react --noEmit
cmd /c npm run test:react -- surfaces media a11y settings/chat
cmd /c npm run build:react        # React only; optional local `build:classic` comparison, no Lit test target
```

Full close-out (after Phase 6):

```powershell
cmd /c npx tsc -p app-react --noEmit
cmd /c npm run test:react
cmd /c npm run build:react        # React only; E2E is P6's React-only harness
```

No Go command runs in P5: no server change is authorized. A server change discovered mid-phase is a defect that stops the phase.

Manual matrix (record pass/fail per row):

| Area | Checks |
|---|---|
| Viewports | 1920, 1600, 1440, 1280, 1080, 960, 900, 820, 768, 320 CSS px: rails, drawers, center guard, composer, no clipped primary |
| Containers | 220, 280, 320, 420, 480, 520, 640, 720, 760, 960, 1100: panel header, kebab, footer, list/detail switch |
| Windows | open at default size; move; resize (edge, keyboard 10/50 px, Home/End); dock; popout; two detail popouts coexist and reopen focuses the right one; focus return; restore after reload; shrink clamp; 5-window prompt |
| Intents | history popout jump focuses the master and scrolls to the turn; starred popout insert lands in the draft; media "Open turn" same; stale intent after a chat switch is dropped; settings popout tab switch stays in the window (`?tab=`) |
| Legacy | each of the 13 `?window=` values normalizes once; unknown keeps chat; `settings` tab aliases; `debug` sub-tabs drop cleanly |
| States | empty/loading/error+retry/stale/offline/locked for all 13 surfaces; no layout shift; no lost selection |
| Media | queued -> generating -> ready; error; 404; variants; lightbox open/close/arrows/zoom; inspector regenerate/delete; no nested scroll |
| History | search focused on open; live turn present with `Live` badge; 1 turn, 60 turns, 1000 turns; search; jump; sync gap; pinned behavior in the master unchanged |
| Party | add from the Combobox; immediate member config; remove (confirm); user row protected; badge count; "Party settings" opens chat settings at `tab=party` |
| Starred | insert; reorder; remove; missing; cap 24 |
| A11y | keyboard-only pass for every surface; focus return; skip links; `aria-expanded`; `aria-busy` on live tail; reduced motion; 200% zoom; contrast scheme |
| Cross-window | master + popout selection parity; one writer per entry; 409 retry path; no duplicate toast; no stale form without warning; popped-out rail placeholder |
| Chat switch | rail tabs rebind to the new chat with no tab accumulation; a pinned window keeps its original chat; `surfaces` state flushes and reloads |
| Chat settings | six tabs; one draft with six channels; tab switch does not prompt; dirty guard on close paths; popout blocked; save error; conflict; no duplicate bar; compression tab parity with the old inspector fields |
| Sync | edit selection in master -> popout shows it; edit in popout -> master shows it; a lorebook/party/favorites edit in one window refreshes the other via `DATA_CHANGED`; no write loop; offline keeps local value without corrupting the entry |

---

## 15. Risks

| Risk | Mitigation |
|---|---|
| Registry becomes a god object that every module imports | Keep it data-only; behavior lives in `open.ts`, `surface-state.ts`, `commands.ts`; components import `useSurfaceState`/`openSurface`, not the table |
| A later plan adds a per-surface size or legacy alias outside the table | Registry test greps for size literals and `?window=` string literals outside `legacy.ts` |
| Popout selection parity is skipped | `useSurfaceState` writes before popout and reads on mount; a test covers master -> popout -> master |
| Popout key and route params diverge (turn in the name, not in the URL) | Both derive from one `SurfaceInstance`; a test asserts `popoutKey` uniqueness and that `/window/turn-detail?chat&turn` round-trips |
| A cross-window intent applies to the wrong chat after a switch | The master validates `chatId` against the active chat and drops stale intents; a test switches chats between send and apply |
| Chat settings drifts into two save models | One draft + one Save; immediate writes are banned by a test that asserts `PATCH` is only called from `save()` |
| Media panel duplicates P3A inline media mutations | Panel is read+inspect; mutations stay on turn cards; a test asserts no regenerate action in panel rows |
| A11y pass becomes a late audit with structural fixes | Phase 6 patches attributes only; structural pieces (window roles, focus move) land with each surface in its phase |
| History browser reintroduces a second scroll | The browser window has its own scroll; it never touches the stream container; a test asserts the jump API is the only path |
| Reference tree drifts | Lit is a source reference only; the optional local `classic-dev` comparison is unsupported and never served, tested, or packaged; React suites are the only close-out |
| `@gfazioli/mantine-window` chrome conflicts with `role="dialog"`/focus | Verify in Phase 1 against the installed version; wrap the inner body instead of patching the library |
| Two documents write the same surface suffix and thrash | One live host per tab id; popout unmounts the in-app body; P1 409 retry capped at three; changed-suffix merge keeps unrelated surfaces independent |
| A sync middleware feeds persistence and loops (remote update -> write -> channel -> re-read) | Durable slices use `persist` + channel re-read only; any ephemeral sync slice is non-persisted, whitelisted, and self-echo filtered |
| `zustand-sync-tabs`/`shared-zustand` drift from zustand's API | Neither is on the durable path; if used, pin the version, keep the slice tiny, and gate adoption on a spike with a removal test |
| Moving compression out of the context inspector loses a capability | Compression tab is part of Phase 5 acceptance; context links to it; parity check names every current compressor field |

---

## 16. Resolved decisions

No item is left to implementation-time discovery. These were open in the first draft and are now decided; anything still external is an approval in section 17, not a design question.

| Item | Decision | Why |
|---|---|---|
| Party roster source | TanStack Query `['chat', id, 'party']` over `GET /chats/{id}/party`, seeded from the chat snapshot when it carries `party`, invalidated after mutations. Never Zustand, never two sources. | Server state has one home (Query); Zustand holds UI state only. |
| `surfaces/<key>` vs `windows/<key>` | `windows/<key>` is geometry; `surfaces/<key>` is selection/filters/search/collapsed groups. | Different write frequencies and consumers. |
| `surfaces/<surfaceKey>` rows | One row and one store per surface, addressed by `(ui_id, 'surfaces', <surfaceKey>, 'chat:<id>')`; lazy, hydrated by namespace and scope; a change writes only that row. | Per-row writes and revisions instead of one map rewritten on every selection; chat-scoped cleanup without key parsing. |
| Settings window tab identity | One in-app settings window; switching tabs keeps the window. Popout keys include `tab` because P1's key includes it; the same tab focuses, a different tab may open a second popout. | Matches the tab-transfer model; no second settings router. |
| History branch scope | Active branch only, with a branch badge and a branch filter. A branch tree is a later feature. | P3A's model has one active chain; a tree is a new data surface. |
| Debug legacy sub-tabs | Dropped; `?window=debug` lands on `tab=debug`. No `section` parameter. | Sub-panels are P4A content, not URL state; parity is the page, not its old anchors. |
| Ephemeral cross-window sync | None. Jump/insert/focus use `APP_INTENT`; data uses `DATA_CHANGED`. No synced store. | Two channels already cover the real needs. |
| Chat `BookType` | P4B's lorebook workspace must cover `chat` books; if it does not, that is a P4B widening request, not a second editor in P5. | The chat endpoint already scopes books by `chatId`; two editors would drift. |
| Chat switch with open windows | Rail tabs rebind; pinned windows keep their chat and stay open; no guard (no draft lives in a rail). | Only the chat-settings window holds a draft, and it is pinned to its chat. |
| Rail panel drafts | None. Party member config is immediate commands; party override lives in chat settings. | A draft in a rail cannot use the editor shell and would add a second guard host. |

---

## 17. Amendment requests

Client-layer or catalog rows only; the server, its routes, and its tests are untouched.

**Accepted by reviewer 2026-12-11:** R-1 (turn segment in the popout key), R-5 (P5 lands the `KeyScope` API), D-6 (Compression is a sixth chat-settings tab).

| ID | To | Issue | Request |
|---|---|---|---|
| R-1 | P1 (`host/popouts.ts`) | `popoutKey` = `{kind, chatId?, tab?}` cannot address one turn | Accept an optional `turn` and serialize `kind:chat[:tab][:turn<n>]`; the popout URL already carries `?turn=` |
| R-2 | P1 (8.8 catalog) | **RESOLVED by [ui-state-store.md](ui-state-store.md) 6:** `surfaces/<surfaceKey>` at `scope=chat:<id>` is one row per surface, writer = the single live host, 300 ms debounce; partial writes by R-22/S-08 |
| R-3 | P1 (`?window=` hook) | The hook point is named but has no signature | Consume `legacyWindowTarget(value, params): string \| null`; keep normalization idempotent |
| R-4 | P2 (`windows/window-manager.ts`) | Chrome lists Dock/Pop out/Expand unconditionally; `WindowRecord.host` is `'rail' \| 'window' \| 'page' \| 'popout'` while `TabHost` is `left\|right\|...` | Render transfers from `SurfaceDef.transfers`; align `host` to `TabHost`; when at `MAX_WINDOWS`, offer "Close the oldest" for surfaces without a rail |
| R-5 | P2 (`shell/key-scope.ts`) | File named, API undefined | Add the `registerShortcut/useShortcutScope/helpEntries` contract in section 11.3, or let P5 land it in Phase 1 |
| R-6 | P4A (`editor/` types) | `EditorSurfaceId = "settings:..." \| "library:..."` excludes chat-scope surfaces | Widen to a branded `string` (`chat:<chatId>:<name>`) so chat settings and party settings reuse `useDraft`/`ActionRegion` |
| R-7 | P3A (`stream-ui.ts`) | Pending scroll target is named but not exported | Export `requestJumpToTurn(chatId, boundaryId)` and `scrollToLatest(chatId)` as the only jump path |
| R-8 | P3B (composer state) | Starred insert needs a text-insert API; only prefs are exported | Export `insertComposerText(chatId, text)` that respects the draft and focus |
| R-9 | P4B (`guided`, lorebook) | Guided kind must be in the P5 table; lorebook window body needs a chat-scoped mount | Confirm `guided` is `route:false, popout:false`; export the lorebook workspace with a `chatId` prop and confirm `BookType` includes `chat` books |
| R-10 | Design spec 5.1 / must-build 12-13 | `SurfaceHost` and `CrossWindowChannel` are superseded; `A11yAnnouncer` has no owner | Rename `SurfaceHost` to `SurfaceFrame` + P2 `TabHost`; delete `CrossWindowChannel` (P1 sync + P3B job stream + Query); assign `A11yAnnouncer` to P5 |
| R-11 | Design spec 1.10 / 3.10 | "Lore & Notes" and "No notes yet" have no data model | Rename to "Lore"; remove the notes copy; keep starred lorebook entries in `starred` |
| R-12 | Design spec 4.5 / 2.11 | "Every window can dock back to a rail" is false for window-native readers | Dock only when the surface declares a rail host; keep one transfer model |
| R-13 | D-170 chat scope | "History, Regex" reads as an exhaustive chat tab list | Record that chat scope also hosts General, Party, Images, and Compression (existing capability); no IA change |
| R-14 | P2 (R-1) | **RESOLVED by [ui-state-store.md](ui-state-store.md) S-12/S-15:** one store per row, `persist` over a one-row adapter, `skipHydration` plus explicit `rehydrate()` before paint, no third-party sync middleware on durable rows, `UIStateClient` transport-only |
| R-15 | P3A/P3B (images) | Media panel needs paged images while inline media and job thumbnails already read image data | Confirm the one images Query key and whether it is paged; P5 extends that key with `before` instead of adding a parallel cache |
| R-16 | P1 (`host/sync.ts`) | Popouts must jump the master stream, insert composer text, and focus the master; no message type exists | Add one `APP_INTENT { intent: "jump" \| "insert" \| "focus", payload, sourceId }` message; the master is the only handler; ids/text only, no chat payloads |
| R-17 | P3B (`job-card`) | The Queue panel needs a compact row without forking the card | Expose `JobCard variant="compact"` (or a documented compact prop) with the same status vocabulary and actions |
| R-18 | P3A (`turns` selector) | History needs the same ordinal numbering as the stream, including the greeting | Export one `ordinalFor(turnKey)`/`selectTurnIndex` helper and return the boundary id with each search result so the browser can jump |
| R-19 | P4A (`SurfaceNav`) | Real anchors navigate a window/popout host out of its route (`/settings/<tab>`) | Add a host-aware mode: `?tab=` links inside a window/popout, page href retained for middle-click/new-tab |
| R-20 | P2 (`shell/tabs`) | A rail tab hosted in a popout must render a placeholder, not an empty panel | Expose the placeholder slot with `{ title, focus, dock }` callbacks so P5 does not build rail chrome |
| R-21 | P1 (`host/sync.ts`) | Library/party/favorites/image edits made in one window leave another stale (`refetchOnWindowFocus:false`) | Add `DATA_CHANGED { domain, chatId?, sourceId }` (no records) for `chat-settings`, `lorebook`, `party`, `favorites`, `images`, `characters`; receivers invalidate matching Query keys; no `chat` domain |
| R-22 | P1 (write path) | **RESOLVED by [ui-state-store.md](ui-state-store.md) S-08:** an optional RFC 7396 `patch` fields on the same `PUT`; `json_patch` runs inside the revision-checked statement; the result is capped by `bytesPerUI`; no second `PATCH` route |
| R-23 | P1 (bulk write) | **RESOLVED by [ui-state-store.md](ui-state-store.md) S-09:** batch read kept (boot, chat switch); bulk write deleted for lack of a consumer; reset is `DELETE /ui-state/{ui}` |

---

## 18. Handoff

- **Review gate:** approve the registry contract (section 5), the surface table (section 6), the legacy map (section 7), and the amendments in section 17.
- **Next session:** P6 (`ui-cutover.md`). P5.7 (the lorebook window body, O-10) landed 2026-12-14 (Phase 7), so no surface body blocks parity; P6 reads this page's sections 6, 7, 10, 12, 14 for the parity checklist, the legacy alias retirement list, the viewport matrix, the state matrix, and the verification commands, plus design spec 5.7 and D-010.
- **For P6 parity:** every legacy `?window=` value must resolve; every surface in section 6 must exist with its states; the window transfer matrix and the a11y pass are the parity gates; Lit stays a source reference until cutover (optional local `classic-dev` comparison only) and is not a test target.
