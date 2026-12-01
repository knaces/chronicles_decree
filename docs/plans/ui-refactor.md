# UI kit refactor

Owners: `webui/app/src/components/ui/`, `webui/app/src/components/`, `server/cmd/docsgen/uicatalog.go`.

## Goal

Make shared UI controls easy to find and reuse: one module naming contract, one generated catalog, one implementation per control, and no duplicated modal/listbox/tab behavior.

## Baseline

`webui/app/src/components/ui` is the shared kit. Every component or helper module is `ui-<component>.ts`; `styles.ts` (style layer) and `ui-kit.ts` (living reference) are the only exceptions. `server/cmd/docsgen` fails when a new module breaks the pattern. Domain folders keep their domain prefixes (`chat-*`, `settings-*`, `library/*`); a global `ui-` prefix is not part of this plan. Every catalog module has a test; every catalog element has a `?window=ui-kit` example, and `ui-kit.test.ts` fails when a catalog tag is missing.

Old module paths are forbidden. The naming map is:

| Former module | Current module |
|---|---|
| `combobox.ts` | `ui-combobox.ts` |
| `entity-avatar.ts` | `ui-entity-avatar.ts` |
| `image-gallery.ts` | `ui-image-gallery.ts` |
| `pick-panel.ts` | `ui-pick-panel.ts` |
| `rich-text.ts` | `ui-rich-text.ts` |
| `token-count.ts` | `ui-token-count.ts` |
| `virtual-list.ts` | `ui-virtual-list.ts` |
| `virtual-scroller.ts` | `ui-virtual-scroller.ts` |

Element tags remain unchanged in the current contract (`<entity-avatar>`, `<image-gallery>`, `<pick-panel>`, `<rich-text>`, `<token-count>`, `<virtual-list>`, `<virtual-scroller>`). The generated catalog maps each module to its tag.

One modal shell: `ui-dialog` owns the backdrop, focus trap, Escape handling, and focus restore; `prompt-dialog` is an imperative wrapper over it. The composer slash menu is a command autocomplete, not a picker: it reuses `ui-combobox` active-index movement while keeping its full-width, no-input panel.

## Current inventory

| Module | Kind | Element | Main consumers |
|---|---|---|---|
| `ui-combobox.ts` | helper | - | `ui-picker.ts` |
| `ui-entity-avatar.ts` | primitive | `entity-avatar` | `ui-pick-panel.ts`, `party-manager-views.ts` |
| `ui-image-gallery.ts` | composite | `image-gallery` | `character-editor.ts`, `universe-editor.ts` |
| `ui-pick-panel.ts` | composite | `pick-panel` | chat, library, and settings pickers |
| `ui-rich-text.ts` | primitive | `rich-text` | chat history, current turn, turn detail |
| `ui-token-count.ts` | primitive | `token-count` | character and lorebook editors |
| `ui-dialog.ts` | primitive | `ui-dialog` | overlays, guided forms, settings |
| `ui-field.ts` | primitive | `ui-field` | settings and library editors |
| `ui-help.ts` | primitive | `ui-help` | every screen with inline help |
| `ui-icon.ts` | primitive | `ui-icon` | buttons and status rows |
| `ui-picker-keys.ts` | helper | - | `ui-picker.ts` |
| `ui-picker-menu.ts` | helper | - | `ui-picker.ts` |
| `ui-picker-option.ts` | internal primitive | `ui-picker-option` | `ui-picker.ts` |
| `ui-picker-state.ts` | helper | - | `ui-picker.ts` |
| `ui-picker.ts` | composite | `ui-picker` | connections, models, tags, filters |
| `ui-popover.ts` | primitive | `ui-popover` | help and transient panels |
| `ui-slider.ts` | primitive | `ui-slider` | generation and compression settings |
| `ui-splitter.ts` | primitive | `ui-splitter` | pick panel and settings panes |
| `ui-stepper.ts` | primitive | `ui-stepper` | guided creation |
| `ui-tabs.ts` | primitive | `ui-tabs` | settings and library tabs |
| `ui-toggle.ts` | primitive | `ui-toggle` | settings rows |
| `ui-toggle-button.ts` | primitive | `ui-toggle-button` | compact mode switches |
| `ui-virtual-list.ts` | primitive | `virtual-list` | `ui-pick-panel.ts`, `party-manager.ts` |
| `ui-virtual-scroller.ts` | primitive | `virtual-scroller` | `chat-history.ts`, `history-browser.ts`, `ui-picker.ts` |

`styles.ts` and `ui-kit.ts` are infrastructure; they are not components.

## Picker decomposition

`ui-picker.ts` is the public `<ui-picker>` element shell: properties, events, mode shells, and live state. The mechanics live in three helpers.

- `ui-picker-state.ts` owns key identity, item normalization/dedupe, filtering/suggestions, value seeding, and empty-message selection.
- `ui-picker-menu.ts` owns menu measurement plus option/list/virtual-row rendering through `ui-picker-option` and `virtual-scroller`.
- `ui-picker-keys.ts` owns single/multi keyboard handling through `ui-combobox` movement and enabled-index rules.

Keep new picker behavior in the owning helper; do not fork filtering, geometry, or key movement into the element. `ui-picker.test.ts` stays the behavior contract and each helper has a focused test.

## Folder taxonomy

Some settings screens live under `webui/app/src/components/library/` (`settings-characters.ts`, `settings-universes.ts`, `settings-promptbook.ts`), and some library screens own settings-shaped state.

- Move screens to the folder that owns their routing and state; keep one direction of dependency.
- Standardize domain prefixes only where the folder does not already group the file.
- Acceptance: a new contributor can find a screen from its route name without searching two folders; no import cycles.

## Panel state ownership

Close lead R-216 in [ui-work.md](ui-work.md).

- Inspect `webui/app/src/state/store.ts` and the panel components before moving state.
- Keep one state authority: store-owned state for shared/session data, component-local state for transient view state.
- Acceptance: every panel has a named state owner; cross-window sync still uses the existing `BroadcastChannel` and id re-read path.

## Verification

- `cmd /c npm run build` from `webui/`.
- `cmd /c npm test` from `webui/`.
- `scripts/docs.ps1 -Check` from the repository root.
- `git grep` for old module paths returns no hits.

## Open questions

- Element tags: keep the semantic tags or rename them to `ui-*` in a dedicated pass. A tag pass touches every template, test query, and CSS selector; do it separately from module renaming.
- Class names: `UIPicker`, `UIPickerOption`, `UISplitter`, and `UITabs` use a different capitalization than `UiDialog`, `UiField`, and `UiPopover`. Normalize only if it is worth the churn.
- `prompt-dialog`: keep it as an overlay singleton or fold its chrome into `ui-dialog`. The imperative API should stay stable either way.
