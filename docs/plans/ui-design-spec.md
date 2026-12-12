# UI and UX design specification - React 19 + Mantine v9 (D-167)

**Status:** LOCKED (2026-12-11). This is the single design contract for the React UI and the shared reference for every UI folder. It was back-propagated from the approved downstream plans and locked by [ui-integration-lock.md](ui-integration-lock.md) section 3. Planning only: no TSX/CSS implementation is authorized by this document.

**Reading depth:** sections 1-5 are the reference contract, not a line-by-line debate list. No pre-blocking decision remains; section 7 records the locked and resolved decisions and their owners. The multi-session arrangement is [ui-refactor-roadmap.md](ui-refactor-roadmap.md).

**Scope:** shell, chat workspace, turn states, rails, tabs, floating windows, notifications, settings/editor surfaces, collection workspaces, guided mode, keyboard contracts, and the cross-app primitive set. The UI host contract in section 0.3 applies to every UI folder, including user-created UIs.

**Related plans:** D-166 [ui-layout-save-state.md](ui-layout-save-state.md) owns the layout/save-state problem statement; D-169 [chat-turn-flow-position.md](chat-turn-flow-position.md) owns the per-flow turn sequencing; D-170 [settings-ia-reorg.md](settings-ia-reorg.md) owns settings information architecture. The D-167 program is [ui-integration-lock.md](ui-integration-lock.md) and [ui-refactor-roadmap.md](ui-refactor-roadmap.md); [ui-refactor-react.md](ui-refactor-react.md) is the historical issue record. This document owns the visual and interaction decisions those plans implement. Do not re-design those scopes in separate documents.

**Evidence base:** current Lit UI audit on 2026-12-11, plus package verification. Mantine is 9.9.1 (not v7). Core now ships `Splitter`, `FloatingWindow` + `useFloatingWindow`, `OverflowList`, `EmptyState`, `Toolbar`, `ActionBar`, `Menubar`, `Typography`, and `Notification`; official `@mantine/lightbox` 9.9.1 replaces the community lightbox lead. Verified extensions: `@gfazioli/mantine-window` 3.4.10 (desktop window chrome, eight resize handles, vw/vh/%, `Window.Group`, persistence, z-order), `@gfazioli/mantine-border-animate` 3.2.3 (animated live/pending border), and `mantine-contextmenu` 9.9.0 (shared imperative menus only). Color schemes use `MantineProvider` with `useMantineColorScheme` and per-scheme palettes. TanStack Virtual 3.14.34 is verified. `streamdown` is rejected for this app because it requires Tailwind; `react-markdown` + `remark-gfm` wrapped in Mantine `Typography` is the markdown path.

---

## 0. Audit, stack, host contract, and design logic

### 0.1 Verified changes that supersede earlier plan assumptions

| Item | Verified fact | Consequence |
|---|---|---|
| Mantine version | 9.9.1 current on 2026-12-11; peer `react ^19.2.0` | Lock `^9.9.1`. "Mantine v7+" is satisfied by v9. |
| Splitter | First-party `Splitter` since 9.3, fixed px/rem panes since 9.4, collapsible, controlled `sizes`, keyboard, `use-splitter` | No custom splitter. Rails and editor panes use `Splitter`. |
| Floating window | Core `FloatingWindow` is a bare draggable Paper; `@gfazioli/mantine-window` 3.4.10 adds desktop chrome, eight resize handles, px/vw/vh/% sizes, responsive values, drag bounds, `keepInBounds`, persistence, z-order, and `Window.Group` layouts | Use `@gfazioli/mantine-window` as the primary; keep core `FloatingWindow` as the zero-dependency fallback. Build only tab identity, dock, host transfer, popout, and per-UI persistence around it. |
| Context menus | `@mantine/core` 9.9.1 `Menu.ContextMenu`: right-click opens the parent menu at the cursor, long-press on touch, keyboard via the controlled `opened` state; `mantine-contextmenu` 9.9.0 is the shared-imperative exception | Native `Menu.ContextMenu` by default. `mantine-contextmenu` only where one menu instance serves many rows. Register actions once for turns, tabs, list rows, and stream. |
| Live/pending border | `@gfazioli/mantine-border-animate` 3.2.3: beam/glow/pulse/draw/dash, progress-driven, reduced-motion aware | Use only on the live tail (draw progress by pipeline step, or beam while waiting). Stop on finalize; never on history. |
| Color schemes | `MantineProvider` `defaultColorScheme`/`forceColorScheme`; `useMantineColorScheme`; per-scheme palettes | No custom scheme store and no `auto`. Persist `light|dark|contrast` in the `theme/active` row. |
| Overflow | First-party `OverflowList`, collapse from end/start, `maxRows`, `maxVisibleItems` | No custom toolbar. Hard-pinned actions use a required `Group`; the rest go to `OverflowList` in array order (P2 F-09). |
| Lightbox | Official `@mantine/lightbox` 9.9.1, embla-based, zoom, thumbnails, video, store API | The wireframe's community lightbox reference is obsolete. |
| Command palette | `@mantine/spotlight` | No custom palette. |
| Modals | `@mantine/modals` manager + core `Modal`/`Drawer`/`Dialog` | No custom dialog family. |
| Notifications | `@mantine/notifications` + core `Notification` | Build only the job store and job card composition. |
| Empty/loading | Core `EmptyState`, `Skeleton`, `Loader`, `LoadingOverlay`, `Progress`, `RingProgress` | No custom state blocks except thin wrappers. |
| Markdown | `streamdown` requires Tailwind, rejected | Use `react-markdown` + `remark-gfm` + `rehype-sanitize` + Mantine `Typography`; code blocks via lazy `@mantine/code-highlight`. |
| Icons | `@tabler/icons-react` 3.57.0 | One icon set; no emoji-as-icon. |
| Virtualization | No Mantine virtualizer; `@tanstack/react-virtual` 3.14.34 | Only the history list virtualizes; current tail does not. |
| UI folders | Server maps `/<ui-id>/<path>` into one build-only static root; no per-file/per-route registration; `/` and `/index.html` are a server 302 to `/<ui-default>/`; the React theme uses path routing | Multi-UI is already possible. Serve only built files under the theme folder plus one generic `index.html` fallback; never serve source folders (P1 H-01/H-03). |

### 0.2 Current-state audit that drives the redesign

| Area | Verified current state | Design response |
|---|---|---|
| Shell | Chat workspace is a CSS grid with two rail widths and a custom `ui-splitter`; party rail and activity rail; composer height is a vertical splitter | Mantine `Splitter` panes with px bounds; composer auto-grows; no vertical composer splitter. |
| Scroll | History is virtualized separately; current turn has its own `max-height:min(42vh,420px)` scroll; media rail scrolls horizontally | One chat scroller. Current tail lives inside it. No internal turn scroll. |
| Turns | User prompt is rendered as a slot of the current turn; party members are separate rows; no turn group; a stopped turn has no badge; history actions are dimmed but always present | User message is a hard boundary card; assistant tail is a group; current tail is the live overlay; explicit failed/broken states; a stop is a complete turn (D-169 M-18). |
| Composer | No draft persistence; token budget is above history; connection picker is in the activity rail; quick actions are a drop-up menu; fixed 150px default height | Draft per chat; token meter in composer; connection picker in composer; quick-action chips with overflow; autosize. |
| Settings | Full-page fixed overlay, no footer, 12 tabs, no dirty state or guard; appearance autosaves while profile/history use explicit save; profile save bar renders twice; per-tab max widths 620-1180 and some unbounded | One editor shell, one action region, one save model, dirty guard, standard content bounds. |
| Editors | Universe editor has no own header, nested tabs, submit-only bar, and a second library action bar below; character editor has its own bar plus the library bar | Same shell for every editor; header + tabs + body + footer; destructive separated; dirty indicator. |
| Collections | Connections already uses master-detail + footer; quick replies are flat inline forms; regex rules are permanently expanded; lorebook is a 3-pane | One collection workspace: optional icon rail, list pane, detail pane, virtualized list, footer actions. |
| Guided | Full-screen overlay with a 300-380px input column and a right request-card column; active step swaps brief to review in the same column | True split view: inputs left, output right, always visible; review never replaces the brief. |
| Notifications | Activity rail only; invisible when the rail is closed; 5s polling; no feed, no thumbnails, no badge, no notification center | One job store, right-rail feed, bottom-right dock, terminal toasts, badge on the rail trigger. |
| Media | Inline image rows with expand/collapse, an inspector dialog, no fullscreen/zoom | Collapsible media turn with reserved aspect box; official lightbox; variants and regenerate. |
| Tokens | `--ui-*` colors/spacing/radius/fonts; 20 KB custom CSS; shadow roots isolate custom CSS; appearance controls edit 11 colors, font size, line height, spacing, radius | Mantine theme generated from `theme/active`; `--ui-*` kept as the public alias contract; CSS layers; no shadow DOM, so custom CSS policy changes. |

### 0.3 UI host contract: one folder is one UI

The reporter's model is locked: a UI is a self-contained static folder. Switching UIs is a deliberate full page load. The server hosts and serves files; it does not share a runtime or component tree between UIs.

**URL and entry**

- UI entry: `/<ui-id>/`, for example `/default/` or `/react/`. The path segment is the UI/theme prefolder; the server only serves built files from that folder.
- `/` and `/index.html` are a server 302 to the configured default UI folder, preserving the raw query string. The shipped default remains `default`.
- **Generic server routing:** `/<theme>/<path>` resolves to a built file under the **build-only static root**; there is no per-file or per-route registration. API routes take precedence. The theme owns its internal router; the server never parses UI routes.
- **Theme-owned router:** the React theme uses path routing (`/chat/<id>`, `/settings/<tab>`, `/window/<kind>`) with the existing query parameters as the compatibility surface. Another theme may use query/hash instead. For path routing, the server serves that UI's `index.html` for an extensionless HTML navigation request. That is one generic fallback, not a registered route. Unknown asset requests return 404.
- Switching UI is `location.assign('/<ui-id>/' + preservedSearch + preservedHash)`. It is always a full document load. If an editor is dirty, the switcher asks Save / Discard / Stay first.
- Preserve `?chat=` and the query/hash parameters across a UI switch. Drop UI-specific `?window=`/`?tab=` values the target UI does not understand; no manifest is needed for this validation.

**Folder contract**

```text
webui/
  default/                   # shipped UI folder; Lit until D-169, React after cutover
    index.html
    assets/...
    ui.json                  # optional metadata; never required for serving
  react/                     # parallel React UI build
    index.html
    assets/...
    ui.json                  # optional metadata; never required for serving
  app/                       # current Lit source; not served directly
  app-react/                 # React source; builds into ../react
  app-classic/               # Lit source after cutover; reference only
  classic-dev/               # optional local Lit build; gitignored, never ships
  .serve/                    # dev-only build-only static root assembled by the harness
    default/
    react/
```

- **No registration gate:** the server is a static delivery system over a build-only root. Any built file under `/<theme>/...` is served directly; a theme does not need a manifest, allowlist, or server-side entry. `/` 302s to the default folder; a UI switch is a full load of that folder.
- `ui.json` is optional metadata only (name, version, apiVersion, entry). It may exist for a switcher or version banner, but it is never required to serve the folder or any of its files.
- A UI folder owns its own router, state, design system, and asset base. It imports no source from another UI folder. The server API is the only shared contract.
- **No metadata gate:** `GET /uis` lists every served folder, including metadata-less folders (`hasMetadata: false`); metadata is cosmetic for the switcher, never a serving condition.
- Cache: `index.html` is `no-cache`; content-hashed assets are immutable. No service worker in the default React UI until the multi-UI story is settled.
- Auth and profile state come from the same cookies and REST endpoints. A UI switch never re-authenticates.

**Per-UI profile state (generic UX storage)**

> **Amended by [ui-state-store.md](ui-state-store.md):** rows are addressed `(ui_id, namespace, key, scope)` with per-row revisions, an optional RFC 7396 merge patch, three caps, and no read-side creation. The block below is the original intent, updated for the theme envelope, the preview-only migration, and the cutover deletion; the store plan owns the exact shape.

Each UI owns generic, opaque rows per user profile. The server does not know what is inside; it only scopes, versions, caps, and stores it. This is the free scope for theme, layout, custom CSS, and future UI-specific preferences, without a server change per feature.

- Scope key: `(ui_id, namespace, key, scope)`. A UI folder is one namespace; two UIs never share a row.
- Payload: opaque JSON object owned by the UI, guarded by a per-row integer revision.
- Endpoints: row read/write through the store contract; a missing row renders defaults and is **not** created on read ([ui-state-store.md](ui-state-store.md) 4, 9, 10).
- Server validation: JSON object, one row cap and one byte cap per UI plus the profile total, integer revision. No server-side schema knowledge, no field validation, no execution.
- Content: `theme/active` (`{activeId, themes:[{id,name,config,updatedAt}]}`, at most 12 named variants), color scheme, per-scheme palettes, `fontBody`/`fontChat`, size preset, custom CSS, `layout/shell`, `tabs/rails`, `windows/*`, `surfaces/*`, `prefs/*`. Chat/lore/settings data stays in its existing owners; these rows are UI-only.
- Conflict: per-row revision; an older write returns 409 and the UI offers Reload/Overwrite. No silent last-write-wins across windows.
- Migration: one preview-only import of `user.config.ui`/`user.config.layout` while React runs at `/react/`. The cutover migration (v23) deletes both keys, the migration code, and the `prefs/migration` row; a profile that never ran React starts from defaults.
- Sync: server is the source; localStorage is an offline mirror; cross-window updates publish the row id and re-read by id.
- Custom CSS is stored in each theme item, capped at 20 KiB by default; the server cap can be raised without a UI schema change. The UI owns the allowlist and safe-mode policy.

**Server work required (owned by [ui-host.md](ui-host.md); implemented after approval)**

- Static 302: `/` and `/index.html` redirect to `/<ui-default>/` and preserve the raw query. The root meta-refresh document and its build copy are deleted in P1.
- Build-only static root: `/<ui-id>/<path>` maps to a built file only. Never serve `webui/app*`, `webui/app-classic`, `node_modules`, `coverage`, scripts, or source files; the dev harness assembles `webui/.serve/`.
- `/<ui-id>/` serves `index.html`; one generic `index.html` fallback serves extensionless HTML navigation for a path-routing UI; unknown assets 404; directory listings are disabled; no per-UI route registration.
- `GET /uis` lists every served folder (authenticated), including metadata-less folders; `ui.json` fields appear when present. No manifest gates serving.
- Per-UI state rows are owned by [ui-state-store.md](ui-state-store.md) 4, 6, 9, 10; do not add per-feature server schema.
- If `ui.json` exists, compare its `apiVersion` with the server build at boot; a mismatch shows a blocking banner with "Reload" and "Open default UI". Skip the handshake when it is absent.

**Parallel-folder decision**

- The new React UI ships as a separate folder (`react/`). Lit remains the shipped default until the D-169 server changes land; afterward it is a source reference only, not served, tested, or promised runnable. This is not a violation of "one bundle" if the invariant is amended to "one bundle per UI folder; one entry document per folder". Switching is a full reload, so the two bundles never share a React tree.
- At cutover, `react/` becomes `default/`. Lit is a source reference only. The only Lit build is the optional local `build:classic` -> gitignored `classic-dev/` for visual/behavior comparison against a pre-cutover data copy. It is not served, tested, packaged, or promised runnable; CI never builds it. Removal is gated on explicit reviewer confirmation.

### 0.4 Mantine coverage matrix and must-build list

Policy: no custom component is authorized unless it appears in the must-build table. Everything else composes Mantine v9 core, official extensions, or the verified third-party packages below.

| Need | Verified solution | Custom? |
|---|---|---|
| App shell, header, rails, center | `AppShell`, `Flex`, `Grid`, `Stack`, `Group`, `Box` | No |
| Resizable/collapsible rails and editor panes | `Splitter` + `Splitter.Pane`, `use-splitter` | Thin wrapper only |
| Split-pane community option | `@gfazioli/mantine-split-pane` 4.2.1 evaluated; core `Splitter` covers px/rem, collapse, keyboard, controlled sizes | No; do not add a second splitter |
| Priority overflow in bars | `OverflowList` | Required group + overflow group |
| Tabs, lazy tabs, single instance | `Tabs` | Tab registry + keep-alive glue |
| Menus, popovers, tooltips | `Menu`, `Popover`, `HoverCard`, `Tooltip` | No |
| Context menus | Native `Menu` + `Menu.ContextMenu`; `mantine-contextmenu` 9.9.0 for shared imperative menus only | Action registry only |
| Live/pending border | `@gfazioli/mantine-border-animate` 3.2.3 (`beam`/`pulse`/`draw`, reduced motion) | Thin live-tail wrapper |
| Command palette | `@mantine/spotlight` | No |
| Dialogs, drawers, confirms | `Modal`, `Drawer`, `Dialog`, `@mantine/modals` | Confirm sheet composition |
| Floating windows | `@gfazioli/mantine-window` 3.4.10 (title bar, 8 handles, px/vw/vh/%, drag bounds, `keepInBounds`, persistence, `Window.Group`, z-order); core `FloatingWindow` as fallback | Window manager/dock/host transfer |
| Color schemes | `MantineProvider`, `useMantineColorScheme`, per-scheme palettes | No |
| Notifications and toasts | `@mantine/notifications`, `Notification` | Job store + job card |
| Lightbox | `@mantine/lightbox` | No |
| Image grid, dropzone | `SimpleGrid`, `AspectRatio`, `Image`, `@mantine/dropzone` | No |
| Forms, dirty state, validation | `@mantine/form` (`isDirty`, `resetDirty`), `Fieldset` | Save/guard controller |
| Empty/loading/error | `EmptyState`, `Skeleton`, `Loader`, `LoadingOverlay`, `Alert` | Thin state block wrappers |
| Progress | `Progress`, `RingProgress`, `SemiCircleProgress` | No |
| Menu bar / desktop menus | `Menubar` | No |
| Toolbars and roving focus | `Toolbar`, `ActionBar` | No |
| Data lists | `DataList`, `Table`, `mantine-datatable` 9.9.2 when sorting/filtering is needed | No |
| Dates, charts, code, JSON, diff, emoji | `@mantine/dates`, `@mantine/charts`, `@mantine/code-highlight` (`CodeHighlight`, `Diff`, `JsonViewer`), `@mantine/emoji` | No |
| Rich text editing | `@mantine/tiptap` if a rich field is required | No |
| Virtualized list | `@tanstack/react-virtual` 3.14.34 | Integration only |
| Markdown display | `react-markdown` + `remark-gfm` + `rehype-sanitize` + `Typography` | Renderer composition |
| Icons | `@tabler/icons-react` 3.57.0 | No |
| Scroll pinning | `use-stick-to-bottom` 1.1.6 candidate, or a 60-line controller if virtualization conflicts | Evaluate in P3A |
| Drag reorder | `@dnd-kit/core` 6.3.1 only if drag-reorder is approved | Deferred; not v1 |

**Must-build custom list**

1. `WindowManager` around `@gfazioli/mantine-window`: tab identity, dock/undock, host transfer, popout, per-window geometry persisted to per-UI state. The extension supplies chrome, resize, bounds, z-order, and `Window.Group`; do not rebuild those.
2. `TabRegistry`: single-instance ownership, lazy mount, keep-alive, move between rails, open as window/page, dirty-tab guard.
3. `Chat turn projection`: user-message card, tail group, current tail, slot checklist, swipe/variant state, failed/broken pipeline states; a stop is complete, never partial.
4. `ChatStream` scroll controller: one scroller, pin threshold, jump-to-latest, virtualization glue, no nested scroll.
5. `JobStore` + `JobDock` + `JobCard`: one source for rail feed, dock, toasts, badges.
6. `ResponsiveToolbar`: a required `Group` for pinned actions plus `OverflowList` in tier order; `OverflowList` does the measuring.
7. `DraftController` + `SurfaceGuard`: dirty baseline, save/discard/confirm, route/close/browser guards, one save model.
8. `ThemeAdapter`: `theme/active` config -> Mantine theme + CSS variables resolver + `--ui-*` aliases + CSS layer order + scheme resolution.
9. `MarkdownStream`: sanitized markdown, incomplete-delimiter handling, code block bridge, streaming caret.
10. `KeyScope`: global vs editable vs overlay shortcut scopes; one registry, one help sheet.
11. `Multi-UI switcher`: optional metadata read, current UI, preserve query, dirty warning. Direct `/<theme>/` access works without metadata.
12. `CrossWindowChannel` is not a custom primitive: P1's `host/sync.ts` publishes `UI_STATE_CHANGED` and each window re-reads one row by id, filters self-echoes, and avoids duplicate toasts.
13. `A11yAnnouncer`: streaming status summaries, job status, save status; not token-by-token.
14. `ConnectionStatus` + `TokenMeter` + `StatusBadge` + `TurnBadge`: small display primitives with one contract.
15. `GuidedSplit`: two-pane input/output composition, not a second wizard engine.
16. `UIStateClient`: read/write per-UI rows through the store contract in [ui-state-store.md](ui-state-store.md) (per-row revision, 409, offline mirror, preview-only migration from the old layout object).

**Extensions of note (verified)**

| Package | Version | Role | Guardrails |
|---|---|---|---|
| `@gfazioli/mantine-window` | 3.4.10 | Primary floating window: chrome, eight resize handles, px/vw/vh/%, responsive bounds, `keepInBounds`, z-order, `Window.Group` layouts, persistence | Docking, tab identity, host transfer, popout, and per-UI geometry are ours. Turn off its localStorage persistence in favor of per-UI state, or use it as a cache. Core `FloatingWindow` remains the fallback. |
| `mantine-contextmenu` | 9.9.0 | Shared imperative menus where one instance serves many rows; submenus, icons, keyboard, RTL | Exception only (P2 F-10a); provider at `zIndex: 300`; never the default right-click path. |
| `@gfazioli/mantine-border-animate` | 3.2.3 | Live/pending tail border; `draw` progress by pipeline step or `beam`/`pulse` while waiting | Only the live tail; `respectReducedMotion`; stop on finalize; never historical turns; no continuous animation on every card. |
| `@mantine/lightbox` | 9.9.1 | Full-screen media, carousel, zoom, thumbnails, video, store API | Official; no custom lightbox. |
| `@mantine/spotlight` | 9.9.1 | Command palette and quick actions | One registry; suppress in editable fields. |
| `mantine-datatable` | 9.9.2 | Data tables needing sorting/filtering/pagination | Use `Table` for simple lists; do not wrap every table. |
| `@gfazioli/mantine-split-pane` | 4.2.1 | Evaluated for split panes | Not adopted: core `Splitter` covers px/rem, collapse, keyboard, controlled sizes. Do not add a second splitter. |

### 0.5 Theme, tokens, color schemes, and CSS contract

**Decision: option A, with one source object and two projections.**

- `theme/active` is the source: `{activeId, themes:[{id,name,config,updatedAt}]}` with at most 12 named variants. Each `config` holds `colorScheme` (`light|dark|contrast`, dark default), per-scheme `palettes {light,dark,contrast}`, `fontBody`, `fontChat`, line height, spacing factor, radius, and custom CSS. Density presets use these existing values, not a separate field.
- `buildMantineTheme(config)` produces the Mantine theme: colors, spacing, radius, font sizes, line heights, component default sizes, `primaryColor`, `primaryShade`.
- A `cssVariablesResolver` maps Mantine semantic variables to the `--ui-*` aliases for the active color scheme, for example `--mantine-color-body: var(--ui-bg)`, `--mantine-color-text: var(--ui-text)`, `--mantine-color-default-border: var(--ui-border)`.
- `applyUiCssVars(config)` writes the same normalized values to document `--ui-*` variables. Custom CSS and third-party UI code read the documented aliases; Mantine components read the generated theme. One object, one palette per scheme, two projections.
- CSS order uses layers: `@layer mantine, mantine-contextmenu, mantine-window, mantine-border-animate, ui-base, ui-components, ui-overrides;`. Import the extension `styles.layer.css` files and put app and profile CSS in later layers. No `!important` except an explicitly documented accessibility escape.
- No second palette, no second spacing scale, no component-local color literals.

**Token map**

Color roles are read from `palettes[activeScheme]` inside `themes[activeId].config`.

| Theme config field | Mantine theme projection | `--ui-*` alias | Consumers |
|---|---|---|---|
| `colorScheme` | `MantineProvider` `defaultColorScheme`/`forceColorScheme` | not a CSS token | light/dark/contrast (dark default) |
| `palettes[scheme].bg` | `--mantine-color-body`, `theme.other.surface0` | `--ui-bg` | app background |
| `palettes[scheme].panel` | `theme.other.surface1` | `--ui-panel` | bars, rails |
| `palettes[scheme].panelRaised` | `theme.other.surface2` | `--ui-panel-raised` | cards, composer |
| `palettes[scheme].border`, `borderStrong` | `--mantine-color-default-border` | `--ui-border`, `--ui-border-strong` | separators |
| `palettes[scheme].text`, `fg`, `muted` | `--mantine-color-text`, `dimmed` | `--ui-text`, `--ui-fg`, `--ui-muted` | type |
| `palettes[scheme].accent` | `primaryColor` palette; `--mantine-primary-color-filled` | `--ui-accent` | primary actions, live ring |
| `palettes[scheme].accentSoft` | `theme.other.accentSoft` | `--ui-accent-soft` | selected rows |
| `palettes[scheme].danger`, `success`, `dialogue`, `action` | semantic theme colors | `--ui-danger`, `--ui-success`, `--ui-dialogue`, `--ui-action` | states |
| `fontBody` | `theme.fontSizes` base, `fontFamily` | `--ui-font-body` | body, title, labels |
| `fontChat` | chat prose font family/size | `--ui-font-chat` | turn prose, reasoning |
| `lineHeight` | `theme.lineHeights` | `--ui-line-height` | prose |
| `spacing` | `theme.spacing` xs..xl, component padding | `--ui-space-1..5` | all layout |
| `radius` | `theme.radius` sm/md/lg, `defaultRadius` | `--ui-radius-sm/md/lg` | controls, cards |
| `size preset` (theme-level) | component `size` defaults + existing scale | not a token | whole app; no new field |
| `customCss` | document layer after tokens | not a token | profile overrides; stored in the theme item |

**Density is a theme preset, not a new profile field**

Do not add `ui.density`. Density is expressed through the theme system with existing Mantine mechanisms: component `size` defaults (`xs`/`sm`/`md`) plus Mantine's theme scale (the existing rem sizing used by the theme). The Appearance surface may expose Compact / Comfortable / Spacious as presets that set those existing values, but the storage is the normal theme config, not a parallel density schema. If no preset is wanted, use Mantine's default `size="sm"` and the existing spacing slider.

| Preset | Mantine component size | Theme scale |
|---|---|---|
| Compact | `xs` | tighter existing spacing/font scale |
| Comfortable | `sm` (default) | theme default |
| Spacious | `md` | looser existing spacing/font scale |

- No new control-height token table, no second spacing scale. Mantine owns the sizes.
- A preset changes control/row size only; it never changes color, radius, or the meaning of a token.

**Color schemes and presets**

- Use `MantineProvider` with `defaultColorScheme="dark"`; set `forceColorScheme` to the pinned scheme.
- `useMantineColorScheme()` drives the Light / Dark / Contrast control. There is no `auto`: no OS-listener path and no second resolution layer.
- Persist `colorScheme` and the per-scheme palettes in the `theme/active` row. Do not create a parallel scheme store.
- Contrast is a named scheme with its own palette: higher border/muted contrast, no low-contrast surface-only distinction, and a 3px focus ring.
- Dark is the default. Light and contrast change colors only; typography, size preset, and radius stay theme-owned.
- Never encode state by hue alone. Every state also has an icon, label, or border pattern.

**Custom CSS compatibility**

- There is no shadow DOM in React/Mantine. The old "shadow roots isolate custom CSS" invariant cannot survive unchanged.
- Keep custom CSS: store it in each theme item (20 KiB default cap; the server cap can be raised without a UI schema change).
- Apply order: tokens first, then custom CSS, in the `ui-overrides` layer.
- Allow custom CSS to target `:root`, documented `--ui-*` variables, and stable `data-ui-*` attributes or `ui-*` classes. Targeting Mantine internal classes is unsupported and may break on upgrade.
- Because Mantine portals render into `document.body`, document-level custom CSS now reaches dialogs and windows. This is more powerful and more dangerous. State it in `ui-styling.md`; do not pretend isolation still exists.
- Offer a "safe mode" toggle that disables custom CSS for troubleshooting. Do not silently ignore a broken stylesheet.

**Z-index ladder**

Keep Mantine's overlay defaults. Only two values are owned:

| Layer | Value | Source |
|---|---|---|
| In-app floating windows | 100-149 | `Window.Group initialZIndex`/`maxZIndex` in the shell window layer (P2 F-11) |
| Secondary context-menu provider | 300 | `mantine-contextmenu`, lowered from its 9999 default (P2 F-10a only) |
| Everything else | Mantine defaults | modal 200; popover/menu/tooltip 300; notifications/lightbox/spotlight 400 |

Only `design/z-index.ts` exports `window`, `windowMax`, and `contextMenu`. No component passes `zIndex` for a menu, modal, tooltip, toast, or lightbox. Windows render inline in the shell window layer, never portalled to `document.body`, so menus and modals always paint above them.

**Icons and imagery**

- `@tabler/icons-react`, 16/18/20 px sizes, 1.5 stroke. No filled/outline mixing within one action row.
- Avatars: `Avatar` with image, initials fallback, and a deterministic color from the entity id. No emoji avatars in chrome.

### 0.6 Design logic (why the placement is what it is)

- **Frequency first:** anything used on every turn (send, stop, edit, regenerate, swipe, copy, jump to latest) is always visible. Branch, delete, move, details, and raw payload are hover/focus or overflow. This is why the current history row's always-dimmed five-icon row is replaced by copy + kebab, and the current turn keeps its full action set.
- **Gestalt proximity and common region:** actions live in the region they affect. Turn actions sit in the turn header/footer, not in a global toolbar. Editor save sits in the editor footer, not at the page bottom. Job controls sit on the job card, not in a remote status bar.
- **Figure/ground:** the stream is the content plane; bars, rails, and composer are chrome. Chrome uses the panel surface, content uses the base/raised surfaces, and only live/overlay states get an accent ring. This removes the current "everything is a card" flatness.
- **Fitts and reach:** primary commit actions are large and at the edge nearest the work (Send at the composer's right edge; Save at the footer's right edge). Destructive actions are smaller, separated, and require confirmation.
- **Progressive disclosure:** advanced settings collapse into sections; collections show one detail editor instead of every row expanded; per-turn diagnostics move to a details window. Nothing is removed, only deferred.
- **Symmetry and transfer:** left and right rails are the same component. A tab can move between them, become a floating window, or become a full-page surface without changing identity. Users learn one tab model, not four.
- **Single scroll, single source:** the chat is one document. Splitting history and current turn into two scroll containers makes the reader lose the turn boundary. The fix is structural, not cosmetic.
- **State completeness:** every panel, tab, turn, media item, and job has empty, loading, active, error, and retry states designed before the happy path.

---

## 1. Layout, spacing, and resize grid

### 1.1 Region model

```text
+--------------------------------------------------------------------------------+
| MAIN BAR  brand/global menu | chat actions (priority + overflow) | title | close |
+----------------+---------------------------------------------+-----------------+
| LEFT RAIL      | CONTEXT BAR  history | turn count | view    | RIGHT RAIL      |
| tab strip      +---------------------------------------------+ job pulse       |
| panel          | CHAT STREAM - one scroll container           | tab strip       |
| (scroll)       |   boundary turns + sealed tail groups +      | panel           |
|                |   current tail overlay                       | (scroll)        |
| status         +---------------------------------------------+ status          |
|                | COMPOSER  token | input | send              |                 |
|                | mode | connection | quick actions | menu   |                 |
+----------------+---------------------------------------------+-----------------+
| JOB DOCK (bottom-right, floats above content, survives rail collapse)            |
+--------------------------------------------------------------------------------+
```

- The app root is `height:100dvh`, not `100vh`. It never scrolls; regions own their scrolling.
- The main bar and context bar are chrome. The chat stream is content. The composer is the primary input, visually raised and never crowded.
- The left and right rails are the same component with different default tab assignments. Neither is "the party rail" or "the activity rail" by construction.
- Floating windows and lightboxes sit above the shell; they are not layout regions.

### 1.2 Region sizing table

| Region | Sizing rule | Min | Max | Default | Scroll owner | Collapse |
|---|---|---|---|---|---|---|
| Main bar | flex, `min-width:0`, no wrap | 0 | 100% | 48-56 | none | center actions overflow |
| Left rail | Splitter fixed pane | 220 | 420 | `clamp(240px,18vw,300px)` | panel body | icon rail 56 |
| Right rail | Splitter fixed pane | 260 | 480 | `clamp(280px,20vw,340px)` | panel body | icon rail 56 |
| Center | Splitter flexible pane | 560 desktop, 0 compact | remaining | `flex:1` | chat stream | rails collapse first |
| Context bar | flex, no wrap | 0 | 100% | 40 | none | actions overflow |
| Chat stream | grid row `minmax(0,1fr)` | 0 | 100% | remaining | stream | none |
| Composer | grid row auto | 2 rows | 30dvh | auto | none | labels collapse |
| Job dock | fixed overlay | 18rem | 24rem | `clamp(18rem,24vw,24rem)` | feed | pill |
| Editor overlay | fixed overlay | 0 | 100% | inset 0 | body | list pane collapses |
| Dialog | Modal | 360 | 640 | `min(92vw,40rem)` | body | none |
| Floating window | `@gfazioli/mantine-window` | 320x240 | 92vw x 88dvh | `clamp(360px,34vw,560px)` x `clamp(320px,50dvh,640px)` | body | dock when the surface declares a rail host |
| Collection list | Splitter pane | 200 | 380 | `clamp(220px,22vw,320px)` | list | becomes master view |
| Turn cards (user + assistant) | block, fills stream | 0 | 100% | 100% | none | none |

**Boundary card meaning:** "boundary card" is the user-message card that starts a turn. It is not a separate fixed-width container and it is not a bubble. It spans the same full width and seams as the center chat history cards, with `min-width:0` so text truncates instead of pushing the layout. Text uses the card width; do not cap the card or its prose to a fixed measure. Use a max width only in settings/forms where full-bleed genuinely harms reading, and prefer a percentage/viewport bound over a fixed pixel value.

### 1.3 Fluid layout rules (mandatory)

1. Never set a hardcoded `width: <px>` on a layout container, card, toolbar, or panel. Use `flex`, CSS Grid `fr`/`minmax()`, `clamp()`, `min()`, `max()`, and percentages.
2. Explicit `min-width`/`max-width` bounds are required, not forbidden. They are the guardrails that make fluid layout safe.
3. Put `min-width: 0` on every flex/grid child that contains text, badges, or an inner grid. Without it, truncation and overflow fail.
4. Cards, toolbars, and panels fill available width. Max width is a rare readability guard: use `%`/`vw` first; use `ch` only for settings/dialog prose, never for chat cards. Max height uses `dvh`/`vh` for media and panels. Do not use a fixed `height` for content.
5. The chat stream is the only vertical scroll owner in the center. Panels and windows may scroll independently; turns, media, and reasoning may not.
6. Horizontal overflow is allowed only for tab strips, code blocks, and media rails. Action bars must overflow into menus, never wrap or scroll.
7. Use Mantine spacing tokens for padding, gap, and margin. One-pixel borders and hairline dividers are the only sub-token values.
8. Any new surface must declare its min, max, scroll owner, and collapse behavior in this table before implementation.
9. A card's width is `100%` of its region; never cap a card or its chat prose to a fixed measure. The center's 560px min (until compact mode) is the only routine width guard; max widths belong to settings/forms, not the chat stream.

### 1.4 Resize and collapse grid

- Rails use `Splitter` with fixed px panes and a flexible center. The center carries `min="560px"`; the rails carry their min/max.
- Dragging a rail below its `min` snaps to the collapsed 56px icon rail. Dragging above the collapse threshold restores the last expanded width.
- Double-click the handle resets the default. `Enter` toggles collapse. Arrow keys resize 12px; `Shift` + arrow resizes 40px; `Home`/`End` jump to min/max.
- The splitter handle has an 8px hit area, a 1px visible line, and a stronger hover/focus line. The cursor is `col-resize`; the accessible label is "Resize left/right rail".
- On viewport shrink: shrink both rails proportionally first; then auto-collapse the right rail; then the left; then switch to overlay drawers; never shrink the center below 560 until overlay mode.
- The user's manual expansion is remembered per viewport class. A user who expands a rail at 1600 should not get a surprise at 1280; the app clamps to the class default.
- Composer height is content-driven. The old vertical splitter is retired. A user who wants a taller composer grows the textarea (autosize up to 8 rows or 30dvh).
- Layout persistence: rail widths, collapsed states, tab hosts, active tabs, window geometry. Debounce 300ms. Store under the per-UI profile state; localStorage is an offline mirror only.

### 1.5 Responsive ladder

| Container width | Rails | Center | Composer | Notes |
|---|---|---|---|---|
| >= 1440 | both expanded, defaults 300/340 | >= 560 | full utility row | ideal desktop |
| 1200-1439 | both expanded, defaults 260/300 | >= 560 | full | rails clamp |
| 1080-1199 | right auto-collapsed to 56 | >= 560 | full | job dock carries notifications |
| 960-1079 | both icon rails 56 | >= 560 | labels hidden for secondary controls | tab tooltips, badges |
| 820-959 | rails become overlay drawers | full width, min 0 | compact utility | 56px trigger buttons in main bar |
| < 820 | drawers + single column | full width | two-row compact | tabs scroll; advanced controls in menus |

- Use container queries for internal components: rail panel switches to icon-only header below 280; turn header moves secondary actions to a kebab below 520; composer hides labels below 560; collection switches from list/detail to master -> detail below 760.
- Do not use a separate mobile bundle. Compact mode is the same React app with the same data and state.

### 1.6 Spacing and size presets

- Base grid: 4px. Mantine spacing: `xs 0.5rem`, `sm 0.75rem`, `md 1rem`, `lg 1.5rem`, `xl 2rem`. Map `--ui-space-1..5` to these values; do not invent a parallel scale.
- Region padding: main bar 8/12; rails 8; context bar 8/12; stream 16/24; composer 8/12; editor body 16/24; footer 12/16; dialog 16/20.
- Vertical rhythm: 12 between turn groups, 4 between messages in a group, 24 between sections, 12 between form fields, 4 between label and control.
- Alignment: turn headers align speaker identity left, metadata and actions right. Form labels align to the control edge; action rows align to the footer edge.
- Size presets (Compact/Comfortable/Spacious) are theme presets that set Mantine component `size` and the existing scale; they are not a separate density field or a second spacing scale.
- Text measure: chat cards fill the stream; settings helper text 64ch; dialog body 56ch; table cells truncate with a tooltip.

### 1.7 Surface hierarchy and elevation

| Layer | Surface | Usage | Border | Shadow |
|---|---|---|---|---|
| L0 | `--ui-bg` | app background, chat stream | none | none |
| L1 | `--ui-panel` | main bar, rails, context bar | 1px `--ui-border` | none |
| L2 | `--ui-panel-raised` | turn cards, list rows, composer | 1px border | none |
| L3 | raised + shadow | floating windows, dialogs, lightbox | 1px border | `theme.shadows.md` |
| Scrim | black 45-60% | modal/drawer/lightbox backdrop | none | none |

- Static cards do not use shadows. Shadows mean "this layer floats and can be dismissed".
- Hover uses a 4-6% background shift, not a transform. Selected uses a 2px accent start border plus an icon or check, never color alone.
- The current tail gets a 2px accent ring and a "Live" badge. Historical turns do not.
- The composer uses the raised surface plus a top border; it must read as the input, not as another card in the stream.

### 1.8 Surface family geometry

| Surface | Anatomy | Sizing | Behavior |
|---|---|---|---|
| Full-page overlay | header 56, tab strip 40, body scroll, footer 56 | fills the app viewport | route/tab addressable; close returns; pop out; collapse list pane |
| Standard dialog | title, body, footer | 360-640 max, 85dvh | modal, focus trap, Esc, backdrop optional |
| Floating window | Window title bar, body, eight resize handles | 320x240 min, 92vw/88dvh max | non-modal, draggable/resizable, `Window.Group`, dock, popout, persist |
| 3-pane workspace | icon rail 48 (optional), list 200-380, detail flex, footer | overlay or window | list/detail switch at <760 |
| Lightbox | media, caption, thumbnails, toolbar | full screen | official `@mantine/lightbox` |
| Drawer | header, body | 320-420 | compact-mode rail/panel, focus trap, Esc |

**Surface transfer rule:** the same content surface can be a full page, a floating window, or a docked tab where the surface's registry row declares that host. The surface type changes; the content identity, dirty state, and tab id do not. Closing a surface with unsaved changes runs the same guard. This is the single model behind "settings page", "settings dialog", and "settings window".

### 1.9 Z-index and overlay stacking

- Only `design/z-index.ts` exports `window`, `windowMax`, and `contextMenu` (0.5); every other layer keeps the Mantine default.
- A menu, popover, or tooltip opened inside a floating window paints above that window (300 > 149). A menu opened inside a modal paints above that modal. Do not pass `zIndex` to force either case.
- Only one modal stack and one lightbox at a time. Floating windows can stack; the focused window gets `shadow="lg"` and a stronger border.
- Toasts never block pointer events on the composer; the job dock is collapsible and offset above the composer's safe area.

### 1.10 Layout state and defaults

- Shell classes are P2's: `xl` (>= 1440) left 300 / right 340; `wide` (1200-1439) 260 / 300; `laptop` (1080-1199) 260 / right 56; `compact` (960-1079) 56 / 56; `overlay` (< 960) drawers, one at a time, close on scrim/Esc.
- Rail tabs: left Party, Lore, Queue; right Notifications, Media. Composer is two rows above `compact`; the context bar is visible from `compact` up.
- A class change recomputes the class defaults and clamps; it never expands what the class collapses.
- Persisted per profile and per UI id. A "Reset layout" action lives in the global menu and in Settings -> Appearance/Layout.
- The layout object is sparse. Do not mirror server defaults; only store user overrides.

---

## 2. Control grouping and progressive disclosure taxonomy

### 2.1 Frequency tiers

| Tier | Definition | Visibility | Examples |
|---|---|---|---|
| T0 | Every turn or every few seconds | always visible | Send, Stop, Stop & Send, Edit current, Regenerate, Swipe prev/next, Copy, Jump to latest, Stop job, Save when dirty |
| T1 | A few times per turn | hover/focus, kebab on touch | Branch, Delete, Move, Details, Regenerate member, Expand reasoning, Edit prompt |
| T2 | Rare or diagnostic | overflow menu | Raw payload, Copy id, Export, Debug, Reset layout, Reindex |
| T3 | Global or advanced | Spotlight, settings, shortcuts | Theme, size preset, shortcuts, connection defaults |

Rules:
- A T0 action is never hidden behind a hover on any pointer type. On coarse pointers, T1 actions move into an always-visible kebab.
- A destructive action is never T0 without a confirmation. Delete is T1/T2 with a confirm.
- If space is insufficient, collapse T1 first, then T2; never collapse T0 below an icon with an accessible name.
- Every overflow menu preserves order, icons, labels, and shortcut hints. Do not use a different vocabulary in the menu.

### 2.2 Action weight

| Weight | Component | Usage | Examples |
|---|---|---|---|
| Primary | filled `Button`, accent | one per region, commit/progress | Send, Save, Start chat, Generate |
| Secondary | `variant="default"` or outline | peer action, reversible | Regenerate, Continue, Open |
| Tertiary | `variant="subtle"` or `ActionIcon` ghost | low-weight, repeated | Edit, Copy, Swipe, Close, Details |
| Destructive | danger text/outline; filled only in a destructive confirm | irreversible | Delete, Clear queue, Discard |
| Link | `Anchor` | navigation, no commit | Manage connections, View all |

- One filled primary per action region. If two actions feel primary, the region is wrong; split it.
- Loading keeps the button width: spinner replaces the leading icon, label does not change. Disable double submit; do not disable the whole form.
- Icon-only buttons require `aria-label` and a `Tooltip`. Primary actions always have text unless the container is an icon rail.
- Button order in LTR: destructive far left, secondary, cancel, primary at the right edge.

### 2.3 Main bar

| Zone | Contents | Behavior |
|---|---|---|
| Left | brand mark, UI name, global menu trigger | opens `Menubar`/`Menu`: New chat, Chats, Universes, Characters, Lorebooks, Promptbook, Settings, Appearance/Color scheme, Switch UI, Shortcuts, Log out |
| Center | chat actions in priority order: New chat, Search, Branch, Chat settings, Export, More | `OverflowList`; labels on wide, icons on narrow; never wraps |
| Right | connection status dot, chat title, universe/scenario subtitle, Close chat | title truncates; click opens chat info popover; close is icon + label on wide |

- The global menu is one trigger, not a second bar. The wireframe's "global dropdown" is the brand menu, not a second row.
- Chat actions never move into the global menu; global actions never appear only in the chat group. Spotlight exposes both.
- The close action returns to the landing/library surface, not the browser tab. It is guarded when a draft/editor is dirty.

### 2.4 Context bar

- Left: History button with total turns, Browse.
- Center: current turn ordinal, branch name/badge, sync status.
- Right: jump to latest, collapse/expand all reasoning, left/right rail toggles with badges, overflow (filters, export, raw).
- Height 40; one line; no wrap; middle truncation for the branch name.
- The context bar is not a second main bar. It contains only stream-scoped controls.

### 2.5 Turn actions

| Location | Always visible | Hover/focus | Overflow |
|---|---|---|---|
| Boundary (user) card | Copy, Edit, Kebab | Branch, Delete, Details | Move, raw |
| Tail group header | Regenerate chain, Copy turn, Kebab | Delete tail, Details | Branch from here, export |
| Message header | Copy, Variant arrows if variants exist, Kebab | Edit, Regenerate, Branch, Delete | Details, raw, move |
| Current turn message | Edit, Regenerate, Variant arrows, Stop (while live), Delete | Details, Continue | Regenerate chain, raw |
| Party member | Copy, Regenerate member, Kebab | Edit, Delete | Details |
| Media turn | Expand/collapse, Lightbox, Variants | Regenerate, Edit prompt, Delete | Details, download |
| Reasoning | Expand/collapse, Open | Copy, Details | Search inside |

- Current-turn actions are never hover-only. Historical actions use copy + kebab at rest; the rest appear on hover/focus. This matches frequency and reduces the current row's five permanent icons.
- Variants use `ActionIcon` prev, a `Text` `n/m`, `ActionIcon` next, and a regenerate icon. Below 520px container width they collapse into a "Variants (n)" menu.
- Right-click a turn, tab, or collection row opens the native `Menu.ContextMenu` with the same action set as its kebab. Register the actions once; do not maintain a second right-click vocabulary.
- Regeneration menus state the cascade in one line: "Regenerate this reply only" vs "Regenerate the whole turn (2 party + follow-up)". No silent cascade.
- Delete confirmation names the target and the number of rows/turns affected. Bulk delete uses `ActionBar` at the bottom of the stream with a count and cancel.

### 2.6 Composer

Row 1: token meter, textarea, Send/Stop.
Row 2: mode menu, connection picker, quick actions, starred, overflow.

| Control | Width rule | Narrow behavior | Notes |
|---|---|---|---|
| Token meter | 4-6ch + tooltip | icon + count | draft tokens, debounced 300ms; warning at 80% |
| Textarea | `flex:1`, min 0 | full row | autosize 1-8 rows, max 30dvh; no manual resize |
| Send | auto | icon + label if space | primary; label changes to Stop/Stop & Send |
| Mode | auto | icon + menu | Chat or Image; tooltip explains |
| Connection | `flex:1`, max 20rem | icon + popover | shows model + context; invalid state links to settings |
| Quick actions | `flex:2`, OverflowList | chips -> menu | programmable quick replies, `/` menu |
| Starred | icon | icon | opens starred prompts |
| Overflow | icon | icon | manage quick replies, commands, confirm-cancel preference |

- Compose modes are Chat and Image. Continue is a turn action, not a composer mode; Impersonate is not offered.
- The composer never wraps. At narrow width, the second row uses `OverflowList` and icon-only controls; the textarea and Send never shrink below usable sizes.
- The old drop-up menu is replaced by chips + overflow, not removed. All commands remain reachable.
- `/` opens the quick-reply/command menu anchored above the composer. Arrow keys navigate, Enter/Tab insert, Esc closes, focus stays in the textarea.
- Enter sends only on a fine pointer without Shift. Shift+Enter inserts a newline. Ctrl/Cmd+Enter always sends. On touch, Enter inserts a newline; the Send button is the commit. IME composition never sends.
- Stop semantics: Stop cancels text generation only; queued image work is untouched. Stop & Send keeps the typed text and stops the current text job. The confirm preference is preserved.
- Draft: per-chat in Zustand, mirrored to localStorage; restored on chat switch and reload; cleared only after a successful send; preserved on failure. No lost input on network or provider errors.
- Send failure: inline `Alert` above the composer with the request id after an automatic re-send fails; the text remains; focus returns to the textarea. No transport Retry button.
- Offline: a global banner; the composer explains why Send is disabled instead of silently disabling it; the draft stays.

### 2.7 Rail tab strip and panel header

- Expanded rail: horizontal tab strip, icon + label + count/dirty/live badge; close on hover; context menu for Move left/right, Open in window, Open full page, Pin, Close.
- Collapsed rail: vertical icon stack, 44px targets, tooltips, count badges; click focuses the tab and expands to the last width; pin keeps it expanded.
- Tab strip overflow uses a menu; it never wraps or becomes a second row.
- Panel header: title, count, search, filter, refresh, actions menu. Optional footer for a primary panel action.
- Job pulse strip above the right rail tabs: active count + worst status; click opens Notifications. It stays visible when another tab is active.

### 2.8 Settings and editor action regions

- Exactly one action region per surface. The header may carry surface-transfer actions (pop out, expand, close), never Save.
- Footer left: dirty indicator, destructive action separated by a divider. Footer right: Cancel (ghost), Save (primary).
- Dirty indicator: 6px dot + "Unsaved changes"; title tab dot; Save enabled. Clean: "All changes saved" muted; Save disabled.
- Saving: Save shows loading; the form stays editable; a second save is blocked; success shows "Saved" for 2 seconds.
- Save error: inline `Alert` above the footer, Retry, and the dirty state remains. Do not lose the draft.
- Delete: separated, danger; confirm dialog with the entity name; high-impact types require the name typed or a checkbox. On success, close the surface or select the next item.
- Test/verify actions (e.g. connection test) are secondary, live in the section they test, and report inline. A toast alone is not sufficient.
- No inline save bars inside a tab. No second library action bar. The current Profile double save bar and the universe/character duplicate bars are defects this contract removes.

### 2.9 Collection workspace

- Optional 48px icon rail for sections; list pane 200-380; detail pane flexible.
- List header: search, filter chips, sort menu, add button, count. One line; overflow into menu.
- Rows: title, one meta line, up to two badges; selected state; hover kebab; keyboard up/down/Enter.
- Virtualize above 50 rows. Preserve selection across filtering; show a "filtered" count; filter-empty state with Clear filters.
- Detail header: title, badges, actions (duplicate, delete), close/back on compact.
- New item opens the detail in create mode with a "New" row in the list; cancel/back uses the dirty guard.
- Bulk selection enters `ActionBar` mode with count, clear, and the destructive action. No second inline bulk bar.

### 2.10 Overflow rules

- Hard-pinned actions (Send/Stop, Save) render in a required `Group` that never compresses. Everything else goes to `OverflowList` in array order: T0 first, then T1 by frequency, then T2 (P2 F-09).
- The overflow trigger is a `Menu` with the same icons, labels, shortcut hints, and danger styling.
- There is no floor/keep-one rule inside `OverflowList`: the required group keeps the primary visible, and the list collapses from the end into the menu.
- Tab strips use `Scroller`/horizontal scroll; action bars never do.
- Test every toolbar at container widths 320, 480, 640, 960, 1280, 1600. No wrap, no clipped hit areas, no horizontal page scroll.

### 2.11 Forbidden patterns

- Two action bars for one scope; duplicate Save; primary action only at the bottom of a long page.
- Icon-only primary actions; unlabeled icon buttons; emoji as icons.
- Hover-only actions on touch; hidden Send/Stop; disabled buttons without a reason.
- Nested vertical scroll in the chat stream; fixed height on text content.
- Hardcoded container widths; hardcoded colors; a second spacing scale.
- Autosave mixed with explicit save in one navigation family.
- A modal for a long editor; a full page for a two-field confirm.

---

## 3. Turn, panel, and notification visual states

### 3.1 Turn model projection

The reporter's lifecycle is the model. The UI projects it; it does not invent a second definition.

| Backend concept | UI element | Boundary rule |
|---|---|---|
| `history` user row | Boundary card | Hard delimiter. Starts a turn group. Never inside the live tail. |
| `history` non-user rows after the last user | Sealed tail group | Rendered as a group of assistant/party/follow-up messages. |
| `current_turn` | Live tail group | Transient overlay over the tail after the last user. Never contains a user message. |
| `universe_primary` slot (2a) | Universe message | First live message in the tail. |
| `party_responses[]` (2b) | Party member messages | Nested party group inside the tail. |
| `universe_followup` (2c) | Follow-up message | Last live message in the tail. |
| Swipes/candidates | Variant control per message | In-memory until settled; debounced sync; a subtle status, not a modal. |
| Greeting | Greeting card (Turn 0) | Not a user boundary; carousel variants. |
| Stopped turn | No badge; the committed prefix is the reply | Stop is complete (D-169 M-18). The user can continue, regenerate, edit, or delete. |
| Broken pipeline (last row is user) | Live tail empty state | Explicit "No reply yet" + Generate reply; no auto-generation. |
| Torn-down / aborted history | Sealed history | Same as sealed tail; no stored stop marker exists (D-169 M-18). |

Terminology in the UI:
- **Turn**: one user boundary plus the assistant tail that follows it. A greeting is Turn 0 and has no user boundary.
- **Message**: one rendered row. A turn contains one boundary message and one or more tail messages.
- **Tail**: the assistant-produced messages after a user boundary.
- **Live tail**: the current transient tail.
- **Slot**: a generation unit inside the live tail (universe primary, party member, follow-up).
- **Variant**: a swipe/candidate for one slot. Variants belong to a message, not to a turn.
- **Sealed**: persisted and no longer swipable through the live buffer; historical edits still apply through explicit edit/regenerate.

The UI never labels the user message as part of the "current turn". The group header states "Turn N"; the live badge is on the tail, not on the boundary.

### 3.2 Turn group anatomy

```text
BOUNDARY CARD
  header: You | #rowId | time | badges
  body:   user prose / attachments
  actions: copy | edit | kebab

TAIL GROUP
  group header: Turn N | Universe + Party (3) + Follow-up | status | group actions
  connector line (accent when live)
  message card: speaker/avatar | #rowId | origin | badges | time
    body prose
    reasoning disclosure (collapsed)
    media block (if any)
    footer: copy | variant n/m | regenerate | kebab
  message card: party member
  message card: follow-up
```

- The group header is the anchor for "current turn" highlighting. It is a group label, not a separate scrolling panel.
- Party members nest under the group header with a subtle left connector and their own speaker headers. The group can be collapsed to a summary ("Party: 3 replies").
- The group footer can show token count, model/connection, duration, and branch name in a details popover, not in the primary line.
- The boundary card is full-width, tinted, and visually distinct from assistant cards. It is not a right-aligned bubble; long-form roleplay needs full-width readable prose and inline media.
- On ultrawide, the card spans the stream; the text uses the full card width; header and actions remain full-width for alignment.

### 3.3 Visual treatments by state

| State | Border/background | Badges/icons | Body | Actions |
|---|---|---|---|---|
| Boundary (user) | raised surface + neutral tint; 2px neutral start border | You, #row, time, edited | full prose; attachments | copy, edit, kebab (branch, delete, details) |
| Sealed universe | raised surface; 3px accent start border | Universe, #row, time, edited/compressed/stale | prose; reasoning collapsed | copy, edit, regenerate, branch, kebab |
| Sealed party | nested raised surface; 3px teal start border | avatar, name, Party, #row, time | prose | copy, regenerate member, kebab |
| Follow-up | same as universe; accent border + "Follow-up" | Universe, Follow-up | prose | copy, edit, regenerate, kebab |
| Greeting | raised surface; violet start border; "Turn 0" | Greeting, variant n/m | prose/media | prev/next, edit, delete, kebab |
| Reasoning | muted inset block inside a message | Reasoning, token/char count, chevron | collapsed 1-3 line preview; expanded inline | expand/collapse, copy, open window |
| Media turn | raised surface; media block with reserved ratio | Media, count, status | thumbnails/grid; collapsed summary | expand, lightbox, regenerate, edit prompt, variants, delete |
| Current pending | raised + 2px accent ring; dashed inner outline | Live, Pending, step checklist | skeleton placeholders for pending slots | Stop, Regenerate (broken), details |
| Current streaming | raised + 2px accent ring | Live, step states, caret at text end | streaming prose; per-slot stop | Stop, details; edit disabled |
| Current failed | raised + danger ring | Failed (presentation over the job error), error code | inline Alert with reason | Open, Regenerate (new command), Edit, Delete |
| Sealed historical | raised surface; no ring | row/time/origin | prose | copy + kebab; hover actions |
| Broken pipeline | empty live tail; muted dashed ring | No reply yet | EmptyState copy | Generate reply, edit boundary, delete boundary |
| Stale/out of sync | muted surface; warning icon | Out of sync | last known text | Refresh, details |

- A live state always has an accent ring and a "Live" badge. A historical state never does.
- Failed is a presentation label over the job `error`; a stopped turn is complete and carries no warning state. Do not rely on border color.
- The streaming caret is a 2px accent block after the last character; it stops when the slot finalizes. Do not animate every token.
- Current pending slots render as skeletons sized to the expected block (one line for a short reply, three lines for a narrative block), so the scroll height does not jump when text arrives.
- **Live border:** wrap the live tail in `@gfazioli/mantine-border-animate`. Use `variant="draw"` with `progress` = completed pipeline steps (2a/2b/2c) once steps exist; use `beam` or `pulse` while waiting for the first token. Set `respectReducedMotion`; fall back to the static 2px accent ring when reduced motion is on or the animation is disabled. Stop the animation when the slot finalizes; never apply it to historical turns.

### 3.4 Turn badge system

| Badge | Meaning | Color/variant | Placement |
|---|---|---|---|
| You | user boundary | neutral | boundary header |
| Universe | main narrator | accent | message header |
| Party | party member | teal | message header + group summary |
| Greeting | Turn 0 greeting | violet | greeting header |
| Follow-up | 2c message | accent outline | message header |
| `#<id>` | persisted row id | gray | header, details |
| `n/m` | variant position | gray | message footer |
| Edited | edited after commit | gray | header |
| Compressed | prompt compression applied | gray | details |
| Stale | prompt/branch stale | warning | details |
| Paused | job waiting on retry/offline (derived) | warning | job card |
| Failed | generation failed | danger | header |
| Stale sync | view out of sync | warning | group header |
| Branch | branch point/name | gray | group header |
| Image/TTS | attachment type | media icon | media header |
| Queued | job queued | gray | job card |
| Running | job active | accent | job card |
| Done | job completed | success | job card |
| Cancelled | job cancelled | muted | job card |

- Max three badges in a header; the rest go to the details popover. Badges never wrap; the row truncates the speaker name first.
- Badge height 18-20; `Text size="xs"`; no uppercase shouting except two-letter statuses if space is critical.

### 3.5 State matrix

| Turn state | Visual | Primary action | Secondary | Composer | Scroll |
|---|---|---|---|---|---|
| Pending, generation not started | dashed live ring, skeleton | Stop | Details | Stop / Stop & Send | pinned if already at bottom |
| Streaming | live ring, caret, step checklist | Stop | Details, copy received text | Stop & Send | auto only if pinned |
| Completed | normal card, no ring | Regenerate | Edit, variants, delete | Send | no auto |
| Failed | danger ring + Alert | Regenerate (new command) | Edit, delete, copy id | Send | no auto |
| Sealed history | normal card | none (hover) | Copy, edit, branch, delete | Send | no auto |
| Greeting | violet card | Next greeting | Prev, edit, delete | Send | bottom |
| Broken pipeline | empty live tail + EmptyState | Generate reply | Edit/delete boundary | Send | bottom |
| Stale | warning badge | Refresh | Details | Send | preserve |
| Deleted/truncated boundary | list reflows with a toast + Undo if supported | Undo | Dismiss | Send | preserve if possible |

- "Generate reply" on a broken pipeline is explicit. The app never silently generates after a delete.
- On failure, any text already received stays in the card. Never replace it with an empty error box.
- On stop, the card does not disappear or collapse; the committed prefix stays and the turn is complete.

### 3.6 Panel anatomy and states

| Part | Content |
|---|---|
| Header | icon, title, count badge, search, filter, refresh, actions menu |
| Body | list/detail content; the only scroll owner in the panel |
| Footer | optional primary action (e.g. Add member, Clear completed) |
| Empty | icon, one-line explanation, one primary action |
| Loading | 3-5 skeleton rows matching final row height; header stays interactive |
| Error | inline Alert with reason + Retry; filters/selection preserved |
| Locked | permission message + request action; no empty-state confusion |
| Stale | "Updated 30s ago" + refresh; keep the last known content |

- Panel width can be 220 (min) to 480 (max). At <280, the header becomes icon + count; labels move to tooltips.
- Rows truncate the title, keep one meta line, and show at most two badges. The kebab is always visible on touch.
- Lazy tabs render a skeleton, then content. A chunk error shows a Retry and does not take down the shell.

### 3.7 Notification and job card anatomy

| Part | Content |
|---|---|
| Leading | 40px thumbnail when available; status icon otherwise |
| Title | "Image generation", "Universe reply", "Party reply", etc. |
| Subtitle | model/connection or prompt excerpt; one line truncate |
| Status | badge: queued, running, streaming, done, failed, cancelled, paused |
| Progress | determinate bar when known; indeterminate bar when not; token count for streams |
| Meta | elapsed, queue position, attempt count |
| Actions | Stop, Open, Regenerate (image only), Dismiss; overflow for copy id/details |
| Preview | completed media thumbnail (48px) with click to lightbox |

States:
- Queued: clock icon, "Queued #2", cancel.
- Running: indeterminate progress, live excerpt, stop.
- Streaming: token count + last line, stop.
- Completed: thumbnail, "View", dismiss; success does not steal focus.
- Failed: error reason, Open, dismiss; persists until dismissed.
- Cancelled: muted, Open, dismiss.
- Paused/offline: warning, "Waiting for connection", cancel; derived from retry/offline, never stored.

Surfaces:
- **Right rail Notifications tab**: full feed, grouped Active/Completed, filter chips, clear completed, max 50. Header count badge.
- **Job dock**: bottom-right, appears when any job exists, max 3 cards + "+N", collapsible pill with count and worst status. Survives rail collapse and route changes. Keyboard `Ctrl+J`.
- **Toasts**: terminal events and failures only; max 3; 5s for success, persistent for failure; focused window only (`document.hasFocus()`); no toast if the same card is already visible in the expanded dock.

- The dock must not cover the composer's Send button. Offset above the composer safe area and allow collapse.
- Accessibility: job status changes announce as a short polite sentence; progress bars have labels; Stop buttons name the job.
- Image completion shows a thumbnail in the card. A success toast fires only in the focused window when the card is not visible in the expanded dock; the dock pill and rail badge carry the count elsewhere.
- `failed` maps from the job `error`; `paused` is derived from retry/offline. Neither is a stored job phase, and there is no job-level Retry: repair is a new command.

### 3.8 Editor and collection states

| State | Visual | Actions | Guard |
|---|---|---|---|
| Clean | "All changes saved" muted | Save disabled | none |
| Dirty | accent dot + "Unsaved changes"; tab dot | Save enabled, Cancel | route/close/browser guard |
| Saving | Save loading; fields editable | blocked second save | guard remains |
| Saved | "Saved" for 2s | normal | release after save |
| Save error | inline Alert above footer | Retry, copy error | stays dirty |
| Validation error | field errors + summary; focus first invalid | Save blocked | stays dirty |
| Conflict | "Changed elsewhere" Alert | Reload, Overwrite | stays dirty |
| Delete confirm | modal with name | Delete, Cancel | modal trap |
| Deleting | Delete loading | blocked | close on success |
| Empty/new | create form, "New" row | Create, Cancel | guard on cancel |
| Permission denied | locked message | Request access | no editor |
| Loading | skeletons for header/body | none | no editor |

- One save model per navigation family: explicit Save. Only live layout autosaves (with a visible "Saved" indicator). Theme edits preview live and commit on Save; Appearance never autosaves.
- Dirty state derives from a real baseline, not "a field was focused". Use `@mantine/form` initial values or a `DraftController` baseline.
- Every close path runs the same guard: close button, Esc, route change, tab close, window dock, UI switch, browser close.

### 3.9 Media and lightbox states

| State | Visual | Actions |
|---|---|---|
| Queued | reserved aspect box, skeleton, "Queued #n" | cancel |
| Generating | reserved aspect box, shimmer, progress/status | stop |
| Ready | image with reserved ratio, max-height; variant arrows; metadata in details | lightbox, regenerate, edit prompt, variants, delete |
| Failed | error box with reason, not a broken-image icon | regenerate, delete, details |
| Collapsed group | one-line summary + count + thumbnail strip | expand |
| Missing/404 | placeholder with retry | retry, remove |
| Lightbox loading | spinner on dark scrim | close |
| Lightbox error | message + retry | close |

- Media containers always reserve `aspect-ratio` and `max-height` so streaming text below does not jump.
- Inline media never has its own scroll. The lightbox owns zoom/pan.
- Regenerate creates a new variant; it does not silently overwrite the source. Variant selection is explicit.
- The media turn is collapsible as a unit. Collapsed state is session-only and never persisted.

### 3.10 Empty-state copy library

| Surface | Copy | Primary |
|---|---|---|
| No chats | "No chats yet. Start from a universe or a blank chat." | New chat |
| No party | "No party members yet. Add characters to this chat." | Add character |
| No lore | "No lore entries match this chat." | Open lorebook |
| No media | "Images generated in this chat will appear here." | Generate image |
| No jobs | "No active jobs. Long-running generations appear here." | Dismiss |
| No search results | "No matches for '<query>'." | Clear filters |
| No connection | "This chat has no connection." | Choose connection |
| Broken pipeline | "This chat ends with your message." | Generate reply |
| No branches | "No branches from this point yet." | Create branch |
| No quick replies | "No quick replies yet. Create reusable prompts." | New quick reply |
| Empty settings list | "Nothing here yet." | Add item |

- Empty states use `EmptyState` with an icon, one short line, and one action. No illustrations that push the primary action below the fold.
- Loading skeletons match the final layout. No spinners on full panels unless the layout is unknown.

---

## 4. Interaction and keyboard contracts

### 4.1 Scroll contract

- One scroll container: `ChatStream`. It contains sealed history, the live tail, and the media/attachments that belong to turns. Context bar and composer are siblings, not sticky overlays inside the scroller.
- The stream uses native scrolling, `overflow-anchor: none`, and a 48px bottom threshold. `isPinned` starts true on chat open.
- Auto-scroll only when pinned. Smooth scroll for send/new turn; instant for streaming text. If the user scrolls up, unpin immediately, even during streaming.
- When unpinned and new content arrives, show a floating "Jump to latest" pill with a count of new turns/messages. It must not cover the last visible line; position it above the composer.
- Sending always scrolls to the bottom and re-pins, because it is explicit user intent.
- New user message: scroll and pin. New assistant content: pin only if already pinned. Regeneration: preserve pin.
- Reserve media aspect ratios and skeleton heights. Images, thumbnails, and code blocks must not change scroll height after load.
- Virtualize sealed history above 60 turns with `@tanstack/react-virtual`; do not virtualize the live tail. Use dynamic measurement, overscan 6, and a stable key per row. Scroll-to-turn centers the target, unpins, and flashes a 1.5s highlight.
- The History browser opens a separate window/tab with a turn index; it never introduces a nested scroll inside the stream. Jumping closes or keeps the browser according to the user's preference.
- Sync gap/epoch change: fetch a snapshot, preserve the reading position if the anchor row still exists; otherwise show "History refreshed" and a jump-to-latest action.
- `Alt+End` jumps to latest; `Alt+Up`/`Alt+Down` move to the previous/next turn; `Home`/`End` and PageUp/PageDown keep native behavior inside the stream.
- Reduced motion: `scroll-behavior: auto`; no smooth animation.

### 4.2 Composer and send contract

- Enter sends on a fine pointer without Shift. Shift+Enter inserts a newline. Ctrl/Cmd+Enter sends on any pointer. On touch, Enter inserts a newline; the Send button commits.
- IME composition: never send while `isComposing`; keep the candidate window stable.
- Textarea autosize 1-8 rows, max 30dvh. No manual resize handle; the composer grows with content.
- Draft per chat: Zustand state + localStorage mirror; restore on mount, chat switch, and reload; clear after a successful send; preserve on failure. The draft is not shared across chats.
- Token meter: debounced 300ms, shows draft tokens; warning at 80% of context, danger at 100%; tooltip explains the budget.
- Connection picker: shows connection name, model, and context size; invalid/missing shows a warning and a link to Settings -> Connections. Changing it while a text job is active is disabled with a tooltip; image jobs are unaffected.
- Quick actions: `/` opens the menu; typing filters; Arrow keys navigate; Enter/Tab inserts; Esc closes; focus stays in the textarea. Chips insert at the cursor; a configurable chip can send immediately.
- Send button states: Send (idle), Stop & Send (active with text), Stop (active, empty). Confirm-before-stop preference is honored. Stop cancels only text-generation jobs.
- Send failure: automatic idempotent re-send with the same request id; on a definitive failure an inline Alert with the request id; the text stays; focus returns to the textarea. No transport Retry button and no toast-only failure.
- If the connection is missing: the send is blocked with an inline explanation and a "Choose connection" action; do not silently swap connections.

### 4.3 Resize contract

- Splitter handles: drag; keyboard Left/Right or Up/Down 12px; Shift 40px; Home/End min/max; Enter toggle collapse; double-click reset.
- Collapse threshold: below min, snap to 56px icon rail; above threshold, restore the last expanded width. The collapsed rail is never 0 width; its icons remain reachable.
- Center guard: if a drag would put the center below 560, the drag stops at the guard and the opposite rail auto-collapses. If both rails are collapsed and the center is still below 560, switch to overlay mode.
- Rail click-to-toggle: the header chevron collapses/expands; clicking an icon in a collapsed rail focuses that tab and expands the rail to the last width; pin keeps it expanded.
- Persist geometry after 300ms; reset per surface; reset all in Settings.
- Editor list/detail splitters use the same contract with their own min/max. The 3-pane lorebook and connections panes are `Splitter` panes, not custom drag code.
- The floating window resize handles come from `@gfazioli/mantine-window`; arrows 10px, Shift 50px, Home/End min/max; `keepInBounds` keeps the window reachable; persist size on resize end.

### 4.4 Tab contract

- Single instance per tab id. Opening an existing tab focuses it; it does not duplicate. "Open in new window" transfers the host; it does not clone the tab.
- Lazy mount on first activation; keep alive while open; unmount when closed. State lives in Zustand/Query keyed by tab id, so remounting preserves filters, selection, scroll position, and draft.
- Tab context menu: Move to left rail, Move to right rail, Open in floating window, Open full page, Pin, Close. Items the surface does not declare stay absent or disabled. Use the native `Menu.ContextMenu` for right-click and the same items in the tab kebab. Moving a tab preserves its instance state.
- Dirty tabs cannot close silently. The guard offers Save / Discard / Stay. A pinned dirty tab shows the dirty dot until saved/discarded.
- Keyboard: Arrow Left/Right/Home/End within the tab strip; Enter activates; `Alt+W` closes the active tab; middle-click closes when clean.
- Overflow tab menu shows all open tabs with badges; the active tab is marked. The strip never wraps.
- Active tab per rail and per window persists. Closing a rail's last tab shows the rail empty state with a tab picker, not a blank panel.

### 4.5 Floating window, position flexibility, and popout contract

- **Primary window primitive:** `@gfazioli/mantine-window` 3.4.10. It supplies desktop chrome, eight resize handles, px/vw/vh/% sizes, responsive values, drag bounds, `keepInBounds`, z-order, `Window.Group` layouts (snap, fill, columns, rows, tile), and optional persistence. Core `FloatingWindow` is the fallback only if the extension is rejected; do not rebuild chrome or resize logic.
- In-app windows are non-modal. They float above the shell, never reflow the stream or rails, and never block the composer. The user can keep reading or editing the main view while a window is open.
- **Position flexibility is a requirement:** every window keeps its own x/y/width/height, collapsed state, and z-order. Geometry is restored per surface when reopened and clamped when the viewport shrinks (`keepInBounds`). Sizes use vw/vh/% or `clamp()`; no fixed pixel-only window.
- Window manager state: id, tab id, title, icon, geometry, z-index, collapsed, docked rail, popout state. Click focuses and raises; new windows cascade 16px down/right; max five in-app windows before prompting to dock or replace.
- **Window.Group** provides the desktop layouts: snap left/right, fill, columns, rows, tile. Use it for "compare two turns" or "media + details" instead of manually positioning windows.
- Title bar: icon, title, status badge, then `Dock` (rail host only), `Pop out to browser` (when allowed), `Expand to full page` (page route only), and `Close`. No Tools button. Dock returns the tab to its last rail; Expand transfers the same tab to a full-page overlay; Close runs the dirty guard.
- **Pop out to browser:** opens the same tab/content in a separate browser window so it can live on another monitor without disturbing the main view. The popout uses the UI's internal route (`?window=<kind>` or a hash route), one named window per tab/kind, and returns focus to the tab when closed. It is a separate React root with its own Query client; it syncs by BroadcastChannel and REST re-read by id. The main view keeps its scroll, draft, and window layout.
- Popout state is not a clone: edits, selection, and dirty state sync through the same store/API contract. The popout runs the same dirty guard. Do not open two popouts for the same tab id.
- `Esc` closes the focused window only if no popover/menu/modal inside it is open; otherwise it closes that top layer first.
- Persist geometry in the per-UI profile state on drag/resize end, not localStorage alone. localStorage may cache for a fast first paint. Restore only if the window is still on-screen; clamp otherwise.
- Browser child windows (`?window=`) remain supported for multi-monitor use. They do not share the in-app window manager; the UI labels them "Pop out" and gives them a compact shell with the same surface header.
- Master window owns URL history. Child windows do not write chat history URLs.
- Window kinds and default sizes are listed in 5.6. The current default 520x760 for every unsized kind is replaced by per-kind defaults.
- Accessibility: one tab stop per window for the resize handle (arrow keys 10px, Shift 50px, Home/End min/max), title-bar controls labeled, focus returns to the trigger/tab on close.

### 4.6 Overlay and dialog stack

- Stack order (Mantine defaults): shell < drawers < floating windows (100-149) < modal (200) < popover/menu/tooltip (300) < notifications/lightbox/spotlight (400). A menu opened inside a modal paints above that modal.
- Only `design/z-index.ts` exports `window`, `windowMax`, and `contextMenu`; no other layer passes `zIndex`.
- Only the topmost layer handles Esc. Closing a modal returns focus to the trigger. Closing a window returns focus to its tab/trigger.
- Modal backdrops close only when the action is reversible; destructive confirm modals do not close on backdrop.
- Do not open a second modal from a modal. Use a step transition inside the same modal or close and open a new one.
- Full-page overlays are not modals: they do not trap focus in the same way, but they do run the dirty guard and restore focus on close.
- Drawers (compact rails) have a scrim, Esc, focus trap, and swipe-to-dismiss only on touch.

### 4.7 Dirty state, save, and navigation guard

- One save model per family: explicit Save. Only live layout autosaves, with a visible "Saved" indicator; theme preview is a draft committed by Save. They never mix with an explicit form in the same tab.
- Dirty is computed from a real baseline (`@mantine/form` initial values or `DraftController`). Focusing a field is not dirty.
- Guard triggers: close button, Esc, route/tab change, window dock, surface transfer, UI switch, chat switch, browser unload.
- Guard UI: a confirm sheet with Save / Discard / Stay. Save is disabled if validation fails; Discard restores the baseline; Stay returns to the editor.
- Browser unload uses `beforeunload` only when dirty; do not nag otherwise.
- After save, reset the baseline and clear the dirty dot. If the save returns a new version, update the baseline to the server value.
- Conflict: show "Changed elsewhere" with Reload (discard local) and Overwrite (save local). No silent last-write-wins.

### 4.8 Keyboard map

| Scope | Shortcut | Action |
|---|---|---|
| Global | `Ctrl/Cmd+K` | Spotlight |
| Global | `Ctrl/Cmd+B` | Toggle left rail |
| Global | `Ctrl/Cmd+Shift+B` | Toggle right rail |
| Global | `Ctrl/Cmd+J` | Toggle job dock |
| Global | `?` | Shortcut help |
| Global | `Esc` | Close topmost layer |
| Chat | `Alt+Up` / `Alt+Down` | Previous/next turn |
| Chat | `Alt+End` | Jump to latest |
| Chat | `Alt+Left` / `Alt+Right` | Previous/next variant on the focused message |
| Composer | `Enter` | Send (fine pointer, not composing) |
| Composer | `Shift+Enter` | Newline |
| Composer | `Ctrl/Cmd+Enter` | Send |
| Composer | `/` | Quick replies/commands |
| Composer | `Esc` | Close slash menu; otherwise leave the textarea |
| Editor | `Ctrl/Cmd+S` | Save when dirty |
| Editor | `Esc` | Close surface (guarded) |
| Tabs | Arrow keys / Home / End | Move focus |
| Tabs | `Alt+W` | Close active tab |
| Lightbox | Left/Right, `Z`, `T`, `F`, `Esc` | Official lightbox keys |

- Shortcuts are scoped: a global hotkey is suppressed while an editable element has focus unless the shortcut is explicitly allowed (Ctrl/Cmd+Enter, Ctrl/Cmd+S, Ctrl/Cmd+K).
- Do not override browser-reserved shortcuts (Ctrl+W, Ctrl+T, Ctrl+L).
- The shortcut help sheet is generated from the registry so it cannot drift.

### 4.9 Focus and accessibility

- Landmarks: `header`, `nav` for rails, `main` for the stream, `complementary` for panels, `form` for editors.
- Focus ring: 2px accent plus 2px offset; 3px in contrast mode. Never remove the ring; never rely on hover.
- Skip link to the composer and to the stream. Tabs/toolbars use roving tabindex. Menus restore focus.
- Streaming: `aria-busy` on the live tail; announce "Universe is generating", "Reply complete", "Generation stopped", "Generation failed" as polite status. Do not announce every token.
- Virtualized history: `aria-setsize`/`aria-posinset`; focus restoration after delete/regenerate; stable row ids.
- Icon-only buttons: `aria-label`, tooltip, and a visible focus state. Badges have text or accessible names; color is never the only signal.
- Reduced motion: honor `prefers-reduced-motion`; no caret blink if reduced; instant scroll.
- Zoom 200% and reflow at 320px CSS width must not hide primary actions.

### 4.10 Error, reconnect, and recovery

| Failure | UI | Recovery |
|---|---|---|
| SSE drop | top banner "Reconnecting in Ns" | automatic resume from last event id; keep text and draft |
| Chat sync gap | inline banner + "Refresh history" | full snapshot; preserve anchor if possible |
| 401 | refresh once; step-up modal if required | keep draft; retry after auth |
| Provider 4xx/5xx | inline Alert in the turn; copy request id | received text preserved; no duplicate send |
| Rate limit | inline countdown label (`Retry in Ns`) | disable send until reset or allow override |
| Offline | top banner; send explains why blocked | restore on reconnect; draft stays |
| Job failure | job card error + Open (image: Regenerate); focused-window toast | repair is a new command; no job-level Retry; no lost prompt |
| Media failure | media error box + Regenerate/Delete | reserved box prevents layout shift |
| Settings save failure | footer Alert + Retry | dirty state remains |
| UI chunk load failure | panel ErrorState + Retry | shell stays alive |

- Every error has a human sentence, a recovery action when safe, and a copyable technical id. No silent catches.
- Do not clear the composer, draft, or received turn text on error.

### 4.11 Cross-window sync

- Publish a change, then re-read by id. Never send the full record as the source of truth.
- `BroadcastChannel` message types remain: turn update, UI changed, data changed, window closed. Add job status and layout if needed.
- Filter self-echoes with a source id. The master window owns URL history; children do not push routes.
- Toasts are per-window and focused-only (`document.hasFocus()`); the job feed is shared from the server. One completion toast per job id per window; elsewhere the dock pill and rail badge carry the count.
- Browser child windows re-read chat state on focus and after a channel message; no stale forms without a conflict warning.

---

## 5. Cross-app consistency and self-check audit

### 5.1 Primitive inventory

| Primitive | Mantine base | Custom contract | Used by |
|---|---|---|---|
| `AppShell` | `AppShell`, `Splitter` | main bar, rails, center, responsive ladder | every screen |
| `SurfaceFrame` | surface registry | header/body/footer, host transfer gating, dirty guard (P5 registry; P2 `TabRegistry`) | settings, editors, readers |
| `SplitWorkspace` | `Splitter` | rail min/max/collapse, center guard, persistence | chat, editors |
| `TabRegistry` / `TabStrip` | `Tabs`, `Scroller` | single instance, lazy, keep-alive, move | rails, windows |
| `ActionBar` | `Group`, `Button`, `ActionIcon` | primary/secondary/destructive, dirty, loading | editors, dialogs |
| `EditorShell` | `Paper`, `Tabs`, `ScrollArea` | header/tabs/body/footer, save model | settings, libraries |
| `CollectionWorkspace` | `Splitter`, `TextInput`, `Menu` | list/detail, virtualized, filter, add | connections, lore, quick replies, regex |
| `OverflowToolbar` | `Group`, `OverflowList`, `Menu` | required group + overflow in array order, compact representation | main bar, turn actions, composer |
| `ChatStream` | native scroll + `react-virtual` | one scroll, pin, jump, virtualization | chat |
| `TurnGroup` / `TurnCard` | `Paper`, `Group`, `Badge` | boundary/tail/party/live states | chat |
| `TurnActions` | `ActionIcon`, `Menu`, `Tooltip` | tiered visibility, cascade copy | chat |
| `Composer` | `Textarea`, `Button`, `Menu`, `Select` | draft, token, connection, quick actions | chat |
| `JobStore` / `JobDock` / `JobCard` | `Notification`, `Progress`, `Image` | one source, feed/dock/toast, thumbnail | all screens |
| `EmptyStateBlock` / `ErrorBlock` / `SkeletonBlock` | `EmptyState`, `Alert`, `Skeleton` | copy + action + retry, no shift | panels, turns, editors |
| `ConfirmSheet` | `@mantine/modals` | Save/Discard/Stay, destructive text | editors, windows |
| `CommandPalette` | `@mantine/spotlight` | commands, chats, settings, turns | global |
| `ThemeProvider` | `MantineProvider` | `theme/active` config -> theme + vars + layers + scheme + size presets | root |
| `ContextMenu` | `Menu`, `Menu.ContextMenu` | one action registry for turns/tabs/rows/stream; `mantine-contextmenu` only for shared imperative menus | chat, rails, collections |
| `LiveTailBorder` | `@gfazioli/mantine-border-animate` | draw progress by pipeline step, beam/pulse pending, reduced motion | current tail |
| `UIStateClient` | none | one store per row, per-row revision/409, offline mirror (P1, [ui-state-store.md](ui-state-store.md)) | root, layout, windows |
| `ScrollPin` | none | threshold, pinned, jump count | chat |
| `BadgeSet` | `Badge`, `Indicator` | status vocabulary, max three | turns, jobs, editors |
| `MediaFrame` | `AspectRatio`, `Image`, `Skeleton` | reserved ratio, states, lightbox hook | turns, galleries |
| `LightboxHost` | `@mantine/lightbox` | slide data, variants, return focus | media |
| `WindowManager` | `@gfazioli/mantine-window` | dock, popout, host transfer, per-window geometry to UI state | windows |
| `KeyScope` | `useHotkeys` | global/editable/overlay scopes, help | global |
| `A11yAnnouncer` | `VisuallyHidden` + live region | streaming/job/save summaries | global |

### 5.2 Recipes

- **Full page:** route + `EditorShell` -> header (title, transfer, close) -> tab strip or grouped page nav -> body scroll -> footer `ActionBar`. Used by Settings and Libraries; Debug is the settings window at `tab=debug`; Guided is a floating window (P4B).
- **Floating editor:** same `EditorShell`, title bar is the `Window` drag handle, footer is the same `ActionBar`, body scrolls, dock/expand/popout/close in the title bar.
- **Guided window:** a transient `guided` floating window with P2 chrome and a stepper; split body (inputs left, output right), footer `Back`/`Next`/`Finish`/`Cancel`. `Finish` inserts accepted results into the host draft; the host footer is the only Save. No route, tab, or popout.
- **Dialog:** `Modal` with title/body/footer; small forms, confirms, renames. No tabs, no long body.
- **3-pane collection:** icon rail (optional) + list pane + detail pane; list header search/filter/add; footer actions apply to the selected detail; compact mode switches to list -> detail.
- **Turn card:** `TurnCard` with header badges, prose, reasoning, media, actions; user-message and tail variants; live border only for the current tail.
- **Job card:** leading thumb/status, title/subtitle, progress, actions; same card in rail, dock, and (compact) toast.
- **Empty/error/skeleton:** one block per state with the same min-height as the loaded content, so the layout does not jump.

### 5.3 Token and layout rules for every screen

- No hardcoded colors; use Mantine theme tokens or `--ui-*` aliases.
- No hardcoded container widths; use flex/grid/clamp plus min/max bounds.
- `min-width: 0` on flex/grid text children.
- One scroll owner per region; no nested vertical scroll in content.
- One primary action per region; one action region per editor.
- All interactive elements reachable by Tab; visible focus; labels for icons.
- All async surfaces have empty/loading/error/retry.
- All destructive actions confirm and state the blast radius.
- All state changes animate only with `prefers-reduced-motion: no-preference`.

### 5.4 Self-check audit

Run before calling a screen done:

| Check | Pass criteria |
|---|---|
| Hierarchy | One primary action; content/chrome contrast is obvious; no more than three type sizes in a region |
| Frequency | T0 actions visible; T1 hover/kebab; T2 overflow; no primary hidden |
| Overflow | No wrap at 320/480/640/960/1280/1600 container widths; menu preserves labels |
| Scroll | One scroller in chat; no turn/media/reasoning inner scroll; pinned behavior correct |
| States | Empty, loading, active, error/recovery, paused (jobs) all designed and implemented |
| Resize | Center >= 560 until overlay mode; rails collapse to 56; layout persists |
| Tabs | Single instance; lazy; keep-alive; move/dock/window; dirty guard |
| Windows | Drag/resize/constrain; z-order; dock; popout; restore; Esc stack; no state duplication |
| Color scheme | Light/dark/contrast switch; palette matches CSS; no flash; persisted in `theme/active` |
| Dirty | Real baseline; footer indicator; guard on every close path; Save/Discard/Stay |
| Save | One model per family; no duplicate bars; error preserves draft |
| Tokens | No arbitrary color/px; Mantine spacing; one palette; contrast AA |
| Keyboard | Global/chat/composer/editor/lightbox shortcuts work; input scopes respected; help matches |
| A11y | Landmarks, labels, focus return, live regions, reduced motion, 200% zoom |
| Performance | Stream updates re-render only the live slot; history virtualized >60; tabs lazy; bundle per folder |
| Cross-window | Publish/read by id; self-echo filtered; one URL owner; no duplicate toasts |
| Multi-UI | Switch is a full load; query preserved; optional metadata version checked; dirty warning; direct folder access works without metadata |

### 5.5 Anti-patterns and drift traps

- Reintroducing a second scroll container for the current turn or media rail.
- Putting the user message inside the live tail because it is "newest".
- A second action bar in a library wrapper plus the editor.
- Per-tab `max-width` drift; use the shell's content bounds.
- Autosave in one tab of a navigation family and explicit save in another.
- A "current turn" highlight that anchors to a DOM panel instead of the tail group.
- Hiding Send/Stop in an overflow menu at narrow widths.
- Using color alone for failed/stale.
- Fixed pixel widths for cards/toolbars; `min-width` omitted on flex text.
- Custom splitter/lightbox/dialog code when Mantine already ships one.
- Custom CSS targeting Mantine internal class names.
- Duplicate job state in the rail, dock, and toasts.

### 5.6 Migration mapping

| Current Lit surface | New React surface | Hosts | Size |
|---|---|---|---|
| Landing | Landing page | page | - |
| Chat workspace | Chat workspace | page | - |
| `?window=chat-history` | History browser (`history`) | window, popout | 420x720 |
| `?window=party-manager` | Party (`party`) | rail-left, window, popout | 420x640 |
| `?window=media-rail` | Media (`media`) | rail-right, window, popout | 720x520 |
| `?window=activity` | Notifications (`notifications`) | rail-right, window, popout | 420x720 |
| `?window=settings` | Settings (`settings`) | page, window, popout | 960x720 |
| `?window=chat-settings` | Chat settings (`chat-settings`) | window, popout (clean only) | 720x640 |
| `?window=chat-starred` | Starred (`starred`) | window, popout | 420x560 |
| `?window=debug` | Settings window at `tab=debug` | window | 960x720 |
| `?window=context` | Context (`context`) | window, popout | 720x640 |
| `?window=turn-detail` | Turn details (`turn-detail`) | window, popout | 720x640 |
| `?window=chat-lorebook` | Lorebook (`lorebook`) | window, popout | 1100x760 |
| `?window=global-lorebook` | `/library/lorebook` page (P4B) | page | - |
| `?window=ui-kit` | Dev-only kitchen-sink path (P1) | dev page | - |
| - | Guided (`guided`) | transient window | 960x720 |

Sizes are [ui-remaining-surfaces.md](ui-remaining-surfaces.md) section 6 only; the registry's `sizeFor` throws on an unregistered id and no module outside it declares a size. Hosts are declared per surface: `Dock` renders only with a rail host, `Expand` only with a page route, and `Pop out` only when allowed.

Not every surface docks. Rail hosts exist for the five panels (`party`, `lore`, `queue`, `notifications`, `media`); the history, starred, context, turn-detail, lorebook, and chat-settings surfaces are window/popout readers, and guided is transient. Host transfer keeps the tab id, dirty state, and scroll; closing with unsaved changes runs the same guard.

### 5.7 Verification plan

- **Viewport matrix:** 1920, 1600, 1440, 1280, 1080, 1024, 960, 900, 820, 768. Check rail collapse, center min, composer, overflow.
- **Container matrix:** 280, 320, 480, 640 for panels/toolbars; 200-380 for list panes.
- **Visual regression:** Playwright screenshots for every state in 3.3, 3.6, 3.7, 3.8; dark/light/contrast; size presets.
- **Accessibility:** axe on shell, chat, settings, guided; keyboard-only script for send, stop, swipe, edit, settings save, tab move, window dock; 200% zoom.
- **E2E flows (React UI only):** send -> stream -> stop; regenerate; swipe variants; edit boundary; edit assistant; delete boundary; broken pipeline; reconnect; job failure and image regenerate; settings dirty guard; guided window; multi-UI switch; window move/resize/persist; popout and reopen; context menu by mouse and keyboard; color scheme switch. No Lit parity suite; the Lit CDP smoke never gates.
- **Performance budgets:** shell interactive under 2s on a mid-range desktop; streaming updates do not re-render the whole stream; 1000-turn history virtualized; P-2 runs in the dev-server job. Bundle/package budgets are P6 P-5 (380 KB shell / 250 KB per lazy surface / 900 KB initial gzip; 45 MB package) and are recorded in P2.
- **Docs:** update `docs/ARCHITECTURE.md` (React UI, UI folders), `docs/subsystems/ui.md` (owners/routes/windows, internal router, per-UI state), `docs/subsystems/ui-styling.md` (theme mapping, color schemes, CSS layers, no shadow DOM), generated docs, and the plan pages.

---

## 6. Planning arrangement

The multi-session arrangement is owned by [ui-refactor-roadmap.md](ui-refactor-roadmap.md). That page defines the sessions, their inputs, deliverables, gates, copy-paste prompts, phase template, parallelism, and handoff rules.

Shape: P0 design lock -> P1 host/internal router/per-UI state/popout -> P2 design system and shell foundation -> P3A/P3B chat -> P4A/P4B editors -> P5 remaining surfaces -> P6 cutover.

This spec remains the design contract. The roadmap is the execution arrangement. Do not duplicate session tables here.

---

## 7. Decisions: locked and resolved

No item below blocks implementation. 7.1 records the reviewer-locked decisions; 7.2 records items resolved by their owning plan; 7.3 records defaults that can change without re-planning.

### 7.1 Locked by reviewer

| ID | Decision | State |
|---|---|---|
| O-01 | Generic static theme delivery: `/<theme>/<path>` maps to a built file under a build-only static root, not a registered route. `/` 302s to the default UI. Each theme owns its router; the React theme uses path routing with the generic `index.html` fallback, and query/hash remains available to other UIs. | LOCKED |
| O-04 | Custom CSS stays. Theme, layout, custom CSS, and window state live in generic per-profile, per-UI rows (`(ui_id, namespace, key, scope)`); the server scopes/caps/versions and does not know the schema. | LOCKED ([ui-state-store.md](ui-state-store.md)) |
| O-07 | The user-message card spans the same full width as the center chat history cards. No fixed pixel max, no bubble, no prose measure cap; the center keeps a 560px min. | LOCKED |
| O-10 | Jobs remain reachable when the right rail is collapsed; one job store feeds rail, dock, and focused-window terminal toasts. | LOCKED |

### 7.2 Resolved by the owning plan

| ID | Resolution | Owner |
|---|---|---|
| O-02 | `GET /uis` lists every served folder, including metadata-less folders (`hasMetadata: false`); direct `/<theme>/` access never depends on metadata. | P1 [ui-host.md](ui-host.md) |
| O-03 | Theme mapping A: per-scheme palettes -> Mantine theme + `--ui-*` aliases through the `theme/active` envelope. | P2 [ui-foundation.md](ui-foundation.md) |
| O-09 | Explicit Save for editors; live layout autosaves; theme preview commits on Save with named variants. | P4A [ui-editor-shell.md](ui-editor-shell.md) |

### 7.3 Defaults (change later without re-planning)

| ID | Default | Can change without re-planning |
|---|---|---|
| O-05 | Density is folded into theme size presets; no new field | resolved |
| O-06 | Group `Turn N` label with the persisted row id in details | yes |
| O-08 | Party responses nest under the turn group | yes |
| O-11 | Left rail: Party, Lore, Queue; right rail: Notifications, Media | yes |
| O-12 | Compact mode is the same app with drawers below 960; no mobile bundle | yes |
| O-13 | New UI build folder `react/`, source `app-react/`; rename to `default/` at cutover | yes |
| O-14 | Custom CSS cap 20 KB by default; server cap can be raised later | yes |
| O-15 | Connect-Go deferred; REST stays the contract | yes |
| O-16 | Drag-to-dock/drag-reorder deferred; click "Dock"/"Move" first | yes |

### 7.4 Deferred

- Connect-Go transport, drag-to-dock, TTS playback UI, third-party UI authoring template, separate mobile app, advanced retrieval/websearch UI.
- Turn-contract changes are D-169 amendments, not UI changes; this spec does not define them.

---

## 8. Appendices

### 8.1 `theme/active` config -> Mantine -> `--ui-*` mapping

| Theme config field | Mantine | `--ui-*` | Notes |
|---|---|---|---|
| `fontBody` | `theme.fontSizes`, `fontFamily` | `--ui-font-body` | body size 11-22; labels derived |
| `fontChat` | chat prose family/size | `--ui-font-chat` | turn prose, reasoning |
| `lineHeight` | `theme.lineHeights` | `--ui-line-height` | 0 -> browser default |
| `spacing` | `theme.spacing.xs..xl` | `--ui-space-1..5` | factor 0.75-1.35 |
| `radius` | `theme.radius`, `defaultRadius` | `--ui-radius-sm/md/lg` | 0-16 |
| `palettes[scheme].*` | semantic colors + `theme.other` | `--ui-*` | 12 color roles per scheme |
| `colorScheme` | `MantineProvider` scheme + `useMantineColorScheme` | none | light/dark/contrast (dark default) |
| `size preset` (theme-level) | component `size` defaults + existing scale | none | compact/comfortable/spacious; no new field |
| `customCss` | document layer | none | 20 KiB per theme item |

Rows live inside `theme/active` as `themes[activeId].config`; at most 12 named variants. `updatedAt` is display-only; the row revision is the write token.

### 8.2 State vocabulary

`idle | loading | empty | active | streaming | pending | paused | failed | stale | locked | saving | saved | dirty | conflict | offline | reconnecting | cancelled | queued | running | done`

- Every surface uses this vocabulary. Do not invent synonyms such as "busy", "waiting", "error" in the UI copy unless the state is user-facing prose.

### 8.3 Resize and viewport test matrix

Class names follow P2 7.3; a row fails if any rail default, collapse, or center guard differs.

| Viewport | Class | Rails | Center min | Composer | Expected |
|---|---|---|---|---|---|
| 1920 | `xl` | 300/340 | 560 | two rows | full labels, no overflow |
| 1440 | `xl` | 300/340 | 560 | two rows | full labels |
| 1280 | `wide` | 260/300 | 560 | two rows | no overflow |
| 1080 | `laptop` | 260/56 | 560 | labels hidden for secondary | right rail icon |
| 960 | `compact` | 56/56 | 560 | compact | both icon |
| 900 | `overlay` | drawers | full | compact | one drawer at a time |
| 820 | `overlay` | drawers | full | compact | overflow menus |
| 768 | `overlay` | drawers | full | two-row compact | no clipped controls |

### 8.4 Glossary

- **Boundary:** a user message that starts a turn. The "boundary card" is that user message's card.
- **Tail:** assistant-produced messages after a boundary.
- **Live tail:** the current transient tail overlay; never contains a user message.
- **Slot:** one generation unit inside the live tail (2a/2b/2c).
- **Variant/swipe:** an alternative for one slot/message.
- **Sealed:** persisted and no longer in the live swipe buffer.
- **Surface:** a page, floating window, dialog, drawer, or docked tab that hosts content.
- **Host transfer:** moving the same tab/content between page, window, and rail without duplicating state.
- **Job dock:** the persistent bottom-right job feed, independent of the right rail.
- **T0/T1/T2:** action frequency tiers.
- **UI folder / theme prefolder:** a self-contained static build served at `/<ui-id>/`; the server does not parse its internal routes.
- **UI state:** the per-profile, per-UI rows that store theme, layout, custom CSS, and window/tab state; the store plan owns the address and caps.

---

**Review gate:** LOCKED; no pre-blocking decision remains. Execution follows [ui-refactor-roadmap.md](ui-refactor-roadmap.md): Phase 1 verification per [ui-integration-lock.md](ui-integration-lock.md), then P1, P2, chat (P3A/P3B with D-169 server S1-S5), editors (P4A/P4B), P5, P6. Decisions in 7.2 are resolved by their owning plan, not here.
