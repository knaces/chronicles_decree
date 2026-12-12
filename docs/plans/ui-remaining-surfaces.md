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

- Normalization is idempotent and runs once before the router mounts (P1 `normalizeLegacyRoute`); P5's `legacyWindowTarget` is pure and table-driven.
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

### Phase 3 - Media family: panel, lightbox, inspector

**Files**

- `src/media/{lightbox.tsx, media-slides.ts, media-inspector.tsx, media-facade.ts}`
- `surfaces/media/{media-panel.tsx, media-turn-group.tsx, media-tile.tsx, media-queries.ts}`
- Integration edits: P3A `media-block.tsx` calls `openMediaLightbox` + `MediaInspectorDialog`; P3B `job-card` thumbnail calls `openMediaLightbox` (no local viewer).
- Tests: `media/*.test.tsx`, `surfaces/media/*.test.tsx`.

**Invariants**

- One fullscreen viewer; `LightboxHost` mounted once; slides built from `ImageView[]`.
- Reserved aspect ratio on every tile/block; no layout shift when an image loads.
- Inspector does not persist overrides; regenerate creates a variant; delete confirms with the image id.
- Panel is read-only for turn mutations; it deep-links "Open turn" instead.
- Paging uses the `before` cursor; no duplicate image cache key beside P3A's stream rows.

**Exit:** every spec 3.9 state is reachable; lightbox opens from panel, inline media, and job thumbnail; no nested scroll.

### Phase 4 - Chat readers: history, turn details, context, starred

**Files**

- `surfaces/history/{history-browser.tsx, turn-index.tsx, history-search.tsx, jump.ts}`
- `surfaces/turn-detail/{turn-detail.tsx, overview.tsx, prompt-section.tsx, system-rows.tsx, raw-json.tsx}`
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

**Files**

- `a11y/{announcer.tsx, focus-return.ts, skip-links.tsx, landmarks.tsx, reduced-motion.css}`
- `surfaces/key-map.ts` (P5 shortcut registrations + help entries); the `shell/key-scope.ts` API landed in Phase 1.
- Attribute patches: P2 shell/rail toggles, P5 surfaces.
- Docs: `docs/subsystems/ui.md` (owner rows: `surfaces/`, kind table, chat settings host, a11y modules, key scope), `docs/subsystems/ui-styling.md` only if the reduced-motion layer note is needed, this page's phase checkboxes.
- Tests: `a11y/*.test.tsx`, `surfaces/key-map.test.ts`, plus the closed-state matrix sweep.

**Invariants**

- One announcer; no second live region for status text.
- Focus returns to the trigger/tab on every close path; `Esc` closes one layer.
- Every window is a labeled non-modal dialog; every rail is a labeled nav; skip links are first.
- One global reduced-motion rule; no caret blink; no smooth scroll under reduced motion.
- Help sheet matches the registry; no hand-written shortcut list.

**Exit:** the section 10 matrix and section 14 manual list pass; docs updated in the same change.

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
- **Next session:** P6 (`ui-cutover.md`) reads this page's sections 6, 7, 10, 12, 14 for the parity checklist, the legacy alias retirement list, the viewport matrix, the state matrix, and the verification commands, plus design spec 5.7 and D-010.
- **For P6 parity:** every legacy `?window=` value must resolve; every surface in section 6 must exist with its states; the window transfer matrix and the a11y pass are the parity gates; Lit stays a source reference until cutover (optional local `classic-dev` comparison only) and is not a test target.
