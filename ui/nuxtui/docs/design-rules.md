# Nuxt UI design rules

**Purpose.** General UI practice rules for `ui/nuxtui`: fluid layout, information hierarchy, state persistence, and low-latency interaction. General principles apply by context and blast radius; when a rule conflicts with an owning contract or standard platform practice, the owning contract wins and this page is reconciled. Visual tokens/components in [design-system.md](design-system.md); IA/skeletons in [information-architecture.md](information-architecture.md) and [surface-composition.md](surface-composition.md); behavior in [functional-spec.md](functional-spec.md); architecture in [blueprint.md](blueprint.md).

## Layout and fluid scaling

- **No fixed widths on structural shells/panels:** use flex/grid tracks (`minmax()`, `1fr`), collapsible sections, or internal horizontal overflow; panel/pane size is user-resizable and persisted, never a hardcoded pixel width.
- **Use width with compact groups:** panels, editor bodies, and dialogs lay short fields, stats, and cards side by side in auto-fill tracks that wrap as width allows, with label and control together; short content is never stretched edge to edge. Story text is the exception: timeline, toolbar, search strip, and composer share one `max-w-3xl` reading column. Cap width only for controls, menus, dialogs, and forms that do not scale horizontally (prefer percentage caps; a long text field is never capped, alone in its row or not); details in [design-system.md](design-system.md).
- **Fluid reflow:** toolbars/headers use wrapping (`flex-wrap`) and clamped gaps so controls wrap or move into the overflow menu instead of truncating; tables drop or stack at breakpoints.
- **Vendor layout first:** compose Nuxt UI/Tailwind primitives and existing in-page layout/form components before any custom wrapper; never hand-roll generic layout mechanics.
- **Single scroll owners:** locked `100dvh` shell; only internal panes/lists/editors scroll; never scroll inside turns, media, or reasoning cards ([design-system.md](design-system.md)).

## Information hierarchy and grouping

- **Top-to-bottom priority:** session context (chat name/universe/connection/panel state) at top, conversation stream in the center, primary input at the bottom; persistent chrome stays slim.
- **Group by scope:** app-wide settings (connections, profile defaults, admin) belong in their destination pages; chat/session controls (party, lore, media, context, chat settings) stay in workspace panels or dialogs.
- **Front-load core actions:** high-frequency actions (send, stop, edit, branch, search, new chat) stay visible; minor tweaks sit behind menu/overflow/advanced disclosure.
- **Horizontal split for equal-weight sections:** prefer side-by-side panes/columns/tabs for large comparable sections over vertical accordion stacks; accordions/collapse stay for advanced or secondary blocks.
- **Standard practice first:** use the platform/browser/vendor affordance (menu, dialog, tabs, disclosure, tooltip, keyboard/focus behavior, form validation) rather than a bespoke widget or arbitrary constraint; any deviation is a documented design decision in the owning design page, never an improvised one-off.

## Containers and state persistence

- **Locked viewport shell:** root shell is `100dvh` with overflow hidden; only internal regions (stream, panels, lists, editors) scroll; dialogs/overlays own their internal scroll ([design-system.md](design-system.md)).
- **Shared action region:** one sticky footer per editor/settings surface with dirty indicator, Save, Cancel only when dirty, secondary commands, separated destructive delete, inline error + Retry, conflict Reload/Overwrite only on 409. On a phone on its side or a small one upright the bars above the fields move into the element that scrolls them and this footer stays; that element is the same in both layouts, so turning the phone keeps the place (`components/container/short-form.ts`) ([surface-composition.md](surface-composition.md)).
- **Preserve tab/editor state:** switching tabs, collapsing/resizing panels, switching chats, or opening/closing popouts never unmounts inputs, resets unsaved drafts, or loses scroll position/filters/selection; panel/tab/width/collapsed state persists per chat/window (`ui.layout`, `ui.surfaces`, `ui.windows`; drafts local in Dexie; [blueprint.md](blueprint.md)). A breakpoint restyles one mounted tree; never branch wide/narrow with `v-if` around surface content (`SplitPaneLayout` `stacked` is the shared narrow layout).
- **Persistent chrome:** top bar and container headers never reflow or jump when panels, tabs, or loading states change; skeletons mirror final component geometry ([design-system.md](design-system.md)).

## Low-latency interaction

- **Non-blocking UI:** never lock the prompt input or show full-screen spinners during generation; swap Send/Stop/Stop & Send inline in one button; Enter never stops; drafting stays usable offline ([functional-spec.md](functional-spec.md)).
- **Zero layout shift:** container geometry stays stable during streaming and phase/label changes so adjacent actions never move under the cursor; busy buttons keep width ([design-system.md](design-system.md)).
- **Act by blast radius, not blanket optimism:** apply UI-local and low-risk reversible changes (selection, copy feedback, tabs/panels/prefs/drafts, disclosure/open-close) immediately without a blocking spinner or confirmation; destructive, irreversible, or work-interrupting actions (chat/row/turn delete, live-generation stop, profile reset, admin/security changes) confirm with concrete blast radius (ids/names/counts) and stay busy-guarded and recoverable; network mutations show inline pending/error and never fake success. Chat rows stay server-canonical: streaming is provisional, never an optimistic canonical row, and commits adopt the server echo ([functional-spec.md](functional-spec.md), [blueprint.md](blueprint.md)).
- **Stale-while-revalidate:** render cached/local state immediately and refresh in the background, surfacing inline errors/Retry where the failure occurred; keep usable content visible during refreshes (initial loads use geometry-matching skeletons, explicit user-triggered work may show inline busy state) ([functional-spec.md](functional-spec.md)).
- **A click always answers:** the clicked tab, card or destination is marked at once, before its content is there (`app/pending-route.ts` for pages whose code still loads). One thin bar at the top, `components/shell/LoadingBar.vue`, covers every other wait: a page that loads, or a read that a click or key press started (`sync/reading.ts`). It shows after 250 ms, because pages and cards of a local server show in under 200 ms and a bar would only flicker there, and then stays at least 300 ms, so it is not a flash. What the app refreshes by itself never shows it, saves show progress on their button, and without a connection the connection bar speaks instead. No loader per page.
- **Build what is seen first:** a card editor builds a tab when it is first opened and keeps it; a card with typed text that is not saved builds all tabs. Validation reads the draft, not the form, so closed tabs still block Save. Nested lists and galleries fill in through `components/container/InTurn.vue`, a few entries at a time, so the window keeps reacting: the first rows at once, then the other rows, then the fields of closed rows. Only the tab on show fills in; a hidden one waits until it is opened again (`editors/EditorTab.vue`). All rows are built in the end, not only those in view: Nuxt UI's virtual list scrolls in its own box and leaves out the rest, which the browser's page search, dragging and opening a row with an error need.

## Forms, dialogs, and settings

- **Working dialogs close only through their own buttons or Escape:** a click beside one does nothing, and closing with unsaved input asks first (`DialogContainer` `unsaved`). Only a dialog that merely shows something (`informational`) also closes on a click beside it.
- **Nothing is cut off and unreachable:** long names widen their menu or wrap; a region that can overflow scrolls.
- **Plain-words help:** every setting and icon button has a tooltip that says what it does.
- **Settings read as an overview first:** collapsible sections in titled groups, real default values shown in number fields, quick picks instead of sliders.
- **A chat is self-contained:** its own top bar, editors and settings in panels beside or over it, one clear exit ([surface-composition.md](surface-composition.md)).
