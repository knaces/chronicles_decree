# UI component library

**Read this before adding UI.** The default is reuse. A new component is
justified only by two real consumers or a distinct behavior that cannot be
expressed by an existing control. No screen should hand-roll a modal, listbox,
theme token, or panel chrome.

**See also:** `docs/archive/legacy-2026-11/narratives/theming.md` for tokens and the style layers,
`docs/archive/plans/ui-system.md` for the component-library roadmap.
Open `?window=ui-kit` for the living reference.

## Layers

1. **Tokens and base controls** — `components/ui/styles.ts` `sharedStyles`
   (document-level `--ui-*` overrides, colors, spacing, radii, type, focus
   rings, native control skin). It also owns the only utility trio: `.muted`,
   `.error`, `.spacer`; screens add size/padding variants but never copy the
   muted/danger colors or the flex spacer rule.
2. **Layout and field primitives** — `uiStyles` (`.stack`, `.grid`, `.field`,
   `.check-row`, `.section`, `.badge`, `.actions`, `.hint`), `libraryStyles`
   (master-detail), `formStyles` (label stack, fieldset/legend, and two-column
   grid for components that already wrap their control in `<label>`; screens
   use `.field` instead).
3. **Shared components** — `components/ui/`.
4. **Specialized shells/screens** — `components/library/library-shell.ts`,
   `components/settings/override-views.ts`, the settings screens, the chat
   rails.

A screen may own layout and state, but not a new control vocabulary.

## Component catalog

| Component | Path | Use | Key API / events | Consumers |
|---|---|---|---|---|
| `ui-tabs` | `ui/ui-tabs.ts` | Tabbed panels (settings, chat settings) | `tabs`, `active`, `panel-prefix`, `scrollable`; emits `tab-change`; ARIA `tablist`/`tab`, roving tabindex | Settings header/workspace, Chat Settings, payload viewer, UI kit |
| `ui-stepper` | `ui/ui-stepper.ts` | Multi-page creation with next/back and completion | `steps`, `active`, `orientation`, `label`; emits `step-select`; `aria-current="step"` | Guided wizard, G.Add two-step flow |
| `ui-dialog` | `ui/ui-dialog.ts` | Generic modal shell | `open`, `heading`, `label`, `width`, `busy`, `close-on-backdrop`; slots `default`/`footer`; emits `dialog-close`; focus trap/restore | Guided forms, defaults picker, image inspector, party triggers, command help, payload preview, connection guide, UI kit |
| `prompt-dialog` | `overlays/prompt-dialog.ts` | Confirm / text / secret / info singleton | `confirmAction`, `promptText`, `promptSecret`, `infoDialog` | Everywhere |
| `ui-popover` | `ui/ui-popover.ts` | Anchored dismissible panel (non-modal) | `open`, `anchor`, `placement`, `panelRole`; emits `popover-close` | Party committed-turn reader, UI kit |
| `ui-help` | `ui/ui-help.ts` | The one label/heading tooltip | `label`, `text`; `role="tooltip"` | Editors and settings |
| `ui-picker` | `ui/ui-picker.ts` | One picker with four modes: single, editable single, multi, tags | `items`, `value`, `values`, `multiple`, `create`, `name`, `searchable`, `virtual`; emits `change`/`select-action`/`option-action`; rows via `ui-picker-option`; multi `values` is a seed, live chips via `currentValues` | Connections, models, scenarios, personas, guided/party/trigger pickers, tags, keywords, filter multiselects, connection editor, history/terminal filters |
| `pick-panel` | `ui/pick-panel.ts` | Large searchable selection list/dataview | `items`, `selectedKey`, `sorts`, `filters`, `rowActions`, `activate`; emits `select`/`toggle`/`visible-change` | Libraries, chat list, universe picker, party picker |
| `virtual-list` | `ui/virtual-list.ts` | Fixed-row virtual list | `items`, `rowHeight`, `renderItem`, `selectedKey` | `pick-panel`, lorebook lists |
| `virtual-scroller` | `ui/virtual-scroller.ts` | Variable-height virtual scroller | measured rows | Chat history |
| `library-shell` | `library/library-shell.ts` | Master-detail shell for libraries | `heading`, `listTitle`, `count`, `total`, `unit`, `ownSearch`; slots `filters`/`list`/`detail-actions`/`detail`; emits `library-search`/`library-create` | Promptbook, characters, universes |
| `override-views` | `settings/override-views.ts` | Sparse settings field/panel shell | `renderOverrideField`, `renderOverrideGroups`, `renderOverridePanel` | History, images, compression, context |
| `ui-splitter` | `ui/ui-splitter.ts` | Resizable divider | `axis`, `value`, `min`, `max`, `storage-key`; emits `resize` | Libraries, lorebook panes, chat workspace rails/prompt, UI kit |
| `ui-toggle` | `ui/ui-toggle.ts` | Accessible on/off switch | `checked`, `label`, `disabled`; emits `change`; `role="switch"` | Party settings, debug |
| `ui-toggle-button` | `ui/ui-toggle-button.ts` | Pressed-button toggle | `checked`, `on-label`, `off-label`, `label`; emits `change`; `aria-pressed` | Chat Settings instruction/promptbook toggles, UI kit |
| `ui-field` | `ui/ui-field.ts` | Label/help/hint/error wrapper | `label`, `help`, `hint`, `error`, `required`, `variant="boxed"` (IftaLabel) | Login, model field, UI kit |
| `ui-icon` | `ui/ui-icon.ts` | Inline SVG icon primitive | `name`, `size`, `label`, `spin` | Select chevron/actions, UI kit |
| `ui-slider` | `ui/ui-slider.ts` | Range control | `value`, `min`, `max`, `step`, `label`, `show-value`, `value-text`, `aria-label`, `disabled`; emits `input`/`change` with the numeric value | Chat options, Appearance ranges, menu `compress-control`, UI kit |
| `token-count` | `ui/token-count.ts` | Debounced server-backed token count | `text`/`texts`, `connection`, `label` | Lorebook/character/favorites editors |
| `image-gallery` | `ui/image-gallery.ts` | Tagged entity gallery | `images`, `editable`; emits `images-change` | Character/universe editors |
| `entity-avatar` | `ui/entity-avatar.ts` | Default gallery image with initials fallback | `name`, `image` | Library rows, pickers, party |
| `draft-carousel` | `chat/draft-carousel.ts` | Draft variant carousel | variants, selected; emits select/regenerate | Last reply, party panel |
| `inline-edit` | `chat/inline-edit.ts` | Inline text editor | `value`, `busy`; emits save/cancel | History/tail |
| `rich-text` | `ui/rich-text.ts` | Safe streaming markdown renderer | `text`, `streaming` | History/tail/browser |
| `app-menu` | `menu/app-menu.ts` | Accessible menubar/dropdown | typed `MenuCommand`, top-layer panels | Landing/chat menus |
| `compress-control` | `menu/compress-control.ts` | Compressor toggle + rate row | reads `store.compressorConfig`; `stack` layout; emits `toggle-compressor`/`compressor-rate` | Landing/chat menu headers |
| `toast-host` | `overlays/toast-host.ts` | Bottom-right notification stack | `toast(message, kind)` | Actions everywhere |
| `connection-guide` | `overlays/connection-guide.ts` | Missing/unselected connection handoff | `need`, `reason` | Send/new-chat/selector |

## Base component map (target catalog)

This is the **discovery index**. Read it before any UI work. `exists` means the
component is available today; `planned` means the shape is agreed but not built;
`internal` means it is owned by another component and not a screen-level API.
Adding a base component means adding it here first (name, status, purpose,
consumers, API), then to the UI kit.

| Status | Component | Purpose / use | Key notes |
|---|---|---|---|
| exists | `ui-field` | Label wrapper + help/hint/error around one control | **IftaLabel** is the boxed/label-wrapper variant; implemented and used by login/model field |
| exists | `ui-icon` | Shared icon/name/size/aria/tooltip | Inline SVG; select chevron/row actions |
| exists | `ui-picker` | Searchable single/multi/editable/tag picker | Four modes from `multiple` + `create`; rows via `ui-picker-option`; search/virtual/icons/actions/tooltips |
| exists | `pick-panel` | Large searchable/sortable dataview | Filters/sorts/row actions/`visible-change` |
| exists | `virtual-list` / `virtual-scroller` | Fixed-row and variable-height virtualization | Used by `pick-panel` and history |
| exists | `library-shell` | Master-detail library shell | Promptbook/characters/universes |
| exists | `override-views` | Sparse settings field/panel shell | History/images/compression/context |
| exists | `ui-tabs` | Accessible tab strip | Roving tabindex; `scrollable` narrow headers; Settings/payload/chat settings |
| planned | `ui-panel` | Collapsible panel/accordion | Only if two screens need the same header/actions shell |
| exists | `ui-stepper` | Ordered multi-page progress | Optionally extend validation/skip states |
| exists | `ui-dialog` | One modal shell | Variants/focus trap/restore; all hand-rolled modals migrated |
| exists | `prompt-dialog` | Confirm/text/secret singleton | No second modal |
| exists | `ui-popover` | Anchored non-modal panel | Shared positioning/focus with menus/selects |
| exists | `ui-help` | Label/heading tooltip | The one tooltip |
| exists | `ui-toggle` | Accessible switch (slide) | Optional label |
| exists | `ui-toggle-button` | Pressed button toggle | `aria-pressed`; Chat Settings instruction/promptbook toggles |
| planned | `ui-segmented` | Single/multi segmented choice | Only with two real consumers |
| planned | `reorderable` | Drag reorder controller | Not built and not justified: both reorder screens (`chat-starred-panel`, `settings-quick-replies`) use move up/down buttons with edge disabling; extract only a `moveItem` helper (U9) |
| planned | `ui-list` / display list | Small semantic label/value/actions rows | Distinct from `pick-panel`/`virtual-list` |
| exists | `ui-slider` | Range/slider with label/value/reset | Implemented; chat options, Appearance ranges, the shared menu `compress-control`, and UI kit |
| exists | `toast-host` | Notification stack | Extend actions/queue rather than a second toast |
| exists | `token-count` | Debounced server token count | One text or `texts` sum |
| exists | `image-gallery` | Tagged entity gallery | Upload/tags/note/default/Imagine (async job + poll) |
| exists | `entity-avatar` | Default entity image with initials | Library/picker/party rows |
| exists | `draft-carousel` | Draft variant carousel | Tail/party |
| exists | `inline-edit` | Inline text editor | History/tail |
| exists | `rich-text` | Safe markdown renderer | History/tail/browser |
| exists | `app-menu` | Accessible menubar/dropdown | Typed `MenuCommand` |
| internal | `ui-picker-option` | `ui/ui-picker-option.ts` option row inside `ui-picker` | Own shadow styles for virtualization |
| internal | `combobox` | `ui/combobox.ts` shared filtering/active-index/menu geometry | Base for picker modes |

**Rules:** a screen may own layout/state but not a new control; `planned` does
not mean “available”; native `<select>` is a rare catalogued exception for small
immutable enums, not the default; no component without a catalog row and a UI-kit
example. The catalog is enforced: `scripts/docs.ps1 -Check` fails when a
`components/ui/*.ts` file (except `styles.ts`, `ui-kit.ts`, and tests) has no row
here.

## Decision table

| Need | Use | Do not |
|---|---|---|
| Modal with arbitrary content | `ui-dialog` | Hand-rolled `position: fixed` overlay |
| Confirm/text/secret | `prompt-dialog` | A second modal implementation |
| Anchored non-modal panel | `ui-popover` | `position: absolute` inside scrollers |
| Label tooltip | `ui-help` | Native `title` for explainer copy |
| Single-choice list | `ui-picker` | A new listbox |
| Multi-choice list | `ui-picker multiple` (`create` for free values) | Checkboxes in a scroll box when the list is large |
| Large searchable/sortable list | `pick-panel` + `virtual-list` | Manually writing rows per screen |
| Variable-height virtual list | `virtual-scroller` | Reimplementing measurement |
| Multi-page creation | `ui-stepper` + a step body | `ui-tabs` (tabs are not steps) |
| Settings sections/panels | Native `<fieldset>` + `uiStyles`, or `override-views` for sparse fields | A new panel component per screen |
| Master-detail library | `library-shell` | Rebuilding a sidebar/detail layout |
| On/off | `ui-toggle` | A styled checkbox for a switch |
| Resizable split | `ui-splitter` | A pointer handler with local CSS |
| Drawer | Not built yet; mobile rails use an overlay pattern | A new drawer per screen |
| Dataview | `pick-panel` (filters/sorts/row actions) | A generic table for one screen |
| Fieldset | Native `<fieldset>`/`<legend>` + shared styles | A wrapper that only changes markup |

## Standardization rules

- **Overlays:** one top-layer dialog implementation (`ui-dialog`), one popover
  (`ui-popover`), one menu (`app-menu`), one toast (`toast-host`), one
  confirm/prompt (`prompt-dialog`). A new overlay needs an explicit question.
- **Lists:** `ui-picker` owns combobox/listbox semantics for single and multi modes. If
  `pick-panel` needs listbox ARIA/keyboard, extend `pick-panel` itself; do not
  add a parallel list component.
- **Panels:** `library-shell` is the master-detail shell; `override-views` is
  the sparse settings shell; native fieldsets + `uiStyles` are the section
  shell. A generic `ui-panel` is deferred until two screens need the identical
  header/body/footer shell.
- **Fields:** native controls + `.field`; no wrapper element unless it owns
  behavior. A screen that currently writes its own label rule maps it to a
  primitive instead: bare `label { display: grid; gap: … }` → `.field`,
  `label.wide`/`.full` → `.field full`, `label.row`/`label.check` around a
  checkbox → `.check-row`, search `label.q` → `.field`, and a range readout →
  `ui-slider` `show-value`. `formStyles` keeps the `<label>`-wrapped stack for
  components that already compose it; screens never add it.
- **Tabs vs stepper:** tabs switch views; a stepper represents ordered progress
  with completion/disabled/validation. Do not use one for the other.
- **Guided flows:** `ui-stepper` is the progress control and `ui-dialog` (or
  the full-screen `guided-wizard`) is the shell. The step bodies
  (`guided-universe-step`, `guided-scenario-step`, `guided-greeting-step`) are
  feature components under `components/library/`, not a second UI layer: the
  wizard and the dialogs host the same bodies so a step cannot drift between
  surfaces. The scenario body is greeting-free; the greeting body is the only
  producer of `first_messages`; both are optional and can accept an empty
  batch.
- **Tokens:** use `--space-*`, `--radius*`, `--font-*`, and semantic colors.
  Off-scale pixels are allowed only where the scale has no step.
- **No local theme:** never hardcode a palette or a second spacing scale; add a
  token in `sharedStyles` and, if configurable, in `state/ui.ts`.
- **Conformance:** `label {` exists only in `components/ui/styles.ts`; screens use
  `.field`/`.check-row`, or compose `formStyles` when their view modules already
  wrap controls in `<label>`. Runtime lists (`api_id`, history member, terminal
  source, override connection, guided scopes, party pacing) use `ui-picker`; only
  the documented small enums and static descriptor lists stay native. Appearance
  ranges and the menu compress rate use `ui-slider`/`compress-control`. Settings
  tabs, modals, chat splitters, and `ui-picker` use the shared primitives.
  Ownership and exceptions are recorded in
  `docs/archive/plans/ui-system.md`.

## Component authoring checklist

1. Search the catalog and name the existing seam being extended.
2. If the control is new, state the two consumers (or the trigger for the
   second) and why the existing component cannot carry the behavior.
3. Lit element in `components/ui/` with `sharedStyles` + `uiStyles`.
4. Props/events/slots documented in this file; add a `ui-kit` example.
5. Accessibility: role, label, `aria-*`, focus ring, keyboard, focus
   restore/trap for overlays, reduced motion.
6. Tests in `*.test.ts`: behavior, events, keyboard, ARIA. Add the file to
   `docs/generated/tests.md` via `scripts/docs`.
7. No inline dialog/list/theme CSS; compose the shared classes.
8. Update `AGENTS.md` if the component introduces a new convention.

## UI kit

`?window=ui-kit` renders tokens, controls, fields/checks/sections, tabs,
stepper, dialog, popover, and the shared message row. Settings → Debug exposes
**open UI kit**. Every new shared component must appear there.
