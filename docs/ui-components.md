# UI component library

**Read this before adding UI.** The default is reuse. A new component is
justified only by two real consumers or a distinct behavior that cannot be
expressed by an existing control. No screen should hand-roll a modal, listbox,
theme token, or panel chrome.

**See also:** [theming.md](theming.md) for tokens and the style layers.
Open `?window=ui-kit` for the living reference.

## Layers

1. **Tokens and base controls** — `components/ui/styles.ts` `sharedStyles`
   (document-level `--ui-*` overrides, colors, spacing, radii, type, focus
   rings, native control skin).
2. **Layout and field primitives** — `uiStyles` (`.stack`, `.grid`, `.field`,
   `.check`, `.section`, `.badge`, `.actions`, `.hint`), `libraryStyles`
   (master-detail), `formStyles` (legacy labelled forms).
3. **Shared components** — `components/ui/`.
4. **Specialized shells/screens** — `components/library/library-shell.ts`,
   `components/settings/override-views.ts`, the settings screens, the chat
   rails.

A screen may own layout and state, but not a new control vocabulary.

## Component catalog

| Component | Path | Use | Key API / events | Consumers |
|---|---|---|---|---|
| `ui-tabs` | `ui/ui-tabs.ts` | Tabbed panels (settings, chat settings) | `tabs`, `active`, `panel-prefix`; emits `tab-select`; ARIA `tablist`/`tab`, roving tabindex | Chat Settings, UI kit |
| `ui-stepper` | `ui/ui-stepper.ts` | Multi-page creation with next/back and completion | `steps`, `active`, `orientation`, `label`; emits `step-select`; `aria-current="step"` | Guided wizard, G.Add two-step flow |
| `ui-dialog` | `ui/ui-dialog.ts` | Generic modal shell | `open`, `heading`, `label`, `width`, `busy`, `close-on-backdrop`; slots `default`/`footer`; emits `dialog-close`; focus trap/restore | Guided forms (character draft, G.Add, greetings), UI kit |
| `prompt-dialog` | `overlays/prompt-dialog.ts` | Confirm / text / secret / info singleton | `confirmAction`, `promptText`, `promptSecret`, `infoDialog` | Everywhere |
| `ui-popover` | `ui/ui-popover.ts` | Anchored dismissible panel (non-modal) | `open`, `anchor`, `placement`, `panelRole`; emits `popover-close` | Party committed-turn reader, UI kit |
| `ui-help` | `ui/ui-help.ts` | The one label/heading tooltip | `label`, `text`; `role="tooltip"` | Editors and settings |
| `ui-select` | `ui/ui-select.ts` | Single-choice selectable list (combobox/listbox) | `options`, `value`, `searchable`, `virtual`; emits `change`; rows via `ui-select-option` | Connections, scenarios, personas |
| `ui-multiselect` | `ui/ui-multiselect.ts` | Multi-value chip input with suggestion listbox | `values`, `options`, `placeholder`; emits `change` | Tags, keywords, filters |
| `pick-panel` | `ui/pick-panel.ts` | Large searchable selection list/dataview | `items`, `selectedKey`, `sorts`, `filters`, `rowActions`, `activate`; emits `select`/`toggle`/`visible-change` | Libraries, chat list, universe picker, party picker |
| `virtual-list` | `ui/virtual-list.ts` | Fixed-row virtual list | `items`, `rowHeight`, `renderItem`, `selectedKey` | `pick-panel`, lorebook lists |
| `virtual-scroller` | `ui/virtual-scroller.ts` | Variable-height virtual scroller | measured rows | Chat history |
| `library-shell` | `library/library-shell.ts` | Master-detail shell for libraries | `heading`, `listTitle`, `count`, `total`, `unit`, `ownSearch`; slots `filters`/`list`/`detail-actions`/`detail`; emits `library-search`/`library-create` | Promptbook, characters, universes |
| `override-views` | `settings/override-views.ts` | Sparse settings field/panel shell | `renderOverrideField`, `renderOverrideGroups`, `renderOverridePanel` | History, images, compression, context |
| `ui-splitter` | `ui/ui-splitter.ts` | Resizable divider | `axis`, `value`, `min`, `max`, `storage-key`; emits `resize` | Libraries, lorebook panes, guided layout |
| `ui-toggle` | `ui/ui-toggle.ts` | Accessible on/off switch | `checked`, `label`, `disabled`; emits `change`; `role="switch"` | Party settings, debug |
| `token-count` | `ui/token-count.ts` | Debounced server-backed token count | `text`/`texts`, `connection`, `label` | Lorebook/character/favorites editors |
| `image-gallery` | `ui/image-gallery.ts` | Tagged entity gallery | `images`, `editable`; emits `images-change` | Character/universe editors |
| `entity-avatar` | `ui/entity-avatar.ts` | Default gallery image with initials fallback | `name`, `image` | Library rows, pickers, party |
| `draft-carousel` | `chat/draft-carousel.ts` | Draft variant carousel | variants, selected; emits select/regenerate | Last reply, party panel |
| `inline-edit` | `chat/inline-edit.ts` | Inline text editor | `value`, `busy`; emits save/cancel | History/tail |
| `rich-text` | `ui/rich-text.ts` | Safe streaming markdown renderer | `text`, `streaming` | History/tail/browser |
| `app-menu` | `menu/app-menu.ts` | Accessible menubar/dropdown | typed `MenuCommand`, top-layer panels | Landing/chat menus |
| `toast-host` | `overlays/toast-host.ts` | Bottom-right notification stack | `toast(message, kind)` | Actions everywhere |
| `connection-guide` | `overlays/connection-guide.ts` | Missing/unselected connection handoff | `need`, `reason` | Send/new-chat/selector |

## Decision table

| Need | Use | Do not |
|---|---|---|
| Modal with arbitrary content | `ui-dialog` | Hand-rolled `position: fixed` overlay |
| Confirm/text/secret | `prompt-dialog` | A second modal implementation |
| Anchored non-modal panel | `ui-popover` | `position: absolute` inside scrollers |
| Label tooltip | `ui-help` | Native `title` for explainer copy |
| Single-choice list | `ui-select` | A new listbox |
| Multi-choice list | `ui-multiselect` | Checkboxes in a scroll box when the list is large |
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
- **Lists:** `ui-select`/`ui-multiselect` own combobox/listbox semantics. If
  `pick-panel` needs listbox ARIA/keyboard, extend `pick-panel` itself; do not
  add a parallel list component.
- **Panels:** `library-shell` is the master-detail shell; `override-views` is
  the sparse settings shell; native fieldsets + `uiStyles` are the section
  shell. A generic `ui-panel` is deferred until two screens need the identical
  header/body/footer shell.
- **Fields:** native controls + `.field`; no wrapper element unless it owns
  behavior.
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
