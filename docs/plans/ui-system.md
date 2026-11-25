# UI system: component library and shared design foundation

**Status:** Active (planning) 2026-11-24; U2 picker family landed 2026-11-25. Absorbs
[ui-components.md](../ui-components.md), [theming.md](../theming.md), the
component rules from [refactors.md](refactors.md), D-139, D-146, D-147, and the
UI portions of the audit (`R-201..R-210`, `D-204`, `D-205`, `D-207`, `B-203`,
`B-210`, `B-211`).
**Audit source:** [source-audit-2026-11-24.md](../source-audit-2026-11-24.md).
**Re-review:** every proposed component/API is provisional until Phase U0
confirms actual consumers and current primitive overlap. The reference list is
inspiration, not a build order.

## Why

The UI already has a real design system — tokens, `sharedStyles`/`uiStyles`,
`ui-picker`, `pick-panel`, `virtual-list/scroller`,
`ui-dialog`, `prompt-dialog`, `ui-popover`, `ui-help`, `ui-tabs`, `ui-stepper`,
`ui-toggle`, `ui-splitter`, `token-count`, `library-shell`, `override-views`,
`image-gallery`, `entity-avatar`, `app-menu`, `toast-host` — but adoption is
partial. The audit found five hand-rolled modals, two hand-rolled tab strips,
three hand-rolled splitters, ~42 files copying `.spacer`, ~32 copying `.error`,
and several server defaults mirrored in components
(`R-202..R-207`). The design docs are good; the implementation drifts at the
screen edges, so every new screen risks another local control.

The goal is not more components. It is a **small, consistent vocabulary** that
makes the correct choice the shortest path, plus the shared behavior that
screens currently reimplement (positioning, focus, filtering, keyboard, async
options, reorder).

## Principles

1. **Reuse before adding.** A new component needs two real consumers or a
   behavior no existing control can express (`docs/ui-components.md`).
2. **The catalog is the index, not a memory exercise.** Before any UI work,
   read the base component map in `docs/ui-components.md`; every existing and
   planned base component is listed there with status, purpose, API, and
   consumers. A new component is added to the catalog before it is built.
3. **Screens own state and layout; the library owns controls and behavior.**
   No local modal/tab/list/theme vocabulary.
4. **Server owns effective values.** Components render values and provenance;
   they do not invent caps, defaults, or clamps (`D-145`, Plan 1).
5. **One overlay/focus/positioning foundation.** Dialog, popover, menu, select,
   and tooltip share the same viewport/focus utilities.
6. **Accessibility is part of the API.** Role, label, keyboard, focus
   trap/restore, announcements, reduced motion, and tests are required.
7. **Tokens only.** `--ui-*`, `--space-*`, `--radius*`, `--font-*`, semantic
   colors; no local palette or second spacing scale. Complete missing semantic
   tokens (`--warning`, success, shadow, scrim) rather than falling back locally.
8. **Documentation and the UI kit are the contract.** Every shared component
   appears in `docs/ui-components.md` and `?window=ui-kit`; a component without
   both is incomplete.

## Current foundations to keep

| Foundation | What it owns | Action |
|---|---|---|
| `sharedStyles` / `uiStyles` / `formStyles` / `libraryStyles` | tokens, base controls, field/hint/badge/row/actions primitives | complete missing tokens; migrate copied utilities |
| `combobox.ts` | filtering, active index, open keys, fixed menu geometry | base for every picker mode |
| `ui-picker` / `ui-picker-option` | single/multi/editable/tag picker, virtual single rows, icons, row actions | landed; replaces the old select + multiselect pair |
| `pick-panel` + `virtual-list` / `virtual-scroller` | large dataview/list | reuse for libraries and long lists |
| `ui-dialog` / `prompt-dialog` | one modal shell and one confirm/prompt | migrate the five holdouts |
| `ui-popover` | anchored non-modal panel | share positioning/focus with select/menu/help |
| `ui-help` | label/heading tooltip | keep as the one tooltip |
| `ui-tabs` | tablist/tab + roving focus | migrate settings strips |
| `ui-stepper` | ordered progress | extend validation/skip states |
| `ui-toggle` | accessible switch | add button/segmented variants without a second switch |
| `ui-splitter` | resizable divider | migrate chat workspace rails |
| `toast-host` | notification stack | extend actions/queue behavior |
| `library-shell` / `override-views` | master-detail and sparse settings shells | keep; use for new screens |
| `image-gallery` / `entity-avatar` / `token-count` | entity image/count primitives | keep |

## Proposed component family (from the reference list, mapped to need)

### 1. Text select / picker input (`ui-picker`) — landed 2026-11-25

This closed the largest gap by replacing the old `ui-select` +
`ui-multiselect` + `combobox` split with one component. It supports, as modes
rather than separate components:

- **Single select** (current `ui-select`), **multiple select** (current
  `ui-multiselect`), **editable/free text** (type an arbitrary value), and
  **tags** (multi-value + create).
- Optional **search filtering**: local or async loader, debounce/sequence
  handling, empty/loading/error states, “show all” escape hatch for filtered
  catalogs.
- **Editable textbox**: the model field currently renders a select plus a raw
  input (`D-139`); one control should accept a catalog pick or a typed id.
- **Per-option display elements**: icon/avatar, label, meta/secondary text,
  badges, tooltip, trailing action buttons (edit/remove/copy), disabled/selected
  state. Rows already need this for models/providers/personas.
- **Main-input affordances**: label, help/tooltip, clear, loading, invalid,
  required, disabled/readonly, name, described-by, optional prefix/suffix.
- **Virtual list** for long catalogs, grouping/headers, keyboard navigation
  (Arrow/Home/End/Enter/Escape/Tab/typeahead/Backspace/Space), ARIA combobox/
  listbox semantics.
- **Controlled** `value`/`values` + `change`; no hidden persistence.

Consumers: connection model (`D-139`), provider selector (`D-140`), connection
pickers, scenario/character/persona pickers, tags, `pick-panel` filters,
lorebook keywords, secret/account selectors.

**Native-select policy (decided 2026-11-24):** the unified picker is the
default. Native `<select>` is allowed only for a small, immutable hardcoded
enum where the platform control is genuinely better (for example a 2-4 value
mode switch), and each case is recorded in the component catalog with a reason.
Data-driven, refreshable, searchable, or icon-bearing lists use the picker.
“It is a select today” is not a reason to keep native.

### 2. Field and label primitives

- One `ui-field` wrapper: label, help (`ui-help`), hint, error, required,
  optional inline/floating label.
- **IftaLabel is confirmed (2026-11-24):** a label wrapper around the control,
  i.e. the input sits inside a bordered field container with the label at the
  top-left (the screenshot pattern). Implement it as a `ui-field` presentation
  variant (`boxed`/label-wrapper), not as a separate control vocabulary. It
  should work for input, textarea, select/picker, and composite controls.
- One `ui-icon` (name, size, label/aria-hidden, optional tooltip) and
  icon-button surface for compact actions; stop inlining glyphs per screen.
- Keep native `<fieldset>`/`<legend>` for sections, styled by `uiStyles`.

### 3. Tabs and panels

- Extend `ui-tabs` with overflow scrolling, icons/badges, actions slot,
  vertical/compact variants, lazy panel content, and the existing roving
  tabindex/ARIA.
- Add `ui-panel`/accordion only if two real screens need the same
  header/actions/collapse shell; otherwise keep native `<details>`/fieldset.
- Migrate Settings and payload-viewer strips to `ui-tabs` (`R-203`).

### 4. Dialog and overlay

- Extend `ui-dialog` with variants (form/info/confirm/danger), sizes, busy/close
  guards, initial focus, result events, and a controlled nested stack.
- Keep `prompt-dialog` for the simple confirm/text/secret singleton.
- Share one positioning/focus utility between `ui-popover`, select menus,
  `ui-help`, and `app-menu`; today there are three clamp/flip implementations
  (`R-202`/`R-205` evidence).
- Migrate the five hand-rolled modals (`defaults-picker`, `party-trigger-modal`,
  `image-inspector`, `payload-preview`, `command-help`) to `ui-dialog` or
  `prompt-dialog`; keep the full-screen `guided-wizard` exception explicit.

### 5. Toggle family

- `ui-toggle` stays the accessible switch (the “slide” version) with an
  optional label.
- Add `ui-toggle-button` (pressed button, `aria-pressed`) for the “toggle text
  button” shape and `ui-segmented` (single/multi choice) only for real
  consumers; replace the pill/chip variants in Chat Settings/history browser.
  Do not create a fourth switch style.

### 6. Drag-and-drop reorder

- One `reorderable` controller/directive, not a component: pointer drag with a
  handle, autoscroll, drop indicator, keyboard alternative
  (Alt/Arrow or explicit move buttons), live-region position announcements,
  disabled/busy states, persisted order callback.
- Consumers: promptbook, lorebook entries, starred references, party roster,
  chat history, image placement (D-110), character/scenario lists.
- Reuse the existing reorder code where it exists instead of adding a library.

### 7. Display list

- Add `ui-list`/`display-list` for small semantic rows (label/value, icon,
  badge, actions) only if it is distinct from `pick-panel`/`virtual-list`;
  evidence: party rows, settings summaries, metadata lists.
- Keep `pick-panel` for searchable/sortable dataviews and `virtual-list` for
  fixed-row large lists.

### 8. Slider

- `ui-slider` (label, value, min/max/step, marks, reset, keyboard, disabled)
  to replace the native range + local CSS in chat options and the numeric
  sliders in compression/image settings.

### 9. Shared feedback

- `ui-alert`/`ui-status` for error/warning/success messages only if the
  existing `.status-*` + `uiStyles` pattern proves insufficient.
- Extend `toast-host` with actions and a bounded queue rather than adding a
  second toast surface.

### 10. Composed flow kit (not a new control)

- Landed 2026-11-25: `GuidedStepBase` (`guided-step-base.ts`), a reactive
  `LitElement` base class, owns the shared guided step shell from the three
  copied bodies (`R-201`/D-147): guide load, override diff, debounced preview
  with request sequencing, server-owned fit text, brief/review phase, and
  error/retry. The step bodies are markup plus their own draft/accept hooks.
- Decision: a base class, not a controller/mixin. The three steps are the only
  consumers, all are `LitElement`, and the shared state is reactive
  (`_brief`, `_step`, `_drafts`, `_tokens`, `_outputCap`, `_guideTemplate`,
  `_guideSchema`). A controller would force every leaf to redeclare or forward
  those fields and add `requestUpdate` plumbing; the base keeps one lifecycle
  and one host contract. Keep pure helpers (`buildScenarioSource`,
  `buildGreetingSource`, `fitsGuidedContext`, `guidedFitWarning`) as functions
  so isolation stays possible without a DOM.
- This is the test case for “compose, don't fork”: the same step body is used by
  the wizard and the standalone dialogs.

## API and behavior conventions

- Controlled props + events; no component owns server persistence.
- `disabled`, `readonly`, `busy`, `invalid`, `name`, `label`, `describedby`
  consistently named across controls.
- Slots for icons/actions/footer; CSS custom properties only for documented
  extension points; no shadow-DOM reach-through.
- One focus/restore contract for overlays; one keyboard table per control.
- Tests: behavior, events, keyboard, ARIA, empty/loading/error, and a UI-kit
  example. No visual-only component without a testable contract.

## Landed (2026-11-24)

U1, U2, and targeted U3 are partly landed:

- `ui-field` (plain + `boxed`/IftaLabel wrapper), `ui-icon` (inline SVG),
  `ui-slider`, `ui-toggle-button`.
- `ui-select` now has editable/custom-text mode, per-row tooltip/actions, and
  `ui-icon` chrome; the model field (`D-139`) uses one editable selector plus a
  hidden form value.
- Chat Settings instruction/promptbook toggles use `ui-toggle-button`; chat
  options uses `ui-slider`; login uses boxed `ui-field`.
- All hand-rolled modals listed in the audit (plus `connection-guide`) use
  `ui-dialog`; Settings/workspace/payload tabs use `ui-tabs`; chat rails and
  prompt use `ui-splitter`.
- Data-driven connection pickers migrated: guided forms/wizard, party settings,
  party triggers, character import. Native selects remain only for small
  immutable enums (63 occurrences; audit R-205).
- UI kit + `docs/ui-components.md` base map documents the new primitives.
- Tests: field/icon/slider/toggle-button, editable select/per-row actions,
  splitter controlled-value sync, settings tabs, connection guide.

## Landed (2026-11-25)

- `ui-picker` (`multiple` + `create`) replaced `ui-select`, `ui-multiselect`,
  `ui-select-option`, and their tests; `ui-picker-option` owns the rows.
- Migrated all 27 picker sites across guided forms, settings, connections,
  chat/party views, libraries, tags/keywords, regex rules, and `pick-panel`
  filters; `state/forms.ts` and the character-tag reset now query `ui-picker`.
- UI kit shows all four modes (single, editable single, multi, tags); catalog and
  subsystem docs name only `ui-picker`.
- Utility sweep: `.muted`, `.error`, and `.spacer` now live only in
  `sharedStyles`; screen-local copies (including scoped `.spacer` flex rules) and
  hardcoded `#6fbf73` success colors were removed. Size/padding-only `.error` /
  `.muted` rules stay where a screen needs them, and semantic compound selectors
  (`.toast.error`, `.pill.error`, virtual-list's internal `.spacer`) are intact.

- `GuidedStepBase` (`guided-step-base.ts`) replaced the three copied guided
  step controllers (`R-201`/D-147): one guide load, override diff, debounced
  preview with sequencing, fit text, brief/review state, and error/retry. The
  universe/scenario/greeting steps keep only their properties, hooks, and
  markup; the wizard and standalone dialog hosts are unchanged. Contract tests
  cover the base (override set/absent, stale preview, fit text, retry) plus one
  markup smoke test per step.

Still U3/U5: remaining label-wrapper adoption, the last data-driven native
selects if they become searchable, and appearance sliders.

## Migration phases

### U0. Re-review and inventory (read-only)

- List every current UI primitive and every local control/module; map consumers.
- **Build the base component catalog** in `docs/ui-components.md`: one table of
  every existing and planned base component with status (`exists`/`planned`/
  `internal`), purpose, use, do-not-use, API/events/slots, consumers, and the
  native-select exceptions. This is the index that prevents re-inventing a
  component or ignoring one that already exists.
- Confirm which proposed components have two real consumers now.
- Confirm the IftaLabel implementation as a `ui-field` label-wrapper variant
  (decided 2026-11-24).
- Record the native-select allowlist and the editable picker API.
- Update `docs/ui-components.md` with the agreed contracts before coding.

### U1. Tokens, field, icon, slider, toggle variants

- Complete semantic tokens (`--warning`, success, scrim, shadow, control sizes).
- Add `ui-field`/`ui-icon`, `ui-slider`, toggle button/segmented (if needed).
- Replace local `label {}`, `.error`, `.muted`, `#6fbf73`, backdrop/shadow CSS
  in the highest-traffic family (settings first).

### U2. Picker family — landed 2026-11-25

- One `ui-picker` core covers single, editable single, multi, and tags.
- Migrated the model selector (`D-139`), long connection/scenario/persona
  lists, tags/keywords, regex targets/flags, and `pick-panel` filters.
- Removed the select-plus-textbox pair and the old select/multiselect modules.
- Detailed seam and migration: [ui-picker.md](ui-picker.md) (verified
  2026-11-25: replace both components with one `ui-picker`, modes
  `multiple` + `create`).

### U3. Dialog/tabs/panels

- Migrate the five modals and the two tab strips.
- Migrate chat workspace splitters to `ui-splitter`.
- Add panels only where a second screen needs the same shell.

### U4. Reorder, display list, composed flows

- `GuidedStepBase` landed 2026-11-25; the three step controllers are now thin
  markup/hook subclasses.
- Extract `reorderable`; migrate the reorder screens.
- Add `ui-list` only after two consumers are confirmed.

### U5. Enforcement and cleanup

- Add a check for hand-rolled modal/tab/palette patterns and unregistered
  components (grep or lint; keep it conservative).
- Remove dead local CSS/utility copies; verify Appearance changes reach every
  migrated screen.
- Ensure the UI kit and `docs/ui-components.md` list every component and every
  screen-level exception.

## Findings assigned

| Audit IDs | Workstream |
|---|---|
| `R-202`, `R-203`, `R-204` | U3 (modals/tabs/splitters) |
| `R-205` | U1/U5 (tokens/utilities) |
| `R-201`, D-147 | U4 (guided step base) |
| `R-209`, `D-204` | U2/U0 (capability predicates/type lists) |
| `R-210`, `D-205` | U2/U0 (focus/alias and image write surfaces) |
| `R-208`, `R-215`, `R-216`, `D-149` | U1/U2 (formatters, caches, `lastChatConnection`) — coordinate with Plan 1 |
| `B-203`, `B-210`, `B-211`, `D-207` | U0/U1; correctness text comes from Plan 1 |
| `D-139`, `D-140` | U2 |

## Decisions and remaining questions

**Decided 2026-11-24:**

- IftaLabel is a **label wrapper around the control** (a boxed/floating field
  label, as in the screenshot), implemented as a `ui-field` presentation
  variant.
- The unified picker is the default. Native `<select>` is a rare exception for
  small immutable enums; each case is catalogued.

**Remaining:**

1. Resolved 2026-11-25: the text-select family **replaces** `ui-select` and
   `ui-multiselect` with one `ui-picker` core; see [ui-picker.md](ui-picker.md).
2. Which proposed components have two real consumers today (panel, display list,
   segmented, alert)?
3. Does drag-and-drop reorder need pointer DnD, keyboard-only, or both? Start
   with a controller and explicit move buttons if DnD is risky.
4. Do we keep Lit-only primitives, or allow a headless dependency? Default:
   Lit-only to preserve bundle and shadow-DOM control.
5. Is the full-screen `guided-wizard` still an exception to `ui-dialog`, or
   should it become a dialog/step shell?

## Acceptance criteria

- Settings, Chat Settings, and guided flows use the shared tabs/dialog/field
  primitives; no hand-rolled modal/tab strip remains.
- Long/searchable single- and multi-choice sets use the picker family; the
  model field is one editable control (`D-139`).
- Chat rails and prompt splitter use `ui-splitter`.
- No local palette or undefined token; Appearance settings reach all migrated
  screens.
- Reorder screens share one controller with keyboard support.
- Every shared component is in `docs/ui-components.md` and the UI kit, with
  keyboard/ARIA tests.
- Every screen-level exception is documented with its reason.
