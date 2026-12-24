# Pass 1 - Vendor-first UI software design

Status: target design; S1-S5 rendered-verified, S6 implementation pending manual rendered acceptance, S7-S8 pending. [Topic](ui-vendor-layout.md) | [Implementation roadmap](ui-vendor-layout-roadmap.md).

## 0. Design inputs and precedence

- Preserve [functional spec](../../ui/nuxtui/docs/functional-spec.md), [information architecture](../../ui/nuxtui/docs/information-architecture.md), [surface composition](../../ui/nuxtui/docs/surface-composition.md), [blueprint](../../ui/nuxtui/docs/blueprint.md) and the landed [shell UX decisions](ui-shell-ux.md). These own current behavior; this plan resolves their target layout vocabulary. Existing component names in those documents describe current implementation, not permanent abstractions.
- Evidence: project package.json pins @nuxt/ui 4.13.3, @vueuse/core 15.1.0, @tanstack/vue-virtual 3.14.4. Inspect ui/nuxtui/node_modules/@nuxt/ui/dist/runtime/components/<Name>.vue and .vue.d.ts; theme contracts in src/design/theme.ts and theme.css; installed vendor source is the version authority. Component index is discovery only (not a complete slot reference).
- Nuxt UI here is the Vite SPA plugin: explicit imports, no Nuxt runtime migration, no direct Reka imports, no AI SDK, no added UI library. A source-verified API is not a rendered proof.
- Design direction: compact desktop application, flexible full-width content, one persistent top bar, optional workspace rails only. Preserve 320px/narrow and 200% zoom, full-canvas light/dark, accessible focus/close, semantic tokens. No marketing-page spacing or decorative content.

## 1. Hierarchy and dependency graph

A node owns a capability, not a directory or a class. Dependencies point from foundations to consumers. Within each node, implement common primitives first and immediately exercise them on a real surface.

| ID | Design node | Depends on | Output / owner |
|---|---|---|---|
| D0 | Existing data, action and surface contracts | - | Unchanged server / sync / Pinia / registry boundaries |
| D1 | Theme, application frame and ordinary page composition | D0 | design/, App.vue, AppTopBar, page compositions |
| D1.1 | Page headers, tabs, scroll and list/detail headings | D1 | vendor slots; minimal route/tab adapter |
| D1.2 | Overlay and ordinary window hosts | D1.1 | overlay/session/registry controllers + vendor modal/page |
| D2 | In-page responsive layouts | D1.1, D1.2 | vendor splitter + local responsive/focus policy |
| D2.1 | Master-detail (2 and 3 panes) | D2 | list/detail and editor content |
| D2.2 | Symmetric chat workspace | D2 | chatWorkspace store + panel content + vendor split/drawer |
| D3 | Chat timeline and turn presentation | D2.2 | ChatTimeline / TurnCard / row components |
| D3.1 | Composer, command/search controls | D3 | ChatComposer and existing action/command controllers |
| D4 | Reusable field/forms and record surfaces | D1.1, D1.2, D2.1 | ConfigField, FormFooter, EntryEditor, draft controllers |
| D4.1 | Library, connection and settings editors | D4 | owning view/editor compositions |
| D5 | Secondary workflows and panels | D1.2, D4; D2.2/D3 for chat-bound surfaces | owning feature bodies |
| D6 | Removal and contract enforcement | all migrated consumers | design docs, check scripts, tests, no dead wrappers |

D2.1 and D2.2 share vendor split behavior, not panel state. D4 can proceed independently of chat work once master/detail and hosts settle. D5 reuses fields/hosts without creating a generic workflow engine.

### D0. State ownership and seams (unchanged)

| Concern | Owner | Presentation boundary |
|---|---|---|
| Narrative rows, turns, jobs, action queue, command execution | server; client projection in stores/chat.ts, jobs.ts, chat-core.ts | rows/turn VMs and semantic actions only; no vendor message/object becomes authoritative |
| SSE, outbox, temporary mirror and cross-window communication | sync/ and versioned SharedWorker, Dexie + liveQuery | views/components -> Pinia only; no transport or window peer protocol in a host |
| Surface ID, allowed hosts, context/key, lazy loader | surfaces/registry.ts, surface-loader.ts, SurfaceHost.vue and openers.ts | same body and key across hosts; host chooses shell |
| Open/dock/restore/close and draft guards | surfaces/windows.ts, PopoutView.vue, stores/drafts.ts, app/ and uiState | preserve tombstones, context pinning, popup blocked handling, focus/dock routing and account fences |
| Chat side tabs/widths and collapse | stores/chatWorkspace.ts | 224..640px, 320 default; existing per-chat scoped prefs, debounce/flush; splitter writes only user gestures |
| Master/detail route, selection, draft and local pane widths | LibraryView, ConnectionsTab, LorebookEditor and their existing controllers | splitter is ephemeral; no new persistence |
| Theme, visual tokens, icons | src/design/ and existing uiState prefs | vendor appConfig slots first; contextual overrides only for local composition |

A popout is an ordinary page in a real browser window with pinned context and Close/Dock. Never synchronize OS window geometry; do not add a z-order or floating-window manager. Window records are lifecycle data, not layout data.

## 2. D1 - Frame and vendor host grammar

### D1.0 App and visual system

| Surface | Select and configure | Displace / retain |
|---|---|---|
| App root | UApp (already in App.vue, toaster), UMain as main with id=app-main, compact height/flex/overflow via ui.base | native main layout; retain router view keys, boot guards, skip link and root overlay hosts |
| Top bar | UHeader #left/default/#right, toggle=false; UNavigationMenu horizontal items, active/variant/link slots; UDropdownMenu for single md-under hamburger | AppTopBar stays app navigation composition, not header primitive. Keep outline destination controls and distinct Chats-active-on-chat; use UButton links if NavigationMenu cannot provide required outline variant via slots/theme. Do not use the Header mobile sheet or duplicate menu registry |
| Boot/unsupported/auth/error | UMain, UPage/UPageBody or UContainer for genuinely bounded small forms, UCard/UAlert/UProgress/UError/UEmpty | raw viewport wrappers; retain retry, unsupported, passwordless step-up and route guard semantics |

UHeader has its own responsive menu; explicitly disable its toggle and do not bind its menu open model. Installed generated theme (node_modules/.nuxt-ui/ui/header.ts) hides center until lg and Header.vue wraps slots in UContainer. Override ui.container max-width/padding and ui.center visibility/flex at md; keep right controls visible even below md. UMain defaults to main and min-h-[calc(100vh-var(--ui-header-height))]; replace with min-h-0/flex-1 for the locked app viewport. Verify at md and 320px. Auth/capability/boot have no authenticated top bar. UAuthForm is not default: installed source constructs local state from fields, conflicting with mode-specific controlled AuthView fields and passwordless/step-up; use UForm with existing validation and UFormField inputs, no new schema/source of truth. UError only when its error/clear/redirect slots/props map to router behavior; UEmpty + button/link for contextual missing records.

### D1.1 Ordinary page and content regions

Composition: UMain -> UPage (root + center flex/min-h-0/min-w-0) -> UPageHeader -> optional route/tab strip -> UPageBody -> content; footer sibling outside scroll when required. UPageHeader source supports as={root,title}, #title, #description, #links, #default; title h1 on page, h2 nested, links slot owns contextual actions. UPageBody provides default slot and ui.base. Generated theme defaults: Page root becomes lg:grid with 10 columns/gap-10; PageHeader root py-8, wrapper gap-4, title text-3xl/sm:text-4xl; PageBody mt-8 pb-24 space-y-12. Override these intentionally via root/center and header/body slots for compact app panes (flex column, min-h-0, compact spacing, semantic heading tokens); not local arbitrary height/width fixes. Keep generated files untouched. UPage left/right slots and UPageAside are for fixed complementary columns, not resizable panels. Use UPageGrid/UPageColumns only for non-resizing content grids/columns. UPageSection for titled informational sections, UCard #header/#footer for dense settings/record sections; no page-wide UContainer width cap.

| Current seam | Target responsibility |
|---|---|
| AppContainer, ContainerHeader, ContainerBody | retire universal variant shell; migrate ordinary page users to UPage/UPageHeader/UPageBody and host-specific slots. Only keep a page-only helper if several real consumers share meaningful header/actions/scroll behavior; no pass-through wrappers |
| ContainerTabs | retain narrow route-to-UTabs adapter (content=false, model-value, update:model-value, horizontal overflow). Local content tabs use UTabs #content/item slots directly; unmountOnHide=false only where draft/focus must survive |
| ContainerFooter, FormFooter | native vendor footer slots or minimal flex action region; FormFooter owns shared Save/Cancel/Delete/conflict/dirtiness semantics, never duplicate footer |
| ListPane, DetailEmpty | ListPane may remain list toolbar + selection/filter/scroll composition, not generic flex layout; UEmpty without CTA if header owns creation |
| SettingsTabPanel/SettingsSectionCard, ConfigFormShell | retain current config composition where it owns pinned Save or consistent sections; collapse duplicated shells, use UCard/FormField and one scroll owner, not universal page chrome |
| WindowChromeFrame, EditorShell, EntityEditorShell | editor frame owns editor tabs/action state; remove universal variant forwarding; editor content exposes one title/actions/footer to actual page/window host (D1.2) |

One scroll owner per independent pane: page body for ordinary list, list/detail for split, dialog body for overlay, timeline for chat. No nested scroll wrappers. UScrollArea orientation=vertical, virtualize=false/default slot is suitable where a scroll region is needed; use it only if its viewport wrapper permits flex sizing, ref/keyboard access and pinned footer; UPageBody itself or vendor body slot can be the scroll owner without nesting UScrollArea. Horizontal tabs are the deliberate independent horizontal exception.

### D1.2 Overlays / real windows

| Host | Vendor composition | App-owned adapter |
|---|---|---|
| Ordinary modal | UModal v-model:open, title, dismissible, fullscreen, close; #title/#actions/#body/#footer | guarded close, footer target, per-open useOverlay destroyOnClose; vendor focus/Esc/portal/accessibility |
| Slideover | USlideover side, open, dismissible, content, unmountOnHide=false only for retained drawer state; same slots | Chat settings/rail context and existing focus restore |
| Draggable transient dialog | UModal + VueUse useDraggable handle/disabled/onStart/onMove, useElementSize or viewport clamp | existing DraggableDialog/dialog-drag local placement only; omit on coarse/narrow, interactive descendants not drag targets |
| Ordinary popout | UMain/UPage/UPageHeader/UPageBody with Close/Dock in #links | PopoutView owns context and guarded close/dock; same SurfaceHost body, no authenticated global nav |
| Self-dialog popout (media) | same page shell, feature viewer body; fullscreen UModal only in overlay route | media controllers retain selection/zoom/pan and instance key, not a simulated modal on an OS page |

DialogContainer already wraps vendor components, but currently replaces #content with DialogSurface and manual header/body. Default to vendor slots; #content is reserved for proven exceptions (draggable coordinate placement). Vendor Modal/Slideover source creates hidden DialogTitle for custom content and native title for normal header; never render a second heading or drop the label when customizing slots. Preserve provideOverlayDialogFooter from composables/overlay-dialog-footer.ts until one equivalent vendor-footer target exists; no copied save controls. Do not adopt UDrawer merely for mobile: USlideover already owns narrow behavior. Test close/draft refusal, topmost Esc, focus return, query-only navigation dismissal, pinned footer, one header, kept-mounted drawers. Auth step-up stays session-owned, never generic SurfaceHost.

## 3. D2 - In-page sizing and responsive policy

### D2.0 Vendor choice (source-resolved, runtime gate)

USplitter is primary for both layouts: items support id, slot, defaultSize, minSize, maxSize, collapsedSize, collapsible, sizeUnit and order; exposes panelsRef and scoped collapse/expand/resize functions; emits layout/resize/collapse/expand/dragging; keyboardResizeBy/hitAreaMargins, #resize-handle, ui.root/panel/handle. Vendor forwards these to its Reka implementation. Installed Reka SplitterPanel.js defaults to %, supports px; SplitterGroup.js internally uses % and converts layout to native per-panel units. Do not treat mixed-unit layout[] as all pixels/percent or use defaultSize as controlled size; use exposed resize and events. Verify actual event units and constraints under parent resize, collapse and rehydrate.

Rejected as default resize owner: UDashboardGroup/Panel/Sidebar (unit px/rem/%, persistent, storageKey, default/min/maxSize, resizable/collapsible). Installed DashboardPanel.vue delegates to useResizable, which owns size internally with cookie/local persistence or local ref; no controlled size/update event. DashboardResizeHandle is only role=separator plus mouse/touch bindings in panel source; controlled width, keyboard and symmetric rails would require extra plumbing. DashboardNavbar/Toolbar may suit unrelated dashboards but do not add a second app bar here. USplitter has the better public adapters. UPageColumns/Aside are layout, not resize primitives.

Retain one thin splitter composition only if shared by both consumers: accepts stable pane descriptors, local initial sizes, collapse intent and size events; exposes no pointer handlers. No autosaveId (vendor storage must not create competing persisted layout). Let vendor handle adjacency, pointer, touch and keyboard; only app policy for minimum usable center, responsive mode and intent classification. Convert units at boundary; distinguish initial/layout/reflow/programmatic callbacks from user changes (drag end/keyboard/explicit collapse). Never write narrowed viewport's computed width back as desired desktop width. Reconcile external desired state through exposed resize/collapse/expand with origin/equality guards; avoid event echo. If vendor cannot satisfy an invariant via public API, record exact failing test; retain only the specific existing behavior rather than new generic resizer.

### D2.1 Master/detail

- LibraryView and ConnectionsTab: USplitter list left (px desired 320 or current defaults, existing limits), detail flex remainder (% or appropriate vendor constraint); LorebookEditor nested list/entries/detail uses same vendor primitives and stable ids. Preserve current local widths (not store prefs). Source: SplitPaneLayout.vue, use-container-width.ts, use-narrow-detail-focus.ts.
- Narrow based on measured available container, not global viewport; before minima exceed width, display one active pane in flow (list -> detail -> nested entry), Back closes current level; list kept inert/hidden with filter/selection/scroll retained. USlideover only for intentionally separate overlay detail; do not turn ordinary CRUD navigation into full modal stack.
- Splitter must preserve logical keyboard separator, value range, unique controls, pointer hit area (24px/44px) and focus; verify existing ARIA contract via rendered roles; do not duplicate handles. If vendor can't express px aria exactly, document semantically equivalent value/range or preserve a narrowly scoped affordance.
- ListPane owns data-aware toolbar/selection, not resizing. Chat list already UTable. Use UTable for multi-column/bulk management (data/columns/selection, named cell slots, existing paging), UListbox items/modelValue/item slots for simple single selection only (no nested interactive buttons inside options); action-rich records use UPageList/UCard or table rows with external actions. No client filter/sort that changes server paging semantics. UInput/SelectMenu and UPagination only where contract has paging.

### D2.2 Chat workspace

ChatWorkspace: desktop splitter left/center/right with stable pane ids, symmetric optional side panels; center min-width derived from existing composer/timeline requirements. PanelRegion becomes content/header/tabs/overflow/popped placeholder/footer, not width engine. Set px min/max/default from chatWorkspace store; center fills; collapse/expand through existing store actions, preserve preferred expanded width. Use USlideover for existing narrow one-side-at-a-time drawers, no resize component there. Keep visited active bodies mounted where needed (tab switch/collapse/popout), lazy registry loads, inactive/popped hidden and inert; no duplicate active surface across left/right/drawer/window. Restore trigger on drawer close, not side/chat switch; preserve main composer/timeline during resize and mode switch.

UTabs can own selection via modelValue, content=false and per-item trigger slots; evaluate overflow/move/add/popped menus against PanelRegion + panel-tabs.ts measurement. Keep only app-specific tab assignment, overflow and context actions if UTabs cannot express them without nested buttons/tab roles; vendor dropdowns/buttons/tooltips still own interaction. Retire PaneResizeHandle/resize.ts and pointer handlers only after both split users migrate; no global geometry or panel-local free arrangement work.

## 4. D3 - Chat is a domain presentation, not vendor chat state

### D3.0 Timeline

Keep ChatTimeline.vue as application-specific owner of both scroll policy and TanStack virtualization. Source: useVirtualizer options include dynamic rangeExtractor (focused/edited/pending rows pinned), onChange measured prepend anchor, optional virtualization threshold, stable turn keys, live tail, jump/search target, focus restoration and one live announcer. UChatMessages source discovers scroll parent on mount, watches status/messages, scrolls to last user message on submitted, has MutationObserver auto-scroll and role=log/aria-busy, no virtualize property. Default UChatMessage loop skips empty parts. Replacing it with default slots and disabling all those behaviors would merely add a redundant log and watchers; do not adopt UChatMessages as timeline owner. Keep its useful presentation components below.

UScrollArea source uses TanStack internally and exposes $el/virtualizer, virtualize options include getScrollElement/rangeExtractor/onChange, but spreads most options initially and initializes virtualization once in setup; dynamic pinned range and threshold changes are not a proven fit. Use non-virtual UScrollArea only after proving its viewport/ref/measurement/anchor behavior with the existing single virtualizer, or keep native minimal scroll root. Never nest two virtualizers or use vendor auto-scroll in parallel. Scroll follows only pinned bottom, upward intent releases, send re-pins, concurrent prepends preserve visual anchor, image/stage growth and retractions preserve anchor, explicit jump works, no page/document scroll.

### D3.1 Turn and composer

| Region | Vendor/API decision | App-only ownership |
|---|---|---|
| TurnCard / TurnMessage / LiveStageRow | retain UChatMessage side=left, variant=naked, #header/#body/#content/#actions (already used), UAvatar/UBadge/UDropdownMenu; UChatReasoning autoOpen=false/defaultOpen=false, no internal scroll via present theme override, UAlert, optionally UChatShimmer only for genuine pending text | grouped derived turns, real row/stage ids, roles and speaker, nonempty/empty variants, actions by current capabilities, media anchors, markdown @comark owner; no vendor ids for domain identity |
| ChatComposer | retain UChatPrompt body/footer slots (already exists); UTextarea rows=1/autoresize plus existing key/composition listeners; explicitly disable vendor submitOnEnter when applicable. UChatPromptSubmit exposes status -> submit, stop, reload; reject as combined owner because Stop & Send and separate reserved Stop slot are distinct server actions | draft, IME, slash/caret, server outbox, stop/cancel semantics, quick actions, connection choice, stable longest-label action cluster; no queue prop/vendor send/status choreography. Keep UButton for app actions |
| ChatHistoryHeader / ContextBar / MainBar | UButton/UBadge/UDropdownMenu/UTooltip, UFieldGroup where controls align | current context totals, search/selection replacement, chat menu and unique action owners |
| Global command palette / chat search / slash & quick replies | UCommandPalette groups/modelValue, search term, ignoreFilter per server results, item slots; UKbd and UPopover for scoped caret/shortcut surfaces; UChatPalette only layout #prompt for a true chat-palette composition, not a second search owner | existing menus.ts/action registry, debounce/server FTS, command substitution, selection/keyboard priorities and guards; keep SearchStrip inline, no global palette rewrite |

Do not redo landed UChatPrompt/UChatMessage components merely to increase vendor usage. Inspect active states and remove only redundant shell styles/custom controls. Preserve all roleplay actions and grouped party stages, live/provisional vs committed separation, variants/branch/edit/delete/stop, one focus/confirm host, one connection picker; skeleton mirrors real composer geometry.

## 5. D4 - Form, record and settings composition

D4.0 shared form system: ConfigField and ConfigFieldControl already use UFormField orientation=horizontal for compact options, #description/#help/#error etc. Preserve stored/inherited/seed/effective/reset semantics and dirty-only Save, CAS conflict Reload/Overwrite, write-only credentials, ordered insertion spec. UForm(state, validate, schema where already appropriate) for form labeling/submission if it can delegate to the current draft/validation controller; no new parallel validation schema/state, no re-edit of server defaults. UFieldGroup for adjoining controls; UCard header/footer or UPageSection for visual grouping, UAccordion/UCollapsible for advanced (errors reveal with manual close respected), USelectMenu/USwitch/UInputNumber/UInputTags/UTextarea as typed controls. Width policy via shared semantic sizes/flex, not arbitrary per-row width; ConfigField horizontal vendor slots flex-wrap by actual available width and retain a capped control; complex fields stack. UCard body slots own section gaps; ConfigFormShell #footer is a sibling of SettingsTabPanel scroll. Pass controller errors into vendor field error props and slots without changing validation; footer messages wrap without truncating request IDs. Stick to existing form footer/draft abstractions where meaningful.

| Surface | Composition and specifics |
|---|---|
| SettingsView and tabs | retain route-driven UTabs + SettingsTabPanel/SettingsSectionCard pattern; one scroll body, pinned action region; admin nested UTabs content, audit/users/backup use UTable where tabular, else UCard/UAlert; account/auth gating unchanged; compression settings preserve existing browser/companion health/action wiring |
| ConnectionsView | UTabs route nav; ConnectionsTab list stack Secrets/APIs/Connections in one split, preserve list filters/cache grouping; ApiEditor/ConnectionEditor/SecretEditor use common fields/footer, UCollapsible Advanced max_concurrency default 4 and effective display; no duplicate public provider data or secret values |
| Connections Defaults/Images/Queue | ConfigFormShell + same settings field/section vocabulary; preserve role defaults vs image prompt keys and inherited reset path; no separate queues or adaptive controls beyond existing contract |
| LibraryView | UTabs kind nav, one import/export menu; LibraryCollectionList + split; UniverseEditor, CharacterEditor, PromptbookEditor, QuickRepliesEditor and LorebookEditor all reuse EntityEditorShell/EntryEditor, not separate generic forms per card type. UFormField/UTabs/UCollapsible for General/JSON/advanced and shared insertion fields; UTree only for actual hierarchical navigator if needed (not ordered lore rows); UInputTags for simple tags; preserve card fields, scope, ignore_budget, recursive/transient configuration and reorder semantics |
| Record editor popouts | LibraryEditorHost/ConnectionEditorHost use same editor body and save state; host title/Dock/Close once, no nested page headers or modal editor. Preserve conflicts and draft guard for all hosts |

## 6. D5 - Secondary surface bodies (feature-level composition)

| Surface / source | Vendor candidates selected or scoped | Preserve / exception |
|---|---|---|
| PartyPanel, LorePanel, StarredSection, ChatLorebooksSection, EntryEditor | UCard/UPageList, UFormField, USelectMenu, UCollapsible, UButton + menus; shared FormFooter via host footer slot | roster and member settings, starred-only owner, insertion form reused with Library; pinned Save, dangling targets and reorder |
| ActivityPanel, StatusPopover, TerminalToasts | UBadge/UChip/UProgress/UAlert/UPopover; UCard job rows for active and completed filter/action layout; UTimeline only if a chronological event history fits; no invented percent | active/queued vs completed filters, cancellation ownership, terminal-only toast, one Activity surface and shortcut |
| ContextPanel, TurnInfoPanel, BlocksList, BudgetReport, ExtensionViewer | UCard, UCollapsible for optional text, UTable for shared metadata/extension rows, UProgress for positive lore budget; UAlert; UEmpty | server context/payload/extension semantics; debug gated, no edit or duplicate lore controls, trusted renderer opt-in only |
| GuidedDialog/GuidedRequestCard, NewChatDialog | UStepper items/valueKey/non-linear/modelValue controlled by active stage, UFormField/UCard/UProgress/UModal; preserve existing workflow actions | stepper is visual navigation, existing guided store owns validation/merge/accept/errors; New chat remains one form/dialog (no stepper unless existing steps) |
| LibraryImportDialog and import/* | UFileUpload accept/modelValue/multiple as appropriate, UProgress/UAlert/UTable, UStepper if actual existing stages warrant, UModal | import parse/validation, review/accept, partial outcomes and route gates; no new file uploader state or workflow engine |
| EntityGallery, MediaPanel, ImageTile, MediaLightbox/Inspector, TurnImages | UPageGrid/UPageCard for tiles, retain feature-owned variant arrows; UCarousel slide/track selection does not replace per-image key/anchor/zoom lifecycle without another selection mapping, UModal overlay vs ordinary page viewer, USkeleton/UAlert | aspect/anchors, missing bytes, image id scoped popout, zoom/pan/reorder and actual media actions remain feature-owned; never edit image prompt outside inspector |
| ChatSettingsDialog, turn info/confirm/help/restore/step-up | standard UModal/USlideover slots, UTabs retained content panels for Chat Settings, UFormField, UKbd, UAlert; help/restore single host header Close | route/capability/step-up/guard/focus lifecycle, one dismiss action; no duplicate account/session controls |

## 7. D6 - Contract closure

- Update owning design-system.md mapping, information-architecture.md host/sizing rules, surface-composition.md skeletons and blueprint.md boundaries in slice order; existing behavioral contracts stay linked. Remove obsolete component-name requirements as each consumer migrates. Do not maintain a second permanent architecture spec in plans.
- Keep vendor/allowlist/boundary/deps/design checks. Extend check-vendor/check-design only for demonstrated repeatable violations (direct custom resizer/duplicate layout primitive, forbidden vendor storage/AI SDK); check-selftests negative proof. Do not enforce component counts or indiscriminately ban layout div/flex/grid.
- Remove unused wrappers/helpers/imports, allowlist exceptions, dead fixtures and tests of removed behavior at last consumer. Retain high-signal behavior tests and manual visual review per verification policy. No compatibility aliases or shim hosts.
- Future hooks: surface registry remains extensible; shared insertion forms accommodate new author/note/card features; future panel-local free arrangement is an isolated in-page capability, not a present host dependency; future provider/tool or extension renderers do not affect the layout substrate.
