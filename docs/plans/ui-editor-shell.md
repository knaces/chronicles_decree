# Editor shell, dirty state, and settings IA (P4A / D-166 + D-170)

**Status:** APPROVED (integration lock I-26..I-31, 2026-12-11). No source, TSX, CSS, or migration is authorized until the implementation sequence in [ui-integration-lock.md](ui-integration-lock.md) reaches P4A.

**Session:** P4A of [ui-refactor-roadmap.md](ui-refactor-roadmap.md). **Design contract:** [ui-design-spec.md](ui-design-spec.md) 1.8, 2.8, 2.9, 3.8, 4.7, 5.2. **Problem statements:** [ui-layout-save-state.md](ui-layout-save-state.md) (D-166), [settings-ia-reorg.md](settings-ia-reorg.md) (D-170). **Consumes:** [ui-state-store.md](ui-state-store.md) 6, 13; [ui-host.md](ui-host.md) 7, 9; [ui-foundation.md](ui-foundation.md) 7, 8, 13.2, 13.3, 14.

**Owns:** the one editor shell (header / optional section tabs / body / footer), the single action region, content bounds, editor surface identity and host transfer, the `DraftController` baseline, the leave guard on every close path, `beforeunload` policy, conditional-write conflict handling, the D-170 tab map and settings navigation, named theme-variant management in Appearance, and the collection workspace base (icon rail / list / detail, 760px switch).

**Does not own:** collection-specific editors and their row/field content (P4B); chat settings behavior and its tab set (P5); guided split view (P4B); the theme token pipeline, shell, rails, tab registry, windows, z-index, and overlay contracts (P2); router grammar and popout lifecycle (P1); parity/cutover (P6). Two storage/server shapes are requested as amendments rather than owned here: the `theme` entry's variant envelope (A-11) and the narrow `updatedAt` write token (A-12).

---

## 1. Goal

Every editor-family surface in the React UI is one shell with one action region, one dirty baseline, and one guard behavior, and settings is one navigable family with the D-170 information architecture.

**Exit criteria.**

- A page cannot render its own footer, save bar, or primary Save: the shell renders the only action region from the page's declaration. Two action bars for one scope are structurally impossible, not merely discouraged.
- Dirty state is a baseline diff per channel, never "a field was touched", and every surface registers `registerDirtyPredicate` + `registerSaveHandler` with the P2 tab registry.
- Every close path (15 in section 4.7) runs the same Save / Discard / Stay guard; `beforeunload` exists only while a draft surface is dirty.
- The same surface, with the same draft, can be a page, an in-app window, or a popout; the host changes, the surface id and controller do not.
- Settings renders from one tab map; no second list of tab ids exists in the React app.
- Collections collapse from list/detail to list -> detail at a 760px **container** width, in a page, a window, or a popout.
- The shipped Lit UI is untouched. Lit remains the shipped default until the D-169 server changes land; afterward it is a source reference only, not served, tested, or promised runnable.

## 2. Reused primitives and verified anchors

### 2.1 Reused (do not rebuild)

| Need | Reuse | Note |
|---|---|---|
| Tab identity, single instance, keep-alive, close/move | P2 `TabRegistry` (`ui-foundation.md` 8) | one host per tab; `move` calls `assertCanLeave` |
| Guard dialog UI | P2 `discardGuard` (`ui-foundation.md` 13.2, F-14) | amended in 12.1; P4A supplies predicate + save |
| Window chrome, resize, bounds, z-order | P2 `WindowManager` (`ui-foundation.md` 11, F-11) | editors disable Dock (4.4) |
| Overlay Esc order | P2 `overlay-stack` (F-20) | a guard sheet is the top layer |
| Nav / action buttons / badges / dividers | Mantine `Button`, `ActionIcon`, `Badge`, `Divider`, `Text`, `Group`, `Stack`, `ScrollArea`, `Splitter` | no new visual language |
| Field state, validation, dirty compare | `@mantine/form` (`isDirty(path)`, `setInitialValues`, `validate`) | spec 0.4 already names it; do not hand-roll deep equal |
| Command palette entries | P2 `registerSpotlightActions` | P4A registers "Open Settings: <page>" for visible pages only |
| Settings / editor persistence | P1 `UIStateClient` + P2 per-row `zustand` stores (`theme/active`, `layout/shell`, `prefs/<name>`) | no new row address; see [ui-state-store.md](ui-state-store.md) 6 |
| Profile config writes | `state/profile.ts` `patchProfile` / `saveUserConfig` ported to Query mutations | `PATCH /user`, `saveUserConfig` merge semantics |
| Virtualized list | `@tanstack/react-virtual` (spec 0.4) | collections only, never the chat stream |
| Toast/inline status | `@mantine/notifications`, P2 state kit | commands report inline first |

### 2.2 Current-state anchors (Lit, verified)

| Fact | Anchor |
|---|---|
| Settings has no shared shell; 12 flat tabs, no groups | `components/settings/settings-tabs.ts:67-80` |
| Generation panes are a second nav row inside one tab | `settings.ts:189-208` |
| Tab ids live in 5 parallel lists; `SETTINGS_TAB_IDS` omits `defaults`; `applyInitialTab` sets `generation`, which is not a tab | `router.ts:29-46`, `state/windowing.ts:43-46`, `settings-tabs.ts:67-80`, `settings.ts:161` |
| Chat settings `regex` tab missing from `ChatSettingsTab`; its deep link is dropped | `chat-settings.ts:23-28`, `router.ts:49` |
| Per-tab max widths 620/640/720/760/820/860/960/980/1180; two tabs unbounded | `settings-system.ts:26`, `settings-history.ts:25`, `settings-defaults.ts:68`, `settings-shared.ts:25`, `settings-images.ts:52`, `settings-scroll.ts:34`, `settings-debug.ts:39`, `settings-appearance.ts:43`, `settings-regex.ts:28`, `settings-quick-replies.ts:59`, `settings-connections.ts:143` |
| Duplicate action bars: profile save bar twice + reset block + seed reimport; universe/character editor bar plus a library bar | `settings-profile.ts:183-194`, `:736-748`, `:726-733`, `:551-589`; `universe-library.ts:401-411` + `universe-editor.ts:920-922`; `character-library.ts:427-436` + `character-editor.ts:482-486` |
| Save unreachable without scrolling (inline, non-sticky) | `settings-generation.ts:193`, `settings-compression.ts:444`, `settings-regex.ts:94`, `settings-scroll.ts:265`, `settings-system.ts:125` |
| Appearance autosaves on a 400 ms debounce; debug toggles write immediately; siblings require explicit Save | `settings-appearance.ts:107,121-127`; `settings-debug.ts:127-129` |
| Only `settings-defaults` has a real baseline; history/images pass hardcoded `dirty: true`; `SparseOverrides.dirty` is touch-based | `settings-defaults.ts:159-163`; `settings-history.ts:84`; `settings-images.ts:193`; `state/overrides.ts:84-86` |
| No `beforeunload` anywhere; no `Ctrl+S`; no `409`/compare token on profile writes | repo-wide (absent); `api/client.ts:686` |
| Dialog primitives: singleton `confirmAction`, `ui-dialog` with `closeOnBackdrop=false` | `overlays/prompt-dialog.ts:217`; `ui/ui-dialog.ts:132-133` |
| One shared editor shell exists for Connections only | `connection-editor-views.ts:55-74` |
| Library shell: sidebar 220-560 splitter, detail head/body, **no footer**; stacks at 780px via media query | `library-shell.ts:119-136`; `ui/styles.ts:633-644` |
| Library selection change silently discards edits; no dirty flag anywhere | `universe-library.ts:136-156`; `character-library.ts:246-250` |
| Guided wizard: 820px breakpoint, footer holds Cancel only, Save lives inside the Review panel | `guided-wizard.ts:102-115,283-291,749-777` |
| Collection-scale breakpoints are inconsistent: 780 / 760 / 700 / 820 / 860 | `ui/styles.ts:633`; `regex-rules-editor.ts:263`; `settings-quick-replies` (700); `guided-wizard.ts:283`; `settings-connections.ts:541` |

## 3. Decisions

| ID | Decision | Rationale / rejected alternative |
|---|---|---|
| E-01 | **One shell, no footer slot.** `EditorShell` renders header, optional section tabs, optional nav, body, and the action region itself. Pages receive no footer or header props. | Structural prevention of the duplicate-bar class of defect. Rejected: convention plus review. |
| E-02 | **Pages are declarations, not layouts.** A page supplies `{ bounds, channels, sections, commands }`; the shell owns geometry, status, and actions. | Removes per-tab `max-width` and inline save bars by construction. |
| E-03 | **Dirty = baseline diff per channel.** `@mantine/form` holds values and initial values; `form.isDirty(channelPath)` is the only dirty source. | Spec 3.8 / 4.7. Rejected: `SparseOverrides.dirty` (touch-based), hardcoded `dirty: true`. |
| E-04 | **One surface id across hosts.** Draft state lives in a zustand slice keyed by surface id, not in the component, so a host transfer re-renders without losing the draft. | Spec 1.8 surface-transfer rule; P1 H-12. |
| E-05 | **Editors never dock to a rail.** `allowedHosts = page \| window \| popout`; the window title bar for editors shows Expand / Pop out / Close and no Dock. | A 260px rail is not an editor. Rejected: relying on the user not to dock. |
| E-06 | **A dirty surface cannot pop out.** Pop out is disabled while dirty with a tooltip. | Cross-document draft sync is a separate feature; a popout that silently shows committed state while the master holds a draft is worse than a disabled button. |
| E-07 | **Dialogs are not a transfer host.** A dialog hosts prompts and creates of at most 7 fields with no tabs; a longer form is a window. | Spec 2.11 forbids a modal for a long editor; spec 4.6 forbids modal-in-modal, so the guard runs as an in-place step. |
| E-08 | **One guard sheet, everywhere.** `discardGuard` is the only unsaved-change UI; destructive deletes use `confirm`, not `discardGuard`. | One vocabulary. Rejected: per-page "discard changes?" strings. |
| E-09 | **`beforeunload` only for editor drafts.** Composer drafts are persisted per chat and never arm the unload guard. | Avoids nagging while typing; spec 4.7. |
| E-10 | **Three content bounds.** `form` 760, `page` 960, `fill` 100%; a page declares one and cannot set `max-width`. | Spec 1.3/1.6 + D-166 "per-tab drift is a defect". |
| E-11 | **Settings nav is a grouped page list, not a 40px tab strip.** | 19 pages do not fit a strip; the nav is chrome, not a collection. See 12.1 A-1 and 13. |
| E-12 | **Channels are the save unit, one Save button.** A merged tab (Chat Config) has two channels with two baselines and one save. | Handles the two-store merge (profile config + `theme` entry) and partial failure honestly. |
| E-13 | **Commands are not drafts.** Delete, duplicate, test, upload, reorder, default-role star, and safe-mode toggle write immediately and report inline; they have no dirty state. | Resolves "one save model" without forcing every click into a form. |
| E-14 | **One 760px container breakpoint** for editor and collection compact mode; 780/820/860/700/1100 values are superseded. | Container query, so a window or popout switches at the same width. |
| E-15 | **One tab map.** `settings/tab-map.ts` is the only list of settings ids; nav, router validation, Spotlight entries, and popout `?tab=` all read it. | Kills the five-list drift (2.2). |
| E-16 | **`Ctrl/Cmd+S` saves when dirty and is scoped to the editor**, via P2 `KeyScope`; `Esc` closes the surface through the overlay stack. | Spec 4.8. |
| E-17 | **Named theme variants.** Appearance manages up to 12 per-profile themes stored inside the `theme/active` row; token edits and Apply are the draft, Save as copy / Rename / Delete / Restore shipped are commands. | The row is scoped per profile file and `ui_id`, so variants are already per profile/UI and never cross users ([ui-state-store.md](ui-state-store.md) 6). Copy-to-new is the backup/experiment primitive that makes explicit save safe. Storage shape is A-11. |
| E-18 | **Conditional writes use a server-issued `updatedAt` token; no content re-read, no last-write-wins.** | One optional field per write route plus one 409 path. UI-state rows are conditional today with an integer `revision` ([ui-state-store.md](ui-state-store.md) S-08), so the client contract is the same shape. Server work is A-12 and gates only the conflict UI. |

## 4. Base layer (`src/editor/`)

### 4.1 `EditorShell` anatomy

```text
+------------------------------------------------------------------+
| HEADER 56   title + scope badge            transfer actions | ... |   never Save
+------------------------------------------------------------------+
| TABS 40     section tabs (entity editors only, one level)         |   optional
+----------------+-------------------------------------------------+
| NAV 180-240    | BODY  scroll owner (or panes own scroll)         |   nav = settings only
| grouped pages  |  content bound: form 760 / page 960 / fill       |
+----------------+-------------------------------------------------+
| FOOTER 56   status | destructive            Cancel/Close | Save    |   ActionRegion
+------------------------------------------------------------------+
```

- Grid: `grid-template-rows: auto auto minmax(0,1fr) auto`, `height:100%`, `min-height:0`, `min-width:0`. One region per surface, `100dvh` inherited from the shell (P2).
- Header: `56` (compact `48`), `min-width:0`, title truncates, scope badge (`Profile` / `Chat` / `Admin`), transfer actions, overflow menu for T2 (`duplicate`, `export`, `copy id`, `reset`). Header never renders Save.
- Section tabs (`40`): only for entity sections (universe/character). Never two strips; never a strip plus a nav.
- Body: the only scroll owner when `scroll: "body"`; `padding: 16/24`; content bound centered with `margin-inline: auto`. In the collection variant the body does not scroll (6).
- Footer: `56`, fixed, rendered by `ActionRegion` (4.2). `border-top: 1px var(--ui-border)`.

**Invariants.**
- Exactly one action region at most per mounted surface: one for a draft surface, none for a `command`/`readonly` surface that declares no destructive action (the footer track collapses); asserted in `editor-shell.test.tsx`.
- No page module renders `Button variant="filled"` for a save, a `<footer>`, or a `max-width` (`bounds.ts` is the only place a width is applied).
- The shell is layout-only: it imports no channel, no writer, no page.

### 4.2 One action region

| Position | Content |
|---|---|
| Left | `SaveStatus` (dirty dot + "Unsaved changes" / muted "All changes saved" / "Saving..." / "Saved" 2 s / error line), then `Divider`, then the destructive action (`Delete`) |
| Right | `Save` (filled primary); `Cancel` (ghost) appears only when dirty and runs the guard |
| Above | inline `Alert` for save error / validation summary / conflict (never a toast-only failure) |

- Save states: clean -> disabled; dirty -> enabled; saving -> spinner replaces the leading icon, label unchanged, second save blocked, fields stay editable; saved -> "Saved" for 2 s then clean; error -> dirty remains, Alert with Retry and a copyable request id.
- `Cancel` when dirty opens the same guard sheet (Save / Discard / Stay) instead of discarding silently; it is not a second vocabulary.
- Validation failure: Save disabled, "N fields need attention", focus moves to the first invalid field on save attempt.
- Destructive: danger text on the left behind a `Divider`; below a 560px container it moves into the header overflow menu so the primary row stays `Cancel` (only when dirty) + `Save`. Never icon-only primary; never two filled buttons.
- `Ctrl/Cmd+S` triggers `save()` through `KeyScope`; the shortcut is suppressed inside `contenteditable` except `Ctrl/Cmd+S` itself.
- A clean surface has exactly one close affordance (the header or the window title bar); the footer never adds a second Close. `Cancel` exists to abandon edits, so it exists only while the surface is dirty.

### 4.3 Content bounds (`bounds.ts`)

| Bound | Value | Used by |
|---|---|---|
| `form` | `min(100%, 760px)` | System, Connection roles, Queue, Images, Compression, Scroll, About, Profile & account |
| `page` | `min(100%, 960px)` | Chat Config, Defaults, Debug, Backup |
| `fill` | `100%` | collections, libraries, Users, any pane split |

- Gutter: `24` page padding at container >= 760, `16` below; nav gutter is separate.
- Prose/help: `64ch`; dialog body `56ch`; table cells truncate with a tooltip (spec 1.6).
- `bounds` is a required field of the tab map entry, so a page cannot omit or invent one. A test asserts each page's bound is applied by the shell and appears nowhere in the page module.

### 4.4 Surface identity, hosts, transfer

```ts
type EditorSurfaceId = `settings:${SettingsTabId}` | `library:${LibraryKind}`;

interface EditorSurfaceDef {
  id: EditorSurfaceId;
  title: string;
  icon: ReactNode;
  scope: "profile" | "chat" | "admin";
  allowedHosts: ("page" | "window" | "popout")[];   // never "rail"
  bounds: "form" | "page" | "fill";
  saveModel: "draft" | "command" | "readonly";   // the form model
  commands?: boolean;                           // immediate actions also present (4.11)
  render(): ReactNode;
}
```

| Host | Open by | Chrome owner | Transfer controls |
|---|---|---|---|
| `page` | route `/settings/<tab>`, `/library/<kind>` | `EditorShell` header | Open in window, Close |
| `window` | `TabRegistry.open(id, "window")` | P2 window title bar **replaces** the shell header (title, badge, transfer, close) | Expand to page, Pop out, Close; **no Dock** |
| `popout` | P1 `openPopout({ kind, tab })` | compact shell header | Close (guarded) |
| `rail` | rejected for editors (`allowedHosts`) | - | - |
| dialog | `modals.open` for prompts / creates (E-07) | `Modal` | none |

- **Single instance:** `open(id)` on an open surface activates and focuses the current host; never a second instance, never a second window.
- **Transfer mechanics:** `move(id, host)` runs `assertCanLeave` first, writes one debounced record (`tabs` + `windows`/`popouts`), and re-renders the host. Page -> window navigates **replace** to the previous workspace route so Back does not reopen the page; window -> page pushes `/settings/<tab>` so Back returns to the workspace.
- **Draft survival:** the controller state lives in `draft-store.ts` keyed by `surfaceId` (E-04); a host transfer unmounts the tree without losing the draft. Same-document transfers are lossless; popouts require clean (E-06).
- **Page host requirement:** the workspace route underneath stays mounted while a page surface is open (settings is an overlay route, not a replacement). P1 owns the router mechanism (12.1 A-7); P4A's only requirement is that the chat workspace must not unmount.
- **Transfer controls are rendered by host, not by the page** - a window-hosted editor renders no shell header at all (the title bar substitutes), so no duplicate title and no duplicate controls.
- **Close restores focus and reading position:** focus returns to the opener (nav item, Spotlight result, menu item, tab); closing a page surface pops the route and restores the workspace scroll and composer focus (spec 4.6, 4.9).

### 4.5 Dialog surfaces

- Allowed: confirm, prompt/rename, destructive confirm with typed name, and creates of <= 7 fields with no tabs.
- The modal footer is an `ActionRegion` variant (no dirty dot, no Delete separation).
- Dirty dialog close (Esc, backdrop, X) runs the guard **in place**: the body is replaced by a "Save changes?" step with Save / Discard / Stay, same modal (E-07, spec 4.6).
- `closeOnBackdrop` is false whenever the dialog is dirty or destructive.
- Promotion: a create form that grows past 7 fields is moved to a window, not stretched inside the modal.

### 4.6 `DraftController` (baseline + registration)

```ts
interface DraftChannel<T> {
  id: string;                 // "history" | "appearance" | "values"
  load(): Promise<{ value: T; token: string }>;   // token = server updatedAt or integer revision (4.10)
  writer(next: T, token: string): Promise<{ value: T; token: string }>; // server echo + new token
  validate?(next: T): FieldErrors | null;
}

useDraft(surfaceId, channels): {
  values, setValue(channelId, path, value),
  isDirty, dirtyChannels,
  status: "clean" | "dirty" | "saving" | "saved" | "error",
  conflict, saveError,
  save(): Promise<"saved" | "invalid" | "error" | "conflict">,
  discard(channelId?),
  reload(channelId),
  canSave
}
```

- **State:** one zustand slice `drafts[surfaceId][channelId] = { values, initial, token, status }`; the component only binds. `@mantine/form` per surface, nested channel paths (`history.*`, `appearance.*`).
- **Dirty:** `form.isDirty(channelPath)`; a channel is dirty when its subtree differs from its initial. No touched flags, no store-level `isDirty`.
- **Registration:** on mount, `registerDirtyPredicate(surfaceId, isDirty)` and `registerSaveHandler(surfaceId, save)`; on unmount, unregister by owner token. Registration is idempotent and ref-counted so StrictMode double-mount cannot drop or duplicate a predicate (12.1 A-8).
- **Baseline advance:** on success, `form.setInitialValues(mergePath(initialValues, channel, serverEcho))` and `token = response.token` - the server echo always becomes that channel's baseline, and it becomes the live value too when the user did not edit during the write (reference identity against the exact value handed to the writer), so an untouched channel goes `saved` then `clean` and server-derived fields (`updated_at`, an integer revision) never pin it dirty. No deep merge: the controller stays reference-identity based.
- **Concurrent edit during save:** the controller snapshots values at save start; if the user edited during the write, the baseline advances to the server echo and the surface stays dirty. No silent clobber of keystrokes.
- **Serialization:** one save in flight per surface; a second `save()` while `saving` is a no-op (not a queue).
- **Save writes only dirty channels.** A clean channel is never rewritten, so it cannot bump a revision or a row timestamp another window is holding.
- **Token is opaque.** A channel carries a UI-state row `revision`, a row `updatedAt`, or a file-envelope `updated_at`; the writer serializes it and maps both 409 shapes to one `ConflictError`. No controller compares tokens itself.
- **Selection changes need their own guard entry point:** `assertCanSwitch(surfaceId, nextKey)` runs the same sheet but resolves to `switch` (save/discard then select) or `stay`. It is not `assertCanLeave`, because the surface does not unmount.
- **Scroll/focus:** the shell resets body scroll to top on surface open and on channel `reload`; it never resets on save.

### 4.7 Leave guard: every close path

`assertCanLeave(surfaceId)` -> `discardGuard` (Save / Discard / Stay) -> resolves `"save" | "discard" | "stay"`; `save` resolves to `stay` if the write fails. A module-level lock allows one guard at a time; a second request focuses the open sheet.

| # | Path | Entry point | Mechanism |
|---|---|---|---|
| 1 | Header Close | `EditorShell` | `assertCanLeave` -> unmount/route pop |
| 2 | `Esc` | P2 `overlay-stack.top()` | same as 1 |
| 3 | Settings nav -> another page | `SurfaceNav` | router `useBlocker` |
| 4 | Browser Back / Forward | router | `useBlocker` |
| 5 | App route (open chat, landing) | router | `useBlocker` |
| 6 | Close a window-hosted tab | `TabRegistry.close` | registry delegates to the predicate |
| 7 | Page -> window transfer | `move` | `assertCanLeave` before any record write |
| 8 | Window expand / pop out | `WindowManager` -> `move` | same as 7 |
| 9 | Popout closed by the user | popout `pagehide`/close | child runs the guard, then posts `POPOUT_CLOSED` |
| 10 | Popout closed by master | P1 `POPOUT_CLOSE_REQUEST` | child either closes or replies `POPOUT_CLOSE_BLOCKED` |
| 11 | Switch UI | P1 `switchUi({ guard })` | `assertCanLeaveAll` |
| 12 | Reload / browser close | document | unload guard, only when dirty (4.8) |
| 13 | Logout | app menu | `assertCanLeaveAll`; a 401 mid-edit keeps the draft and shows the auth gate |
| 14 | Collection selection change | `CollectionWorkspace` | `assertCanSwitch` (4.6): guard the detail's channel; Stay keeps the selection |
| 15 | Delete succeeds | command | closes the surface with `force`; no guard |

- **Multi-dirty** (`assertCanLeaveAll`, used by 11 and 13): one sheet listing the dirty surfaces by title, with Save all (sequential, stops on the first failure and names it) / Discard all / Stay. Never a chain of 3 dialogs.
- **Guard during save:** while `saving`, the sheet opens in a "Saving..." state with buttons disabled; when the write settles it returns to the normal choice.
- **Guard while invalid:** Save is disabled with "Fix N fields to save"; the sheet offers `Review` (Stay + focus first invalid), plus Discard and Stay, so the user is never trapped.
- **No guard on `discard`-initiated closes:** choosing Discard in the sheet performs the close/transfer directly; the sheet does not reopen.
- **Unregister before unmount, after commit:** the controller unregisters in a layout-effect cleanup and the shell sets a `leaving` flag, so the guard cannot re-enter on its own unmount.

### 4.8 `beforeunload` and unload guard

- One document-level listener (`unload-guard.ts`) installed when `dirtySurfaceCount` transitions `0 -> >0`, removed when it returns to `0`. P1 `installUnloadGuard(isDirty)` is the popout-side wrapper; both read the same composed predicate.
- The predicate is `TabRegistry.hasDirtySurface()`. Composer drafts, filters, scroll, and selection never arm it (E-09).
- Handler: `event.preventDefault(); event.returnValue = ""` and nothing else. No custom copy (browsers ignore it).
- Suppressed after a successful save+close (`leaving` flag) so the guard does not fire during an intentional navigation.
- Pending UI-state row writes still flush on `pagehide` ([ui-state-store.md](ui-state-store.md) 12); the unload guard is a warning, not a flush hook.

### 4.9 Save outcomes

| Outcome | UI | State |
|---|---|---|
| `saved` | "Saved" 2 s, baseline advanced | clean for that channel |
| `invalid` | footer Alert with the field list, focus first invalid | dirty |
| `error` (5xx/network) | footer Alert + Retry + copyable id | dirty |
| `conflict` | "Changed elsewhere" Alert + Reload / Overwrite (4.10) | dirty |
| `ui_state_too_large` | trim notice naming the row, custom CSS trimmed first | dirty until the user accepts |
| Partial (2 channels) | the failed channel shows the error; the saved channel shows clean | dirty overall |

### 4.10 Conflict (conditional write)

A write is conditional on the row's server-issued token. The client never compares content, never re-reads before saving, and never silently wins. The contract is one narrow `updatedAt` token (A-12, replacing the withdrawn content-hash proposal); it is not a project-wide verification system.

| Writer | Token | Today | After A-12 |
|---|---|---|---|
| Profile config (`PATCH /user`), regex rules | `user` row `updated_at` | absent | additive column; `expectedUpdatedAt` in the body; mismatch -> `409 conflict` + current row |
| `api`, `connection`, `quick_reply`, `lorebook_book`, `lorebook_entry` | row `updated_at` | no usable token (`quick_reply` is unix seconds; lorebook timestamps are not returned) | additive RFC3339Nano or integer revision column; returned on read, bumped on write |
| Universe, character, promptbook | additive `updated_at` in the persisted JSON envelope | the file carries no token | first save writes it unconditionally; later writes send it |
| Secrets | excluded (write-only) | no token | unconditional write; the list reloads name/account |
| Users/account | excluded (last-write-wins) | no token | unconditional single-field role write |
| Per-UI `theme/active` row | integer `revision` ([ui-state-store.md](ui-state-store.md) S-08) | already conditional | unchanged |

- **Client:** `load()` stores `{ value, token }`; `save()` sends the token; a match writes and returns the new token, which becomes the channel's `token` and baseline. A token is never persisted across drafts - it is per channel, per load.
- **Mismatch:** `409` -> conflict state with "Changed elsewhere" and Reload (adopt the returned row, discard local) / Overwrite (resend without the token). Overwrite is the only path that writes unconditionally, and it is always a deliberate click.
- **Scoped reconciliation before any conflict is shown:** a 409 carries the current row. If the draft's own domain is unchanged in that row, another window edited a *different* domain of `user.config`; merge the draft onto the current row with the new token and retry once. Only a change inside the same domain raises "Changed elsewhere". A row-level token therefore never turns two unrelated settings pages into a conflict, and nothing is overwritten silently.
- **Per-domain timestamps are rejected** as the alternative: they need a schema change and a second token per page, while the 409 payload already carries what the client needs to scope the compare.
- **Token precision:** the column must carry sub-second precision (RFC3339Nano in SQLite TEXT) or an integer revision. A second-resolution timestamp lets two writes inside one second both match; a test writes twice in one second and asserts the second is rejected.
- **Legacy rows with a null token:** a DB row without the value, and a file envelope missing `updated_at`, are "unknown"; the first save is unconditional and returns a token. Do not block editing on a null.
- **`theme` variants** inherit the row's single `revision`: editing one item and adding a copy are both writes to `theme/active`, so they serialize on that revision (A-11).
- **Detection when idle:** if the surface is **clean**, an external change (`UI_STATE_CHANGED`, `DATA_CHANGED`, focus re-read) adopts the new baseline and token silently. If the surface is **dirty**, the change is held and shown as the conflict Alert; it is never auto-merged.
- **Reload is not destructive to the draft until confirmed:** the sheet names the channel and states that local edits will be replaced. `Esc` = Stay.
- **Validation runs before any overwrite**; an invalid draft cannot be pushed over a newer server row.
- **Only the A-12 writer list is conditional.** Every other entity stays unconditional and renders no conflict UI. Until A-12 lands the listed profile/entity channels are unconditional, so the conflict UI stays off for them (no alert with no 409 behind it) and the `theme/active` row is the only conditional writer. Do not ship a fake conflict state.

### 4.11 Commands (immediate writes)

`CommandButton` = an action that performs one write and reports inline: delete (after `confirm` with the name and blast radius), duplicate, test connection, upload/import, reorder, default-role star, safe-mode toggle, reset-to-shipped for one field.

- No dirty state, no Save button, no guard; the command is disabled while its own request is in flight (per-command, not per-page).
- Failure keeps the previous UI state and shows an inline error with Retry.
- A command that closes a surface (delete) closes with `force` and selects the next row.
- Commands never live in the footer's primary slot; they are section actions or row actions.
- The only autosave in the family is shell layout geometry (`layout` entry, P2 7.2, rails/tabs/windows) and the in-memory theme preview. Neither is a form, neither renders a Save button, and neither ever shares a surface with a draft channel.

## 5. Settings IA (D-170)

### 5.1 Tab map (`src/settings/tab-map.ts`)

This 19-row map is canonical (integration lock I-29). P4B adds only its four owned rows without changing the rest; P6 consumes the map and does not patch it.

| id | Label | Group | Scope | Save | Bounds | Owner / gate |
|---|---|---|---|---|---|---|
| `chat-config` | Chat Config | Profile | profile | draft (`history` + `appearance`) | page | P4A (merged, 5.5) |
| `defaults` | Defaults | Profile | profile | draft | page | P4A; lorebook default field gated on D-170 config |
| `compression` | Compression (browser) | Profile | profile | draft | form | P4A; legacy server rows render admin-only until the D-170 server split |
| `scroll` | Scroll & context | Profile | profile | draft | form | P4A |
| `connections` | Connections | Generation | profile | draft + commands | fill | **P4B** (collection) |
| `connection-roles` | Connection roles | Generation | profile | draft | form | P4A (renamed from Generation -> Defaults) |
| `queue` | Global queue | Generation | profile | draft | form | P4A |
| `images` | Image defaults | Generation | profile | draft | form | P4A |
| `quick-replies` | Quick replies | Data | profile | draft + commands | fill | **P4B** (collection) |
| `regex` | Regex rules | Data | profile | draft + commands | fill | **P4B** (collection) |
| `shared` | Shared folders | Data | profile | command | page | P4A; public folder admin-gated |
| `profile` | Profile & account | Account | profile | draft + commands | form | P4A |
| `about` | About | Account | profile | readonly + commands | form | P4A; system info admin-only |
| `debug` | Debug | Account | profile | draft + commands | page | P4A (toggles become a draft) |
| `system` | Server | Admin | admin | draft | form | P4A |
| `compression-server` | Compression (server) | Admin | admin | draft | form | gate: D-170 D2 server phase |
| `companion` | Companion | Admin | admin | command | form | gate: D-163 / D-170 companion work |
| `backup` | Backup | Admin | admin | command | page | P4A |
| `users` | Users | Admin | admin | draft + commands | fill | **P4B** (collection) |

- `chat-settings` is not in this map: it is P5's React window/popout; no Lit implementation is retained after D-169. `EditorShell` supports `scope: "chat"` for that later host.
- A page with `gate` is absent from the nav and not routable until the gate opens; a page with `owner: P4B` is absent until P4B registers it. Absent, not broken.
- Gated/absent pages never leave an empty group: the group header renders only if it has at least one visible page.
- **Compression parity rule:** the profile `server.*` rows stay in a collapsed "Server compression (moves to System)" section, rendered for admins only, until the D-170 server split lands. `compression-server` and `companion` stay gated at cutover; the split is post-cutover and not a cutover blocker. Non-admins never see the fields; removing them while the admin page is gated would leave the operator with no editor for a live capability (D-170 D2 removes the keys, not just the tab).

### 5.2 Navigation (`SurfaceNav`)

- Grouped list, `clamp(180px, 16vw, 240px)`, fixed (no splitter, no persisted width): navigation chrome, not content.
- Group header (`Text size="xs"`, uppercase, muted) + items (icon + label + optional count badge), 32px row height, `aria-current="page"`, accent start border + soft background when active.
- Real anchors via the router's `<Link>` (renders a real `href`) so middle-click/open-in-new-tab works; keyboard Up/Down/Home/End moves focus, Enter activates.
- Below a 760px container the nav becomes a header `Select`/`Menu` (searchable) labeled with the current page; body goes full width. Settings does not use a two-step list -> detail: there is no data to browse, only 19 fixed destinations.
- A dirty draft does not disable navigation; it triggers the guard (4.7 #3).
- Default route: `/settings/chat-config`. Unknown or unauthorized id -> `router.replace` to the first visible page, no error toast (avoids leaking admin pages).

### 5.3 Deep links and legacy aliases

- Grammar: `/settings/<tab>` (P1 7). Window host: `/window/settings?tab=<tab>`. Library: `/library/<kind>`.
- One grammar per app; no `?window=settings&tab=` inside the React UI.
- Legacy mapping belongs to P1's one-time normalizer, not to this map: `?window=settings&tab=appearance|history` -> `/settings/chat-config`; `tab=generation` -> `/settings/connections`; the **old** `tab=defaults` (connection roles) -> `/settings/connection-roles`, because the id `defaults` now means the profile defaults page. This collision must not be resolved by renaming the new page.

### 5.4 Gating

- `scope: "admin"` hides pages from non-admins and rejects their routes (redirect, not a "forbidden" screen; the page's existence is not advertised).
- `shared`: the public folder section renders only for admins; the profile folder section renders for everyone. One page, one nav entry, section-level gate.
- `about`: version and build for everyone; listen/port/auth mode only for admins (fixes the current leak, `settings-about.ts:134-152`).
- `compression`: the legacy `server.*` section is gated at the section level (admin-only); non-admins never see the fields even though the page is profile-scoped. `compression-server` and `companion` stay absent until their gates open.
- No client-side gate is a security boundary: the API stays authoritative (D-170 G3). The UI gate only removes affordances.

### 5.5 Merged tabs

- **Chat Config** = History channel on top, Appearance channel below, one scroll, one action region. History fields: main pull, browser pull, default filter. Appearance fields: the named-theme list, color scheme, size preset, `fontBody`, `fontChat`, `lineHeight`, spacing, radius, palettes, custom CSS.
- One draft, two channels, one Save (E-12). `history` writes profile config; `appearance` writes the `theme/active` row against its integer `revision`. Save runs every dirty channel, sequentially, and reports per-channel failure.
- **Appearance = named themes + the active theme's tokens.** A `themes` list of at most 12 items `{ id, name, config, updatedAt }` plus `activeId` lives inside the `theme` entry (A-11); a flat legacy `UiConfig` migrates to one item named "Default". The list header names the active theme; the body holds the token form.
- **Apply is a draft edit, not a write.** `activeId` is a draft field: Apply copies that item's config into the draft and sets `activeId`, so the preview changes immediately and the surface becomes dirty until Save (identical to the color-scheme rule). Apply while dirty runs the guard first; Discard returns to the committed theme. Rejected: writing `activeId` immediately, which would leave the UI clean while the server still points at the old theme.
- **Other variant commands** write immediately (E-17/E-13): Save as copy (validates the draft, adds an item, never moves `activeId`, never clears the dirty state - the backup/experiment primitive), Rename, Restore shipped (confirms before overwriting an existing "Shipped" item), Delete (confirms; refused for the last item and for the active item, so a dirty draft is never repointed).
- Theme controls preview live from the draft (12.1 A-6); the `theme` entry is written only by Save. Discard reverts the preview. The color scheme is part of the draft, so closing with an unsaved scheme change prompts the guard.
- Caps: 12 items and 20 KiB custom CSS per item are UI policy; the whole row must fit `limits.bytesPerUI` (there is no per-entry server cap), so copy/duplicate checks the serialized size first and refuses with a named error instead of surfacing a `413`. The server enforces the per-UI byte cap only.
- Custom CSS keeps its own validate + blocked-rule count (P2 6.6) and safe mode as a command.
- **Defaults**: Party defaults (first), Guided generation, New chats (cast + promptbook), Prompt grouping, Default lorebook attachments (gated). Every field that exists at chat level and warrants a default is either here or explicitly rejected (D-170 D3).
- **Profile & account**: identity (name, note), account (password, sessions), reset profile. The global "seed reimport" block is removed: reset-to-shipped is a per-field `OverrideField` action inside the section that owns the field.

## 6. CollectionWorkspace (`src/collections/`)

```text
+------+----------+--------------------------------------------------+
| RAIL | LIST     | DETAIL                                           |
| 48   | 200-380  | header: title, badges, row actions, Back (<760)   |
| opt  | header   | body: shell scroll owner                          |
|      | rows     | footer: ActionRegion                              |
+------+----------+--------------------------------------------------+
```

| Piece | Contract |
|---|---|
| Icon rail (48, optional) | section groups, icon + tooltip + count, active marker; hidden entirely when a collection has one section |
| List pane | `Splitter` fixed pane, min 200, max 380, default `clamp(220px, 22vw, 320px)`; **one** scroll owner: the list |
| List header | search (150 ms debounce), filter chips (<= 3 + overflow), sort menu, add, count "N of M"; one line, never wraps, actions overflow into a menu |
| Rows | title, one meta line, <= 2 badges, kebab (always visible on coarse pointers); fixed `rowHeight` 56 or 64 per collection; selected = 2px accent start border + check, never color alone |
| Virtualization | `@tanstack/react-virtual`, > 50 rows, fixed row height, overscan 6, stable key, `resetKey = query + sort + filters` |
| Selection | typed key (`connection:<id>`), preserved across filtering, pruned after delete; "filtered" count + filter-empty state with Clear filters |
| Detail | one editor, header + body + footer; body scroll resets on selection change; create mode shows a "New" row in the list and the create form in the detail |
| Bulk | `ActionBar` at the bottom of the list **replaces** the detail footer (count, clear, destructive); never stacks |
| Switch | container query at 760: list <-> detail with Back; Back runs the guard; selection and scroll preserved on return |
| Empty / loading / error | `EmptyStateBlock` outside the virtualizer; skeleton rows matching `rowHeight`; `ErrorBlock` keeps filters and selection |
| Keyboard | listbox semantics, Up/Down moves selection, Enter opens detail (compact), Home/End, type-ahead off |

- The workspace takes `{ rail?, list, detail, selection, onSelect, bulk }`; it owns no data and no writer.
- It is used by Connections, lorebook, quick replies, regex, promptbook/universe/character libraries, and Users (P4B). P4A ships the base plus a kitchen-sink fixture with 0 / 1 / 50 / 500 rows and both widths.
- The container query, not a viewport media query, drives the switch, so a 520px window-hosted collection behaves like a compact page.
- Libraries keep their editor and their library-level actions in the **same** footer: save, export, duplicate, delete. The wrapper list pane never renders collection actions; they live in the list header (add) or the footer (act on selection). This removes the current double-bar pattern (2.2).

## 7. Thin specializations

**P4A builds:** `EditorShell`, `ActionRegion`, `SurfaceNav`, bounds, `useDraft`, leave/unload guard, conflict, `EditorSurface`, `CollectionWorkspace` (+ list/detail/rows/selection), the tab map, and these pages: `chat-config`, `defaults`, `compression`, `scroll`, `connection-roles`, `queue`, `images`, `shared`, `profile`, `about`, `debug`, `system`, `backup`.

**P4B builds on it:** `connections`, `quick-replies`, `regex`, `users`, lorebook/promptbook/universe/character libraries, guided split.

**P5/P6:** chat-scoped settings host, window-kind table and per-kind sizes, remaining surfaces, parity, legacy alias retirement. P6 consumes the shell, draft, guard, and tab map; it does not fork or patch them.

## 8. State coverage

| State | Surface |
|---|---|
| Clean | footer "All changes saved", Save disabled, close unguarded |
| Dirty | dot + text, tab dot, Save enabled, guard on all 15 paths |
| Saving | Save spinner, second save blocked, fields editable, close waits |
| Saved | "Saved" 2 s, baseline advanced, dirty cleared |
| Save error | footer Alert + Retry + id, stays dirty, draft intact |
| Validation error | field errors + summary, Save disabled, first invalid focused |
| Conflict | "Changed elsewhere", Reload / Overwrite, stays dirty |
| External write, clean | baseline and token adopt silently |
| External write, dirty | held, conflict alert, no auto-merge |
| Theme variants | 1 / 12 items, copy, rename, delete (last and active blocked), cap refusal, apply-while-dirty guard, apply-then-Save persists `activeId` |
| Delete confirm / deleting | named blast radius; close on success, `force` |
| Empty / new | "New" row + create detail, cancel guarded |
| Permission denied | admin pages absent; section-level locked message + request action |
| Loading | header + body skeletons at final height, nav interactive |
| Partial channel save | one channel saved, one failed, error names the channel |
| Multi-dirty leave | one sheet, Save all / Discard all / Stay |
| Compact | nav -> Select, collection list <-> detail, two-row footer at < 560 |
| Deep link | unknown / unauthorized / gated -> replace to first visible page |
| Host transfer | page/window/popout keep the draft; popout disabled while dirty |
| Offline | save fails with Retry; draft and baseline kept; no silent discard |

## 9. Phases

### Phase 1 - Base shell, action region, draft controller, guard

**Status:** LANDED 2026-12-13 (corrected same day per [ui-dependency-audit.md](ui-dependency-audit.md)). Files landed under `webui/app-react/src/editor/`: `types.ts`, `bounds.ts`, `action-region.tsx`, `editor-shell.tsx`, `editor-surface.tsx`, `draft-store.ts`, `draft-controller.ts`, `conflict.tsx`, `leave-guard.ts`, `unload-guard.ts` (+ colocated tests). Amended: `shell/tabs/dirty-guard.ts` (ref-counted registrations, `dirtySurfaces`, `hasDirtySurface`, `setMultiLeaveGuard`, `assertCanLeaveAll`), `shell/dialogs.tsx` (`discardGuard` A-5 signature incl. `saveLabel`/`discardLabel`/`stayLabel`), `host/ui-switch.ts` (async guard), `main.ts` (one-time guard installs). Dirty is `@mantine/form` (`useForm` per surface, `isDirty(channelId)`; the store mirrors the verdict), installed for this phase. Remaining deferral: `theme-preview.ts` belongs to the Appearance page that consumes it.

**Files.** `webui/app-react/src/editor/{editor-shell.tsx, action-region.tsx, bounds.ts, draft-store.ts, draft-controller.ts, leave-guard.ts, unload-guard.ts, conflict.tsx, editor-surface.tsx, theme-preview.ts}`; tests `{editor-shell, action-region, draft-controller, leave-guard, unload-guard, conflict, editor-surface, bounds}.test.*`; `src/shell/tabs/registry.ts` (add `assertCanLeave`/`assertCanLeaveAll`/ref-counted registration); `src/shell/dialogs.tsx` (amended `discardGuard`); `src/dev/kitchen-sink.tsx` (editor + guard matrix).

**Invariants.**
- One action region per surface; pages receive no footer/header slot.
- Dirty is `form.isDirty(path)`; no touched-flag, no store-level dirty.
- Every channel carries the server token from `load()`; only the explicit Overwrite path writes without one.
- Registration is idempotent, ref-counted, unregistered on unmount.
- One document `beforeunload` listener, installed only while a dirty surface exists.
- A guard is never re-entered on its own unmount; `leave` resolves before the host unmounts.
- Bounds are applied only by the shell.

**Exit:** tests cover clean/dirty/saving/saved/error/invalid/conflict, all 15 close paths, partial channel save, multi-dirty sheet, token match/mismatch/null, and the unload listener add/remove counts.

### Phase 2 - Settings IA, nav, page host, pages

**Status:** LANDED 2026-12-13. All six slices (S1-S7 below) are on the working tree; S1..S7 with S2/S3 and S4/S5 in parallel waves, then two fix passes. Landed before this session: `src/settings/tab-map.ts` (19 rows) and `src/settings/surface-nav.tsx`.

**Verification (this change).** `tsc -p app-react --noEmit` 0; `npm run test:react` 153 files / 1443 tests green (repeated green at 1441 before the S7 footer tests); `npm run build:react` 0 (JS 1,098.23 kB / 344.74 kB gzip, CSS 297.43 kB / 44.59 kB gzip); `git status --porcelain webui/app` empty; `check-turnflow-ids.ps1 -RequireTs` = `ts=25`.

**Corrections against the server found while building (these supersede the earlier guesses in this page).** `compressor.*` leaves are camelCase (`keepTurns`, `minChars`, `chunkSize`, `chunkOverlap`, `timeoutSecs`, `maxPerScan`, `forceTokens`, `dropConsecutive`); `compressor.rate` is the Custom value only. Image resets use two seed units (`image`, `image_text`) and `image_style`/`focus_text`/`trust_proxy` have no shipped seed. `universe_generation.party.pacing` is a `{select,index}` object. Debug payload routes are `POST /chats/{id}/payload` and `DELETE /chats/{id}/payloads`; archive import is `POST /import/bundle?mode=` (raw `application/zstd`) or `POST /import?mode=` (JSON); shared uploads are `POST /shared[/private]?name=`; `GET /ui-version` is `{apiVersion, version}`; `GET /system` returns `port` as a string and `sqlite`/`spaces` as objects; the About leak was the `/system` rows, not the version line.

**Deliberate deviations recorded in the amendments.** A-19 (variant mutations are draft edits, not writes); the guided reset is a command (`DELETE` + reload) so a successful reset clears the dirty state; `page-registry.ts` discovers page modules with `import.meta.glob` excluding `*.test.tsx`; the settings host fails soft (a failed `/auth/status` is `isAdmin: false`, a failed `/defaults` is `{}`) so one optional read cannot hide every page; `command`/`readonly` surfaces render no footer track unless they declare a destructive action.

The slices below are the session's work, in order; `[ ]` pending, `[~]` active, `[x]` landed.

#### 9.2.1 Route host: pathless shell keep-alive (closes A-7 as A-16)

A settings page overlays the workspace; the workspace route must not unmount (4.4). The router (P1) landed `/settings/<tab>` as a redirecting sibling and left the mechanism open. Mechanism now fixed:

```text
root            providers (Mantine/Modals/Spotlight/Query)
 |- _shell      pathless layout: renders <AppShell> once + the route Outlet above it
 |   |- /                index: no route body
 |   |- /chat/$chatId    no route body (P5 mounts the chat surface into the shell)
 |   |- /settings/$tab   SettingsPageHost
 |   |- /library/$kind   no route body until P4B
 |- /window/$kind        popout host, unchanged, never inside _shell
```

- `_shell` derives the chat id from `useRouterState(s => s.location.pathname)` through the existing `chatIdFromPath(...)` grammar and keeps the last non-null id in a ref, so a settings route preserves the chat context the workspace had.
- The settings surface paints above the shell inside the same stacking context: `position:absolute; inset:0; background:var(--ui-bg); z-index:Z.routeSurface`. `Z.routeSurface = 160` lands in `design/z-index.ts` (above windows 149, below modals 200) so a leave-guard sheet still covers the page.
- `host/return-path.ts` owns the remembered **router-space** workspace path (`/`, `/chat/<id>`); it is the only source for Close (4.7 row 1) and for the page -> window `replace` in 4.4. No `history.back()`, so a deep link's Close still lands in the app.
- `/settings/<tab>` keeps `beforeLoad` only for ids that are not in the tab map (grammar rejection). Admin/gated/unregistered resolution runs in the component, because it needs the async auth read; a redirect there is `<Navigate replace>` with no copy.
- A test asserts the shell root (`[data-ui-surface="shell"]`) is the same DOM node before and after navigating chat -> settings -> chat.

#### 9.2.2 Page contract and registry (A-13, A-15)

A page is a declaration, not a layout (E-02). One def per file; the host owns shell, nav, geometry, and the action region.

```ts
export interface SettingsPageContext {
  uiId: string; isAdmin: boolean; entry: SettingsTabEntry;
  surfaceId: EditorSurfaceId;            // `settings:<tab>`
  defaults: DefaultsPayload;             // GET /defaults body
  host: HostContext;                     // rows + UIStateClient (theme channel)
}

export interface SettingsPageDef {
  id: SettingsTabId;
  title: string;
  channels?(ctx: SettingsPageContext): DraftChannel<unknown>[];  // [] for command/readonly
  destructive?(ctx: SettingsPageContext, draft: DraftController): ActionRegionDestructive | undefined;
  render(ctx: SettingsPageContext, draft: DraftController): ReactNode;
}
```

- **Registry:** `settings/page-registry.ts` builds the map from `import.meta.glob("./pages/*.tsx", { eager: true })`; every module exports `page: SettingsPageDef`. Adding a page is one new file plus one tab-map row, never an edit to a shared file (this is what lets the page slices run in parallel). Tests assert registry <-> tab-map parity in both directions, no duplicate ids, and that every non-gate row with `owner: "P4A"` has a page.
- **Visibility (amends 5.1):** `visibleSettingsTabs` filters every non-gate row by `registered`, not only `owner: "P4B"` rows. The registry is the single answer to "does this page exist", so an id whose page has not landed is absent + redirecting instead of a live link to a missing component. An empty registry redirects `/` (never to a nonexistent first page).
- **Host:** `SettingsPageHost` reads the route param, resolves through `resolveSettingsTab(param, { isAdmin, registered })`, and:
  - redirects (replace, no toast) on unknown/gated/admin/unregistered;
  - waits for `GET /auth/status` (`user.role === "admin"`) and `GET /defaults` before mounting the page body; nav stays interactive once auth resolves; body shows a skeleton at final height (state coverage 8);
  - calls `useDraft(surfaceId, channels(ctx))`, `useDraftKeyBinding(draft)`, and registers the returned bindings into the one shell key registry (A-14);
  - renders one `EditorShell` with `host="page"`, the tab map's `bounds`, `title`, `scope`, `surfaceId`, `nav={<SurfaceNav .../>}` and `actions` built from `draft` + the tab map's `saveModel`;
  - Close/`Esc` -> `requestLeave(surfaceId, () => navigate(returnPath()))`; nav clicks -> `requestRoute` so the blocker runs before the URL changes; transfers -> `TabRegistry.open(surfaceId, "window")` (guarded by `assertCanLeave`, `move` semantics).
- **Action region (A-13):** `ActionRegion` gains `mode?: "draft" | "command" | "readonly"` (default `"draft"`). `command`/`readonly` render no Save and no Cancel, never show a dirty dot, and `EditorShell` omits the footer track when the page declares no destructive action (an empty bar is the D-166 defect). This is the only way a `command`/`readonly` row (5.1) gets a footer without a fake Save.
- **Key registry (A-14):** `shell/key-scope.ts` exports the one document registry (`shellKeyRegistry`) plus `registerBindings(bindings): () => void`; `AppShell` mounts the single `KeyScope` over it. The settings host registers `Ctrl/Cmd+S` there instead of mounting a second `KeyScope`, so exactly one `keydown` listener exists per document.

#### 9.2.3 Channel layer (`src/settings/channels/`)

One writer per channel; a channel is transport-shaped, never page-shaped.

| Module | Contract |
|---|---|
| `profile-config.ts` | `readProfile()` / `patchProfile(body)` over `GET`/`PATCH /user` (deep-merge config, full echo, `updated_at` token). `createConfigChannel({ id, paths, fill, validate, clear })`: load reads only its own **dotted leaves** (`history.main_turns`), writer sends one nested partial plus `clear`. Leaf-scoped reads/writes, never a whole root subtree, so two pages that share a root (`image`, `universe_generation`) cannot clobber each other. `createIdentityChannel()` for `name`/`note`. |
| `theme.ts` | `createThemeChannel({ client, store })` over the `theme/active` row: `load` = `client.get` (or the rehydrated row when absent), token = integer `revision`; `writer` = `putThemeEnvelope` (new, in `design/theme-commit.ts`, reusing `trimCssToBytes`/`themeEnvelopeBytes`, one oversize retry), `client.put` with the revision, then `store.applyRemote(row)`. A `UiStateConflictError` already maps to `DraftConflict` (`editor/conflict.tsx`). This is the only conditional channel in P4A. |
| `guided.ts` | `createGuidedChannel()`: `GET /guided` -> map of `{ [kind]: { template, schema } }`; writer diffs by kind into `PUT /guided/{kind}` and `DELETE /guided/{kind}` (reset to seeded). Unconditional. |
| `system.ts` | `createSystemChannel()`: `GET /system` -> `{ auth_mode, listen, port }`, `PUT /system`; unconditional, admin-only page. |

- Tokens are opaque and stored per channel: `updated_at` (profile), integer `revision` (theme row), `""` (guided/system, unconditional). Until A-12's route half lands, `profile-config` sends no `expectedUpdatedAt`, so its pages render **no** conflict UI (4.10 last bullet). `reconcile` is absent on every profile channel and lands with A-12.
- Every channel's `writer` re-reads its own leaves from the server echo, so a save advances the baseline to server truth, not to the request body.

#### 9.2.4 Theme preview and variants (A-6, A-17)

- `design/theme-preview.ts` is the runtime-only preview selector A-6 asks for: `setThemePreview(envelope | null)`, `subscribeThemePreview`, `getThemePreview`. `AppProviders` resolves `preview ?? themeRowValue`, so the Appearance form repaints `<style id="ui-tokens">` from the draft without a row write. The preview is cleared on unmount, on Discard, and after a successful save.
- `settings/sections/theme-variants.tsx`: the named-theme list (active marker, `updatedAt` display only) plus the active item's token form. Apply = draft edit (`activeId` + copy that item's config into the draft); Save as copy validates + appends without moving `activeId` or clearing dirty; Rename; Delete (refused for the active and the last item); Restore shipped (confirm). Caps: 12 items, 20 KiB CSS per item, serialized-size check before the write with a named refusal instead of a `413`. Custom CSS uses P2's `sanitizeCustomCss` + blocked-rule count; safe mode stays a command on `prefs/safeMode`.

#### 9.2.5 Page specs (D-170 5.1/5.5)

Every key below is a `user.config` leaf written through `PATCH /user` unless the row names another transport. Keys are verified against `server/src/user/**` JSON tags and `docs/generated/defaults.md` before a field is built; a key that does not exist there is not built. Lit anchors are the parity source, not the IA.

| Page | Channels (transport) | Fields / commands | Gate |
|---|---|---|---|
| `chat-config` | `history` (config), `appearance` (theme row) | history: `history.main_turns`, `.main_images`, `.older_turns`, `.older_images`, `.default_filter`. appearance: theme-variant list + `activeId` + the active item's `UiConfig` (`colorScheme`, `sizePreset`, `palettes[scheme][11]`, `fontBody`, `fontChat`, `lineHeight`, `spacing`, `radius`, `customCss`) | - |
| `defaults` | `defaults` (config), `guided` (`/guided`) | party: `party.{enabled,party_response,trigger_mode,universe_response,sort,display,chain_limit}`; instructions: `party_generation.{single,single_sticky,group,group_sticky,post_instruct,post_instruct_piggyback}`, `universe_generation.user.{header,footer,final_instruct}`, `universe_generation.party.{pacing.index,header,footer,post_instruct,final_instruct}` (`pacing` is a `{select,index}` object; only `index` is edited, options come from `/profile/effective`); new chats: `characters[]`, `promptbook[]` (from `GET /characters`, `GET /promptbook`); grouping: `instruct_grouping.instruct_{system,scenario,static,volatile}_{header,footer}` + per-field reset (seed unit `instruct_grouping`); guided: scope picker + template/schema as a draft, reset-to-seeded is a command (`DELETE /guided/{kind}` then reload the channel) | lorebook default attachments absent until D-170's config lands |
| `compression` | `compression` (config), `legacyServer` (config, admin only) | browser: `compressor.{enabled,profile,rate,keepTurns,minChars,chunkSize,chunkOverlap,model,quantize}` - camelCase is what `server/src/compressor/config.go` reads; `rate` is the Custom rate only (the profile->rate mapping belongs to the server). `server.*` legacy block: collapsed admin-only section over `compressor.server.{enabled,provider,endpoint,model,quantize,timeoutSecs,maxPerScan,forceTokens,dropConsecutive}`, `forceTokens` stored as `string[]` and edited one-per-line | non-admins never see `server.*` |
| `scroll` | `scroll` (config) | `scroll.lore.{tokens,percent,transient_percent,append_tokens,append_percent,allow_overage}`, `scroll.{turn_grouping,party_turn_grouping}`; reset reimports seed unit `scroll` with the `lore` subtree plus the two grouping leaves; link to Connections for budget | - |
| `connection-roles` | `roles` (config) | 5 pickers over `GET /connections`: `connections.chat_connection` (client-consumed new-chat preselect; no Go reader); `connections.party_response_connection` + `connections.party_generation_connection` (one picker, two leaves); `universe_generation.party.connection_id`; `image.image_connection`; `image.image_text_connection`. `0` clears the role's leaves via `clear` | - |
| `queue` | `queue` (config) | `generation.global_queue_max`, `.per_chat_queue_max`, `.adaptive.{enabled,min_concurrency,pool_max,increment_timer_secs,initial_cooldown_secs,max_cooldown_secs,max_retry_wait_secs,max_attempts}`; the 7 numeric adaptive controls disable while `enabled` is false but keep submitting their values | - |
| `images` | `images` (config) | `image.{image_style,focus,focus_text,max_tokens,max_turns,image_textgen_pre,image_textgen_post,image_width,image_height,image_steps,image_cfg,image_prompt,image_negativeprompt,trust_proxy}`; per-field reset uses the two seed units (`image` for the numeric/policy leaves, `image_text` for the prompt text); `image_style`, `focus_text`, and `trust_proxy` have no shipped seed and therefore no reset control; link to Connection roles | - |
| `profile` | `identity` (`/user`), `commands` | `name`, `note`; change/remove password (`POST /account/password`), sessions list + revoke one/others (`/account/sessions*`), reset profile (`POST /profile/reset`, destructive, `clear_connections` checkbox) | - |
| `about` | none (`readonly`) | `GET /ui-version` -> `{apiVersion, version}` for everyone; `listen`/`port`/`auth_mode`/`sqlite`/`spaces` from `GET /system` for admins only (a non-admin issues no `/system` request at all, since the route is 403); identity from `GET /auth/status`; commands: refresh, copy diagnostics | system rows admin-only |
| `debug` | `debug` (config) | `debug.{show_payload_before_send,store_payload,connection_checks}` as a draft; commands: preview payload (`POST /chats/{id}/payload`), clear stored payloads (`DELETE /chats/{id}/payloads`), check connection now (`GET /connections/{id}/health`, connection chosen in the page), download bundle (client-built: build, account, and client context only - never `/system` for a non-admin). Chat-scoped commands render disabled with a reason when `ctx.host.chatId === null` | - |
| `system` | `system` (`/system`) | `auth_mode`, `listen` (trimmed on change so a successful save cannot leave the draft dirty against the echo), `port` (1-65535; `GET /system` returns it as a string); read-only `version`/`sqlite`/`spaces` (objects) and the `restart_required` notice after a save | admin row |
| `backup` | none (`command`) | list + pending (`GET /system/backups`, `/pending`), create, details, download (href), restore (stage, confirm), delete (confirm) | admin row |
| `shared` | none (`command`) | profile folder listing/upload/download/delete (`GET|POST /shared/private[?name=]`, `GET|DELETE /shared/private/{name}`); public folder section for admins only (`/shared*`); archive import (`POST /import/bundle?mode=` with a raw `application/zstd` body for `.zst`, `POST /import?mode=` with a JSON bundle otherwise); `apiUpload` in `api/http.ts` (raw body, same 401 retry) | public section admin-only |

- `chat-settings` is not here (P5). `compression-server` and `companion` stay gated/absent (5.1).
- Commands never render in the footer's primary slot; they are section or row actions (4.11) and use `mode: "command"`.

#### 9.2.6 Slices

| # | Slice | Files | State |
|---|---|---|---|
| S1 | Route host + page contract + channels + preview seam | `host/router.tsx`, `host/return-path.ts`, `settings/settings-page.tsx`, `settings/page-registry.ts`, `settings/page-kit.tsx`, `settings/channels/{profile-config,theme,guided,system}.ts`, `design/theme-preview.ts`, `design/mantine-provider.tsx`, `design/z-index.ts`, `editor/action-region.tsx`, `shell/key-scope.ts`, `shell/app-shell.tsx`, `settings/tab-map.ts` (registered filter), tests for each | `[x]` |
| S2 | Chat Config + Appearance + theme variants | `settings/pages/chat-config.tsx`, `settings/sections/theme-variants.tsx`, tests | `[x]` |
| S3 | Defaults (party, guided, new chats, grouping) | `settings/pages/defaults.tsx`, `settings/sections/{party-defaults,guided-scope,prompt-grouping,new-chats}.tsx`, tests | `[x]` |
| S4 | Profile drafts (compression, scroll, queue, images, connection-roles) | `settings/pages/{compression,scroll,queue,images,connection-roles}.tsx`, `settings/options.ts`, tests | `[x]` |
| S5 | Account, admin, data (profile, about, debug, system, backup, shared) | `settings/pages/{profile,about,debug,system,backup,shared}.tsx`, `api/http.ts` (`apiUpload`), tests | `[x]` |
| S6 | Verification, dead-code removal, registry completeness gate | `design/theme-commit.ts` (removed `saveThemeEnvelope`), `settings/page-registry.test.tsx`, docs | `[x]` |
| S7 | Suite fixes (job-phase vocabulary, async router contract + fail-soft host, bounded waits, single enum owner) | `settings/pages/profile.tsx`, `settings/settings-page.tsx`, `host/router.test.tsx`, `test/wait-for.ts`, `settings/sections/theme-variants.tsx` | `[x]` |

S2 and S3 ran in parallel after S1; S4 and S5 ran in parallel after that, then S6 and S7 in sequence. Every page slice added only new files (the registry is glob-discovered), so no two slices edited one file except the two deliberate shared fixes (`page-registry.ts` test-glob exclusion, `page-kit.tsx` channel-named error).

**Files.** `src/settings/{tab-map.ts, settings-page.tsx, surface-nav.tsx}`; `src/settings/pages/*.tsx` (the P4A-built pages listed in 7); `src/settings/channels/*.ts` (one writer per channel); `src/settings/sections/theme-variants.tsx` (named-theme list + commands); tests `{tab-map, settings-page, surface-nav}.test.*` plus one test per page.

**Precondition.** A-12 (server `expectedUpdatedAt` + `409`) must land before the conflict UI is enabled for the listed writers; the rest of Phase 2 does not depend on it. Until then `theme` is the only conditional writer.

**Invariants.**
- The tab map is the only settings id list; router validation, nav, Spotlight, and `?tab=` read it.
- Every page declares bounds + channels; no page module sets a width, footer, or primary button.
- Unknown/unauthorized/gated id -> replace to first visible page, no toast.
- Chat Config saves two channels with one button; Appearance writes `theme` only on Save.
- Theme variants: at most 12 items; Save as copy validates and writes without moving the active baseline; Apply while dirty runs the guard; caps refuse before the write.
- Admin pages absent for non-admins; About hides system info.
- The shell (and its workspace) is never unmounted by a settings navigation; the settings surface is a sibling of the shell inside `_shell`, not a replacement route.
- A page exists because its module exists: registry and tab map agree in both directions, and `registered` (not `owner`) decides visibility.
- `command`/`readonly` pages render no Save; only `theme/active` renders conflict UI until A-12's route half lands.
- One `keydown` listener per document: pages register `Ctrl/Cmd+S` into `shellKeyRegistry`, never a second `KeyScope`.
- Channel reads and writes are leaf-scoped (`history.main_turns`), never a whole config root, so pages sharing a root cannot overwrite each other.

**Exit:** deep-link matrix passes; each page renders exactly one action region; `Ctrl/Cmd+S` saves only the focused dirty surface.

### Phase 3 - Collection base and states/edges

**Status:** LANDED 2026-12-13. `src/collections/{collection-workspace,collection-list,collection-row,collection-detail}.tsx`, `selection.ts` (+ 5 test files, 45 tests). The 760 switch is one container-query CSS block (`container-type: inline-size`, `@container ui-collection (width < 760px)`); no `@media` or `matchMedia` in the directory, so page/window/popout agree. Bulk replaces the detail footer through `CollectionWorkspaceBulkContext`; the 0/1/50/500-row and both-width fixtures live in tests rather than `dev/kitchen-sink.tsx`.

**Files.** `src/collections/{collection-workspace.tsx, collection-list.tsx, collection-row.tsx, collection-detail.tsx, selection.ts}`; tests; `src/dev/kitchen-sink.tsx` fixture.

**Invariants.**
- 760px container switch, not viewport; same behavior in page/window/popout.
- One scroll owner per pane; bulk replaces the footer; selection survives filtering.
- Selection change while dirty runs the guard; Stay keeps the selection.
- Virtualization only above 50 rows; row height fixed and documented per collection.

**Exit:** 0/1/50/500-row fixture, filter-empty, bulk, compact Back-with-guard, window-hosted compact width.

### Phase 4 - States, edges, verification, docs

**Status:** LANDED 2026-12-13 for the landed surface set. `tsc` 0, `test:react` 123 files / 1243 tests, `build:react` 0, `go build`/`go vet` 0, `go test ./src/storage/... ./src/user/...` 0, `docsgen -check` clean, `git status --porcelain webui/app` empty, `check-turnflow-ids.ps1 -RequireTs` = `ts=25`. Manual matrix (section 10) recorded per row as automated at the seam or blocked on a missing host (page router, P4B pages, P5 chat settings); v22 landed in this change (`docs/subsystems/data.md`), v23 stays reserved. Docs: new [../subsystems/ui-editor.md](../subsystems/ui-editor.md), `ui.md` owner/invariant pointer, `data.md` v22 columns.

Edge list: save during close; guard during save; conflict while dirty; conflict while saving; token mismatch after an idle external write; null token on a legacy row; two writes inside one second (second must 409); two channels where the second fails; theme variant cap and duplicate refusal; apply-variant while dirty; `413` custom CSS trim; controller remount on host transfer; StrictMode double mount; page reload with a dirty draft; popout close blocked; UI switch with 3 dirty surfaces; 401 mid-edit; admin deep link; gated page deep link; collection selection change while dirty; 320px container.

```powershell
cd webui
cmd /c npm run build:react
cmd /c npx tsc -p app-react --noEmit
cmd /c npm run test:react -- editor settings collections
cmd /c npm run build          # Lit unchanged
```

- Docs (same change): `docs/subsystems/ui.md` gains the React editor/dirty owner rows and the invariant "dirty derives from a baseline; one action region per surface; one tab map". `docs/ARCHITECTURE.md` unchanged (P2 owns its line). `ui-styling.md` bounds/theme-preview note deferred to P6.
- No server command runs as part of this phase set. A-12 is a separate server phase with its own tests (`go test ./src/httpapi/... ./src/user/...`); until it lands the conflict UI stays off for those channels.

## 10. Verification matrix (manual, recorded in the review thread)

| Case | Expect |
|---|---|
| Edit -> header Close | sheet, Save / Discard / Stay |
| Edit -> nav to another page | sheet, no navigation until resolved |
| Edit -> Back | sheet, URL unchanged on Stay |
| Edit -> switch UI | one multi-dirty sheet, not N dialogs |
| Edit -> reload browser | one browser prompt; not armed when clean |
| Edit -> pop out | button disabled with tooltip |
| Save while invalid | Save disabled, "Fix N fields", focus first invalid |
| Save fails | Alert above footer, Retry, draft intact, still dirty |
| External edit while clean | baseline adopts silently |
| External edit while dirty | "Changed elsewhere", Reload / Overwrite |
| Two tabs save the same row | second save gets 409, no silent overwrite |
| Save as copy while dirty | new variant written, active variant unchanged, still dirty |
| Delete the last variant | blocked with a reason, no empty list |
| Save -> close before it resolves | close waits for the write, then guards |
| Page -> window -> page (dirty) | same draft, same baseline, same tab dot |
| Collection row change (dirty) | sheet; Stay keeps the old row |
| Container 759 / 760 | list<->detail switch exactly once, no scroll jump |
| Settings nav at 759 | Select replaces the nav, page unchanged |

## 11. Risks

| Risk | Mitigation |
|---|---|
| Duplicate bars reappear because a page adds a sticky div | no footer/header slot; test asserts one `[data-ui-action-region]`; review checklist names the shell owner |
| Guard deadlock (guard open while a save is in flight, or on its own unmount) | `guardLock`, `leaving` flag, `saving` state in the sheet, unregister after commit |
| StrictMode double registration drops a predicate | ref-counted registry keyed by surface id + owner token (A-8) |
| Route blocker + keep-alive: the workspace unmounts under settings | P1 background-location requirement (A-7); a test asserts the chat stream is still mounted |
| Two channels in one save hide a partial failure | per-channel status + error naming the channel; sequential writes |
| A-12 not landed: the listed writers stay unconditional | conflict UI stays off for those channels; `theme` revision is the only real 409; never render a fake alert |
| Second-resolution `updated_at` lets two same-second writes both pass | store RFC3339Nano or an integer revision; test two writes in one second |
| Theme variants push the `theme/active` row toward `limits.bytesPerUI` | 12-item policy cap, 20 KiB custom CSS per item, size check before the write, named error instead of `413` |
| Save-as-copy changes what is active | copy never moves `activeId` and never moves the active baseline; the new item is additive |
| Draft lost on host transfer | draft lives in `draft-store` keyed by surface id, not in the component (E-04) |
| Popout drafts diverge | popout requires clean (E-06) |
| Tab id rename (`appearance`/`history`/`defaults`) breaks old links | legacy alias in P1's one-time normalizer (5.3), not a UI shim |
| 760px switch inside a narrow window | container query on the workspace root, not a media query |
| Settings nav + 2-level Generation becomes nested tabs | Generation is a nav group, not a tab with panes; no second strip |
| `@mantine/form` nested-path dirty behaves unexpectedly for arrays (party defaults) | unit test with an array channel before Phase 2 exit |
| An admin page leaks existence | absent + redirect, no "forbidden" copy |

## 12. Amendments requested

### 12.1 Upstream amendments

| ID | Target | Change |
|---|---|---|
| A-1 | design spec 1.8, 5.2 | **Accepted in review (O-2).** Settings uses a grouped page nav instead of a 40px tab strip; the tab strip remains for entity section tabs (universe/character). Reason: 19 destinations, and the strip cannot express groups. |
| A-2 | design spec 3.8, 4.7 | **Accepted in review (O-1).** Theme controls preview live from the draft and are committed by Save; the `theme` entry is never autosaved from a form tab. One save model in the merged Chat Config tab. |
| A-3 | design spec 1.8, 4.6 | Dialog is not a transfer host; dialog forms are capped at 7 fields, no tabs; the unsaved-change guard runs as an in-place step inside the same modal. |
| A-4 | design spec 1.5, 2.9; `connections.md` | One 760px **container** breakpoint for editor/collection compact mode; 780/820/860/700/1100 are superseded. |
| A-5 | P2 F-14 | `discardGuard` gains `{ surfaceTitle, canSave, saveReason?, saveError?, onSave: () => Promise<boolean>, onReview? }`; it stays open on save failure and never opens from inside a dialog (in-place step instead). |
| A-6 | P2 F-18 / 6.1 | Runtime-only `themePreview` selector consumed by the ThemeAdapter ahead of the committed `theme` entry; no persistence, no second entry. |
| A-7 | P1 H-11 / shell | Page surfaces overlay the workspace; the workspace route must stay mounted (background location or nested layout). P1 picks the mechanism. |
| A-8 | P2 F-08 / 8 | `registerDirtyPredicate`/`registerSaveHandler` return an unregister handle, are ref-counted and idempotent; `close`/`move` await the guard and abort on Stay; add `assertCanLeaveAll`. |
| A-9 | P2 F-11 | Per-window tool config: editors hide `Dock` and show `Expand`/`Pop out`/`Close`. |
| A-10 | D-170 map | The old `defaults` (connection roles) id is renamed `connection-roles`; the new `defaults` page is profile defaults. Legacy alias handled by P1's normalizer. |
| A-11 | P2 6.1 `theme` entry | Shape becomes `{ activeId, themes: [{ id, name, config, updatedAt }] }`, at most 12 items, stored in the `theme/active` row ([ui-state-store.md](ui-state-store.md) 6). A flat legacy `UiConfig` migrates to one item named "Default" on first read; P2's `user.config.ui` migration wraps its result in the same envelope. The ThemeAdapter reads `themes[activeId].config`; unknown keys ignored; the 20 KiB custom-CSS policy applies per item; `updatedAt` here is display-only (the row `revision` is the token). |
| A-12 | server: narrow `updatedAt` contract | One additive migration (v22) adds or precises `updated_at` on the profile `user` row, `api`, `connection`, `quick_reply`, `lorebook_book`, and `lorebook_entry` (RFC3339Nano or integer revision, returned on read). Universe/character/promptbook add `updated_at` inside the persisted JSON envelope; a missing value is a null token and the first save writes it unconditionally. Writes accept `expectedUpdatedAt`; mismatch -> `409 { code: "conflict", current }`; success returns the new token. Secrets (write-only) and users/account (last-write-wins) are excluded, as is every other entity. P4A needs `PATCH /user`; entity routes land with the P4B pages that need them. |
| A-13 | this page 4.2, P2 F-13 | `ActionRegion` gains `mode?: "draft" \| "command" \| "readonly"` (default `draft`). `command`/`readonly` render no Save and no Cancel and never show a dirty dot, so a `saveModel: "command" \| "readonly"` tab-map row gets its footer without a fabricated save; `EditorShell` omits the footer track entirely for a command/readonly surface that declares no destructive action, so no empty strip ships. |
| A-14 | P2 F-16 / 13.3 | One document key registry, not one per `KeyScope` mount: `shell/key-scope.ts` exports `shellKeyRegistry` + `registerBindings`, `AppShell` mounts the single `KeyScope` over it, and an editor surface registers `Ctrl/Cmd+S` into it. A second `KeyScope` for a page would fork the listener the module forbids. |
| A-15 | this page 5.1 | Page discovery: `settings/page-registry.ts` composes `SettingsPageDef` modules through `import.meta.glob("./pages/*.tsx", { eager: true })`. `visibleSettingsTabs` filters every non-gate row by `registered` (not only `owner: "P4B"`), so "page exists" has one answer and a not-yet-landed page is absent + redirecting. |
| A-16 | P1 7 / H-11 (closes A-7) | The shell is rendered once by a pathless `_shell` layout route; `/`, `/chat/$chatId`, `/settings/$tab`, and `/library/$kind` are its children, and `/settings/<tab>` paints above the shell at `Z.routeSurface = 160`. The remembered router-space workspace path lives in `host/return-path.ts` and is the only Close/transfer target (no `history.back()`). |
| A-17 | P2 F-18 / 6.1, A-6, A-11 | Appearance persistence: the appearance channel writes the whole `theme/active` envelope against its integer `revision` through `putThemeEnvelope` (added to `design/theme-commit.ts`, reusing `trimCssToBytes`), and `design/theme-preview.ts` is the runtime-only preview selector `AppProviders` resolves ahead of the row. The legacy `user.config.ui` keys are read-only history (`host-boot.ts` 5) and are not written by any P4A page. |
| A-18 | this page 4.6 | A channel is leaf-scoped: `createConfigChannel` loads and writes only its own dotted `user.config` leaves (`history.main_turns`) as one nested `PATCH /user` partial plus `clear`, never a whole config root. Two pages that share a root (`image`, `universe_generation`) therefore cannot overwrite each other's fields. |
| A-19 | this page E-17, 5.5 | **Theme-variant mutations are draft edits, not immediate writes.** Save as copy, Rename, Delete, Restore shipped, and Apply all mutate the draft envelope; Save is the only write. The one row (`theme/active`) is conditional on its integer `revision`, so an immediate command write would advance the revision under a dirty draft and the next Save would either 409 or silently drop the new item. Draft-only keeps E-12 (one save unit) and E-18 (nothing writes behind the draft's back); the caps still refuse before the mutation, and Discard is recoverable through the leave guard. |
| A-20 | P4B 6.1, remediation RM-5/R3.2 | **`ActionRegion` gains `secondary?: ReactNode`**, rendered inside the left cluster after the save status and before the divider, and it is the only owner of a surface's secondary commands (Test, Duplicate, Export, whole-entry Reset, Delete-as-`destructive`, connection Copy). Detail-header row actions are a defect for any surface that has a region; the users collection keeps its account commands (Reset password, Reissue, Cancel invite) in `CollectionDetail.rowActions` because they are not region commands. Region count, the primary filled slot, Save/Cancel, alert precedence, and the compact-overflow threshold are unchanged, and entries that do not fit move to the header overflow instead of a second bar. |

A-3 to A-9 land before Phase 1; A-10 before Phase 2; A-11 before Phase 2's Appearance section; A-12 before the conflict UI is enabled for the listed writers (4.10). A-1 and A-2 are already accepted.

**A-12 storage half landed 2026-12-13 (profile v22).** Columns: `user.updated_at`, `api.updated_at`, `connections.updated_at` (new, nullable RFC3339Nano) and `quick_reply.updated_at_token`, `lorebook_book.updated_at_token`, `lorebook.updated_at_token` (added beside the existing integer `updated_at`, which keeps seconds semantics because the shipped Lit UI reads its JSON). `storage.writeToken` is the only producer (fresh UTC RFC3339Nano, clamped to last+1ns under a mutex so two writes in one clock tick still differ); a NULL value is a null token and the first write is unconditional. Envelopes: universe adds `updated_at`; character and promptbook add `updated_at_token` beside their integer `updated_at`. v23 stays reserved for the P6 cutover. **A-12 route half landed 2026-12-13 (P4B).** Every listed writer accepts `expected_updated_at` and returns `409 {code:"conflict",current}` on a mismatch; `server/src/httpapi/editor_tokens_routes_test.go` exercises each entity plus the stale-write rejection, and [ui-collections-guided.md](ui-collections-guided.md) 17.1 is the as-shipped table. No route is unconditional except secrets, users, chat attachments, and deletes.

## 13. Decisions settled in review

| # | Decision | State |
|---|---|---|
| O-1 | Theme controls inside Chat Config: one draft, live preview, Save commits. | **LOCKED (a).** Named theme variants (E-17) make explicit save recoverable: copy-to-new is the backup/experiment primitive, and the `theme/active` row lives in the profile file under that `ui_id`, so variants never cross profiles or UIs. |
| O-2 | Settings navigation. | **LOCKED (a):** grouped page nav + header Select below 760. A-1 accepted. |
| O-3 | Conflict detection before a server token exists. | **LOCKED (a), implemented as a timestamp token:** the client sends the loaded `updatedAt`; the server writes only when it matches (E-18, A-12). No content re-read, no last-write-wins. Only the A-12 writer list is conditional; all other entities stay unconditional. |

Remaining gate: A-12's write-route half (`expectedUpdatedAt` + `409` on `PATCH /user` and the other listed writers) before those channels may render conflict UI; `theme/active` is conditional today. A-1..A-20 are otherwise settled and no open design question remains for this seam.

**Post-landing defect (open, D-173).** `draft.reload(<channel>)` discards every unsaved edit in that channel by design (`adoptLoaded` seeds live and baseline from the response), but three settings pages call it as a single-field reset from `OverrideField.onReset`: `settings/sections/prompt-grouping.tsx:91`, `settings/pages/images.tsx:144`, `settings/pages/scroll.tsx:261`. A field reset must restore that field's baseline value without a channel reload; while it does not, the reload-backed reset needs a confirm that names the channel-wide loss.

## 14. Next session

**P4B (collections, libraries, guided)** reads this page's 4.1-4.3 (shell/action region), 4.6-4.7 (draft + guard), 4.10 (token), 6 (collection base), 5.1 (tab map rows marked P4B), then [ui-design-spec.md](ui-design-spec.md) 2.9, 3.8, 5.2. It must not re-plan the shell, the guard, the save model, or the bounds. **P5** owns the chat settings host and the window-kind table.

**Phase 2 landed 2026-12-13** (slices S1-S7 above): route host with shell keep-alive, page contract + registry, the channel layer, theme variants, and all 13 P4A pages (chat-config, defaults, compression, scroll, connection-roles, queue, images, shared, profile, about, debug, system, backup) are on the working tree with `tsc`/suite/build green.

**Next:** P4B. **Stop for review** after this page's Phase 2 status and A-13..A-20 are read; Phase 3 (collection base) already landed. No implementation in this page is pending. P4B must not re-plan the shell, the guard, the save model, the bounds, the page contract, or the channel layer.
