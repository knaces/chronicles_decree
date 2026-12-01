# UI system: component library and shared design foundation

> **Status:** archived 2026-11-27. Landed/superseded record: frozen history,
> not current behavior. Any `Remaining`, `Open questions`, `Gaps`, unchecked
> box, or deferred list below is closed or carried in [PLAN.md](../../plans/PLAN.md);
> never read it as pending work.

**Status:** Landed. Frozen record; see the banner above.
**Audit source:** [archived source audit](../audits/source-audit-2026-11-24.md).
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
| `ui-picker` / `ui-picker-option` | single/multi/editable/tag picker, virtual single rows, icons, row actions | replaces the old select + multiselect pair |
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

### 1. Text select / picker input (`ui-picker`)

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

**Native-select policy:** the unified picker is the
default. Native `<select>` is allowed only for a small, immutable hardcoded
enum where the platform control is genuinely better (for example a 2-4 value
mode switch), and each case is recorded in the component catalog with a reason.
Data-driven, refreshable, searchable, or icon-bearing lists use the picker.
“It is a select today” is not a reason to keep native.

### 2. Field and label primitives

- One `ui-field` wrapper: label, help (`ui-help`), hint, error, required,
  optional inline/floating label.
- **IftaLabel:** a label wrapper around the control,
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

- `GuidedStepBase` (`guided-step-base.ts`), a reactive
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

## Unified work inventory (closed)

Where each former duplicate lives now (the code is the authority):

| Gap | Was | Current owner |
|---|---|---|
| Inline `lastChatConnection` access | 3 modules / 4 sites | `state/last-connection.ts` (`lastChatConnection`/`rememberChatConnection`) |
| Ad-hoc timestamp formatting | ~10 sites | `state/format.ts` `formatDateTime`; `formatTurnTime` stays the short row form |
| Exact-number formatting beside `formatTokens` | 3 sites | `state/format.ts` `formatCount`; `formatTokens` stays the compact budget form |
| Client mirror of party defaults | `DEFAULT_PARTY_SETTINGS` | deleted; `/profile/effective` returns `defaults.party` from `chat.DefaultPartySettings()` |
| `ConnectionType`/type array declared 3× | `types-api.ts` + two screens | one `ConnectionType`/`CONNECTION_TYPES` export in `api/types-api.ts` |
| Reorder move logic duplicated | 2 screens | `state/reorder.ts` `moveItem`/`canMove` |

Verified closed (do not redo): `label {` exists only in
`components/ui/styles.ts` (U6); Appearance uses `ui-slider` and both menu headers
share `compress-control` (no native ranges left outside `ui-slider`); the six
runtime-data native selects (U7) are `ui-picker` with only the documented static
enums and descriptor lists left native;
`SessionInfo` caches now exist only in `settings-account`; `settings-images`
reads production baselines from `/effective`; compressor persistence reads
`/defaults` + `/effective` and `state/config.ts` owns only the compressor (not a
second preference store); `.muted`/`.error`/`.spacer` and the hardcoded success
color are consolidated; `ui-select`/`ui-multiselect` are deleted with
`ui-picker` their only successor.

### U6. Field/label conformance

All copies are gone. Every screen now uses `.field` (or `.check-row`) markup, or
composes `formStyles` when its view modules already wrap controls in `<label>`.
The mapping used:

| Local shape | Replace with |
|---|---|
| bare `label {}` stack | `.field` (`<span>`/`.field-label` caption + control) |
| `label.wide` / `label.full` | `.field full` |
| `label.row` / `label.check` wrapping a checkbox | `.check-row` |
| `label.q` (search) | `.field`; keep a local size rule only where the scale has no step |
| `label .value` (range readout) | `ui-slider` `show-value` (U8) or `.hint` + local `tabular-nums` |

`formStyles` is the owner for screens whose rendered forms already wrap controls
in `<label>` (connection form views, the compression/regex/generation/profile/
scroll settings forms, plus `image-gallery`/`chat-settings`); new or converted
markup uses `.field`. Acceptance held: `label {` appears only in
`components/ui/styles.ts`, and label association (`for`/wrapping) stays intact
with tests for one settings screen and both party forms.

### U7. Runtime-data native selects

All six runtime-data selects are now `ui-picker`: `connection-form-views.ts`
`api_id` (with a hidden `api_id` input for the save path); `history-browser.ts`
member; `debug-terminal.ts` source; `override-domains.ts` connection;
`settings-guided.ts` scopes; `party-settings-form.ts` pacing (storage stays the
index; the picker emits it).

Keep native and record in the catalog allowlist: `endpoint_mode` (provider-spec
enum, at most three values, no search) and the static descriptor lists
(`override-views` `field.options`, `pick-panel` `sorts`, `CONNECTION_TYPES`,
`TOKENIZERS`, `IMAGE_FOCUS`). Remaining small enums (role/origin/level, budget
mode/preset/compression/grouping/cache, `max_key`, reasoning effort, party
modes, placement, cadence) stay native under the native-select policy.

### U8. Ranges and the compress control

- `settings-appearance` font size, density, and radius ranges → `ui-slider`
  (`show-value` + `value-text` replaces the `.value` spans); the local
  `input[type="range"]` CSS is deleted. Line height is a fixed-choice native
  select, not a slider.
- `components/menu/compress-control.ts` owns the compressor toggle and rate row
  for both menus: `_enabled`/`_rate` from `store.compressorConfig`, the
  `toggle-compressor`/`compressor-rate` commands, and the `ui-slider` rate row.
  The chat menu passes `stack`; the landing header keeps the inline form and
  hides the rate under 900px.

### U9. Derived-state and formatter consolidation

- `state/last-connection.ts` (`lastChatConnection`/`rememberChatConnection`) is
  the only owner of `chronicles.lastChatConnection`; `tokens.ts`, the chat
  connection picker, and the landing new-chat default call it.
- `state/format.ts` owns `formatCount` (exact locale integer) and
  `formatDateTime` (full local date+time; unix seconds by default, `"ms"`
  opt-in). `context.formatTokens` (compact `1.2k`) and
  `turn-format.formatTurnTime` (short turn header) stay the other two shapes, so
  no screen calls `toLocale*String` directly. **R-208 decision:** rounding is
  per surface — exact counts never abbreviate, budget/stats abbreviate at 1k,
  turn headers use the short month/day/time form.
- Party defaults: `/profile/effective` returns `defaults.party` from
  `chat.DefaultPartySettings()`; `DEFAULT_PARTY_SETTINGS` is deleted and
  `effectiveParty`/`settingsDraft` require the server-provided base, so an
  absent response leaves the editor empty instead of inventing
  enabled/grouped/both. `httpapi.TestEffectiveConfig` pins that the shipped
  defaults stay fixed while the profile changes.
- `ConnectionType`/`CONNECTION_TYPES` are one export in `api/types-api.ts`
  (`Connection.type` uses it; the barrel re-exports the array) and both
  connection screens consume it.
- `state/reorder.ts` owns `moveItem`/`canMove` for the starred-lore and
  quick-reply move buttons.

### U10. Enforcement

- `docsgen` validates the UI catalog on every run (`-check` included): each
  `components/ui/*.ts` except `styles.ts`, `ui-kit.ts`, and tests must have a
  row in `docs/ui-components.md`; `uicatalog_test.go` covers the missing-row
  error and the clean case. `scripts/docs.ps1 -Check` now fails on catalog
  drift.
- The U6/U7 greps stay the checked-in audit for those families: no bare
  `label {` outside `components/ui/styles.ts`, and no runtime-data native
  `<select>` outside the documented allowlist.

### Closed / not justified

- `reorderable` pointer controller: both reorder screens already use explicit
  move up/down buttons with edge disabling; no consumer needs pointer drag, so
  only `moveItem` is extracted and the controller stays unbuilt.
- `ui-panel`, `ui-segmented`, `ui-list`: still no second real consumer.
- Full-screen `guided-wizard`: stays the documented `ui-dialog` exception.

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

- Record the native-select allowlist and the editable picker API.
- Update `docs/ui-components.md` with the agreed contracts before coding.

### U1. Tokens, field, icon, slider, toggle variants

- Complete semantic tokens (`--warning`, success, scrim, shadow, control sizes).
- Add `ui-field`/`ui-icon`, `ui-slider`, toggle button/segmented (if needed).
- Replace local `label {}`, `.error`, `.muted`, `#6fbf73`, backdrop/shadow CSS
  in the highest-traffic family (settings first).

### U2. Picker family

- One `ui-picker` core covers single, editable single, multi, and tags.
- Migrated the model selector (`D-139`), long connection/scenario/persona
  lists, tags/keywords, regex targets/flags, and `pick-panel` filters.
- Removed the select-plus-textbox pair and the old select/multiselect modules.
- Detailed seam and migration: [ui-picker.md](ui-picker.md) (verified
  replaces both components with one `ui-picker`, modes
  `multiple` + `create`).

### U3. Dialog/tabs/panels

- Migrate the five modals and the two tab strips.
- Migrate chat workspace splitters to `ui-splitter`.
- Add panels only where a second screen needs the same shell.

### U4. Reorder, display list, composed flows

- `GuidedStepBase` replaced the three step controllers with thin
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

**Decided:**

- IftaLabel is a **label wrapper around the control** (a boxed/floating field
  label, as in the screenshot), implemented as a `ui-field` presentation
  variant.
- The unified picker is the default. Native `<select>` is a rare exception for
  small immutable enums; each case is catalogued.

**Remaining:**

1. The text-select family **replaces** `ui-select` and
   `ui-multiselect` with one `ui-picker` core; see [ui-picker.md](ui-picker.md).
2. No proposed component has two real consumers yet
   (panel, display list, segmented, alert stay `planned`); see U6-U10 for the
   work that does not need a new component.
3. no pointer DnD is needed — both reorder screens use
   explicit move buttons, so only a `moveItem` helper is extracted (U9) and the
   `reorderable` controller stays unbuilt.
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
  screens, and Appearance/compress ranges use `ui-slider` or the shared
  compress control.
- No screen defines a local `label {}` block; no runtime-data native select
  remains (U6/U7).
- Reorder screens share one `moveItem` helper with edge disabling; no pointer
  DnD controller until a consumer needs it.
- Every shared component is in `docs/ui-components.md` and the UI kit, with
  keyboard/ARIA tests.
- Every screen-level exception is documented with its reason.
