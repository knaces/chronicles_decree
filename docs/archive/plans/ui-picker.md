# UI Plan 2: unified `ui-picker`

> **Status:** archived 2026-11-27. Landed/superseded record: frozen history,
> not current behavior. Any `Remaining`, `Open questions`, `Gaps`, unchecked
> box, or deferred list below is closed or carried in [PLAN.md](../../plans/PLAN.md);
> never read it as pending work.

**Status:** Landed 2026-11-25. Frozen record; see the banner above.

**Code pass:** 2026-11-25 against `webui/app/src`. The shapes and consumer
counts below were read from source, not from the catalog.

## Verified current shapes

### `ui-select` (`components/ui/ui-select.ts`)

- **Items:** `SelectOption[]`; `key: string | number`, `label`, optional `meta`,
  `keywords`, `icon`/`iconAlt`, `badge`, `tooltip`, `actions`, `disabled`.
- **Value:** `value: string | number | null` (controlled).
- **Modes:** default button trigger; `editable` turns the trigger into a text
  input and emits a custom value on every input event.
- **Lists:** optional `searchable` menu search, optional `virtual` rows through
  `virtual-scroller`; rows render through `ui-select-option`.
- **Chrome:** trigger action button (`action-label`/`action-icon`/
  `action-title`/`action-disabled`), `emptyText`, `noResultsText`, `disabled`,
  `placeholder`, `menuHeight`, `menuMinWidth`, `rowHeight`.
- **Events:** `change` `{ key, option?, custom? }`; `select-action` `{ key }`;
  `option-action` `{ key, option, action }`.
- **Methods:** `open()`, `close()`.
- **Keyboard:** open keys, Arrow/Home/End with disabled skipping, Enter,
  Escape, Tab in editable mode.

### `ui-multiselect` (`components/ui/ui-multiselect.ts`)

- **Options:** `(string | { value, label?, meta? })[]`; values are always
  emitted as strings.
- **Values:** `values: string[]` is only the incoming seed; live chips live in
  internal `_values`, exposed as `currentValues`. The component re-seeds only
  when the incoming `values` prop actually changes.
- **Behavior:** inline input is both search and create; suggestions exclude
  already-chosen values and are capped at 80; comma splits; de-dupe is
  case-insensitive; Backspace removes the last chip; `clear()` resets without
  emitting `change`.
- **Chrome:** `name` (read by `state/forms.ts`), `placeholder`, `disabled`,
  `allowCreate` (default true).
- **Events:** `change` with the full `string[]`.
- **Gaps vs. `ui-select`:** no per-option icon/badge/tooltip/actions/disabled,
  no virtual list, no trigger action, raw `<div class="option">` rows instead
  of `ui-select-option`, and different keyboard/ARIA handling.

### Shared mechanics

`components/ui/combobox.ts` already owns filtering, active-index movement,
open keys, menu geometry, and position comparison. Both components use it.
The split is therefore trigger rendering, selection policy, and event shape,
not the listbox core.

### Drift that prevents one vocabulary

1. The same option concept is `key` in `ui-select` and `value` in
   `ui-multiselect`.
2. Free text is `editable` in one and `allowCreate` in the other, with
   opposite defaults (false vs. true).
3. Single rows and multi suggestions are different markup and ARIA paths.
4. Multi cannot express disabled options, icons, badges, tooltips, or row
   actions.
5. The catalog claims every component appears in `?window=ui-kit`, but
   `ui-multiselect` has no UI-kit example.

### Consumers

**27 template sites in 20 component files.**

| Mode | Files (sites) |
|---|---|
| Single | `guided-card-form` (1), `guided-greeting-form` (1), `guided-scenario-form` (1), `guided-wizard` (1), `settings-characters` (2), `lorebook-views` (1), `connection-form-views` (1), `chat-explorer-views` (2), `character-picker` (2), `chat-connection` (1), `chat-settings-views` (2), `party-manager-views` (1), `party-settings-form` (1), `party-trigger-modal` (1), `ui-kit` (1) |
| Multi | `character-editor` (1), `universe-editor` (1), `lorebook-entry-editor` (1), `regex-rules-editor` (3), `character-picker` (1), `pick-panel` (1) |

Adjacent touch points:

- Side-effect imports also live in host modules that render through view
  modules: `chat-explorer.ts`, `chat-settings.ts`, `party-manager.ts`,
  `chat-lorebook.ts`.
- CSS host selectors: `chat-connection.ts`, `chat-lorebook.ts`,
  `guided-wizard.ts`, `settings-characters.ts`.
- Tooltip exclusions: `ui-help.ts` lists both tag names twice.
- Form contract: `state/forms.ts` `formList` reads
  `ui-multiselect[name]` + `currentValues`; `character-picker.ts` queries the
  same tag directly after `form.reset()`.
- Tests that query tags: `ui-select.test.ts`, `ui-multiselect.test.ts`,
  `pick-panel.test.ts`, `chat-settings.test.ts`,
  `party-settings-form.test.ts`, `lorebook-entry-editor.test.ts`.

## Decision: one core, four modes, replace both

Build `components/ui/ui-picker.ts` as the only implementation. Two booleans
cover every current use:

| `multiple` | `create` | Behavior | Replaces |
|---|---|---|---|
| false | false | single choice from options | default `ui-select` |
| false | true | editable single (catalog pick or typed value) | `ui-select editable` |
| true | false | multi chips from options only | `ui-multiselect allowCreate=false` |
| true | true | tags / free multi values | `ui-multiselect` default |

**Replace, do not wrap.** Aliasing `ui-select`/`ui-multiselect` to a shared
core would keep two prop dialects, two event shapes, and two row renderers
alive, which is exactly the drift this plan removes. The components have no
external consumers and the repo is unreleased; the 27 sites are a mechanical
migration. If a staged rollout is ever required, a temporary subclass shim is
acceptable, but it is not part of this plan.

Naming:

- Keep `key` as the option identity (single already uses it and it supports
  numeric keys). Retire `value` in option objects.
- `items` replaces `options` (and accepts `string` shorthand for tag pools).
- `create` replaces `editable` and `allowCreate`. Default `false`; tag and
  keyword sites opt in explicitly. This removes today's accidental free-text
  default in `ui-multiselect`.
- `value` stays the single controlled value; `values` stays the multi seed.
  Multi keeps the seed-vs-live distinction (`currentValues`) so editors that
  only read the form on submit keep working.
- Rename internal `ui-select-option` to `ui-picker-option` in the same change
  (mechanical; it is not a screen-level API).

## API contract

```ts
export type PickerKey = string | number;

export type PickerOptionAction = {
  label: string;
  title?: string;
  icon?: string;
  disabled?: boolean;
};

export interface PickerOption {
  key: PickerKey;
  label: string;
  meta?: string;
  keywords?: string[];
  icon?: string;
  iconAlt?: string;
  badge?: string;
  tooltip?: string;
  actions?: PickerOptionAction[];
  disabled?: boolean;
}

export type PickerItem = PickerOption | string; // string => { key, label }

export interface PickerChangeDetail {
  key: PickerKey;          // single only
  option?: PickerOption;   // single only
  custom?: boolean;        // single + create only
}
```

| Property | Type | Applies | Notes |
|---|---|---|---|
| `multiple` | boolean | both | Selects the multi trigger/menu policy |
| `create` | boolean | both | Single: editable trigger; multiple: free chips |
| `items` | `PickerItem[]` | both | Strings normalize to `{ key, label }` |
| `value` | `PickerKey \| null` | single | Controlled |
| `values` | `PickerKey[]` | multiple | Seed; live edits tracked internally |
| `name` | string | multiple | Form-read contract (`currentValues`) |
| `placeholder` | string | both | Trigger/input placeholder |
| `searchable` | boolean | single | Adds the menu search box (default false) |
| `searchPlaceholder` | string | single | Search box placeholder |
| `virtual` | boolean | single | Virtualized menu rows |
| `rowHeight` / `menuHeight` / `menuMinWidth` | number | single | Menu geometry |
| `actionLabel` / `actionIcon` / `actionTitle` / `actionDisabled` | string/boolean | single | Trailing trigger action |
| `emptyText` / `noResultsText` | string | both | Empty states |
| `disabled` | boolean | both | Disables trigger, chips, removal, menu |

Events:

| Event | Mode | Detail |
|---|---|---|
| `change` | single | `PickerChangeDetail` |
| `change` | multiple | `PickerKey[]` (full selection) |
| `select-action` | single | `{ key }` |
| `option-action` | both | `{ key, option, action }` |

Keeping the per-mode `change` shape is deliberate: it preserves the 19
single `e.detail.key` handlers and the 5 multi `e.detail` array handlers; the
other three multi sites read the form on submit. It keeps the migration
mechanical. Do not add a second event or a wrapper detail object.

Methods: `open()`, `close()`, `clear()`. `clear()` keeps today's behavior
(reset live state without dispatching `change`).

Behavior invariants:

- Reuse `combobox.ts` for filtering, active index, open keys, and menu
  geometry; do not fork a second positioning path.
- Single: choose closes the menu; editable input still emits on input.
- Multiple: choosing keeps the menu open, removes the chosen suggestion, and
  re-focuses the input; Enter adds the active suggestion or commits a new
  value; comma commits; Backspace on an empty query removes the last chip;
  Escape closes and clears the query.
- `create=false` refuses unknown typed values (both modes).
- Multi suggestions remain capped (80) initially; virtualization is not needed
  by any current tag/keyword/filter consumer.
- Preserve seed semantics: a changed `values` prop resets live chips; an
  unchanged prop does not.
- ARIA: single keeps combobox/listbox with `aria-activedescendant`; multiple
  uses a combobox input with a `aria-multiselectable="true"` listbox and
  labelled chip removal buttons. Disabled options are skipped by keyboard and
  pointer.

## Implementation phases

### P1. Build the core

- Add `ui-picker.ts` and `ui-picker-option.ts`; port the single trigger,
  editable trigger, chip input, and the shared menu/row renderer.
- Port the two existing test suites into `ui-picker.test.ts`; add the mode
  matrix, `create=false`, disabled option, and multi ARIA cases.
- Add four UI-kit examples (single, editable, multi, tags). This closes the
  existing `ui-multiselect` UI-kit gap before the old component is deleted.

### P2. Migrate single-select sites

- Swap 19 sites in 15 files to `<ui-picker>`; rename `editable` to `create`
  (`connection-form-views`, `ui-kit`); update type imports
  (`SelectOption` → `PickerOption`, `SelectChangeDetail` →
  `PickerChangeDetail`) in `connection-form-views`, `chat-connection`,
  `chat-settings-views`, `party-manager-views`, `party-manager`,
  `character-picker`, `lorebook-views`.
- Swap side-effect imports in `chat-explorer.ts`, `chat-settings.ts`,
  `party-manager.ts`, `chat-lorebook.ts`; update the four CSS host selectors
  and both `ui-help.ts` exclusion lists.
- Update `chat-settings.test.ts` and `party-settings-form.test.ts` tag queries.

### P3. Migrate multi-select sites

- Swap 8 sites in 6 files: `values` stays, `options` → `items`,
  `allowCreate={false}` drops (default is now false), and tag/keyword sites
  add `create`.
- Rename object option `value` → `key` in `FLAG_OPTIONS`, `FROM_TARGETS`,
  `TO_TARGETS`, and `pick-panel`'s `filterOptions`; update the derived
  `FROM_VALUES`/`TO_VALUES` sets.
- Update the 5 multi change handlers (`lorebook-entry-editor`,
  `regex-rules-editor` ×3, `pick-panel`) to `CustomEvent<PickerKey[]>`; cast to
  string where the domain expects strings. The other three multi sites read
  the form on submit.
- Update `state/forms.ts` to `ui-picker[name]` and `character-picker.ts`'s
  manual query; update `pick-panel.test.ts` and
  `lorebook-entry-editor.test.ts`.

### P4. Delete and document

- Delete `ui-select.ts`, `ui-multiselect.ts`, their tests, and the old row
  element; no aliases remain.
- Update `docs/ui-components.md` (catalog, base map, decision table,
  standardization rules, internal rows), `docs/subsystems/ui.md` (component
  list), `docs/plans/ui-system.md` (U2 + remaining question 1), and
  `docs/plans/PLAN.md`.
- Run from `webui/`: `cmd /c npm test`, `cmd /c npm run lint:unused`,
  `cmd /c npm run build`.

## Documentation verification (D-154, opportunistic)

Verified while doing this pass:

- The file map in `docs/subsystems/ui.md` exists as written for
  `app-shell`, `auth-gate`, `app-shell-windows`, `windowing`, `reply-runtime`,
  `regenerate`, `generation`, `health-monitor`, `navigation`,
  `compressor-runtime`, `chat-workspace`, `app-overlays`, the view modules,
  `universe-form`, and `ui-kit`.
- `styles.ts` exports `sharedStyles`, `uiStyles`, `formStyles`, and
  `libraryStyles`.
- `?window=ui-kit` is registered in `app-shell-windows.ts` / `router.ts`.

Drift found:

- `ui-multiselect` is missing from the UI kit despite the catalog rule.
- The catalog's `ui-multiselect` API row omits `name`, `disabled`,
  `allowCreate`, `currentValues`, and `clear()`.
- `docs/subsystems/ui.md` still names `ui-select`/`ui-multiselect`; change it
  with the code, not before.

The rest of `ui.md` (prompt-command and shell details) remains unverified;
leave the banner in place until a full page pass.

## Risks and open questions

1. **Multi default flips.** `ui-multiselect` currently defaults
   `allowCreate=true`; `ui-picker` defaults `create=false`. The four tag/
   keyword sites must opt in or users lose free-text entry.
2. **Event shape.** The plan keeps mode-specific `change` details. If a
   uniform `{ keys, options }` payload is preferred, decide before P2; it
   expands the migration to all 5 multi change handlers.
3. **Seed vs. controlled.** Full control would require every editor to write
   back `values` on change. Retain the seed model instead; `currentValues`
   remains the form-read contract.
4. **Native form participation.** `ui-picker` will still not be a
   form-associated custom element; `forms.ts` and the character-picker reset
   query stay the integration points.
5. **Out of scope.** `pick-panel`'s native sort `<select>` and the remaining
   native selects are separate catalogued decisions; the utility-CSS sweep is
   still its own PLAN.md item.

## Acceptance

- One picker element supports all four modes; `ui-select` and
  `ui-multiselect` no longer exist in source or docs.
- All 27 sites behave as before, including editable model input, connection
  actions, virtualized long lists, tag/keyword free text, filter chips, and
  `formList` reads.
- `ui-picker` appears in the catalog, decision table, and UI kit with
  keyboard/ARIA tests.
- WebUI tests, unused-export lint, and build pass.
