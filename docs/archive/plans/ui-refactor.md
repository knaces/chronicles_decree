# UI kit refactor

Closed 2026-12-01: R-216 P1-P3 landed; durable owners are documented in [ui.md](../../subsystems/ui.md).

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

## Panel state ownership

R-216 verified 2026-12-01. Close the lead in [ui-work.md](ui-work.md).

Decision: `state/store.ts` owns live chat/session data, `state/chat-sync.ts` owns the active chat's history and current-turn view, `state/rails.ts` owns rail visibility, and `state/layout.ts` owns workspace rail/prompt sizes. Component-local state is only drafts, tab selection, open menus, scroll position, queries, filters, selection, and per-screen list caches that no other surface reads.

| Panel group | Shared/live owner | Component-local state |
|---|---|---|
| App shell and overlay host | `router.ts` route, `state/store.ts`, `state/rails.ts` | `_overlay`, defaults-picker mode, auth gate, fault banner |
| Chat explorer | `state/connections.ts`; chats/universes/promptbook list caches are screen-local | selected universe/scenario, name, connection, prompt filter, selected prompts |
| Chat workspace | `state/rails.ts` visibility, `state/layout.ts` sizes | drawer swipe origin |
| Chat history and tail | `state/store.ts` turns/images/generation, `state/chat-sync.ts` history, `state/layout.ts` image-row collapse | scroll position, variant picks, image inspector target |
| Current turn | `state/chat-sync.ts` slots and anchor | inline edit draft, busy, local error |
| Chat search | none | open, query, hits, loading, error, searched |
| Media rail | `state/store.ts` images, `state/layout.ts` image-row collapse | expanded/collapsed props from the shell |
| Activity and connection | `state/store.ts` chat info/jobs/queue, `state/connections.ts` list, `state/queue.ts` queue | selected connection ids projected from `chatInfo` |
| Party manager | `state/store.ts` roster/settings/jobs | tab, trigger draft, settings draft, read anchor |
| Prompt bar | `state/store.ts` generation, `state/composer.ts` preference | text, busy, suggestions, help open |
| Chat settings and General tab | `state/store.ts` `chatInfo` (after migration), `state/connections.ts` | tab, editable server-field drafts |
| Chat Images tab | `state/store.ts` `chatInfo` image layer and `state/effective.ts` profile layer | sparse override draft, busy, error |
| Chat History tab | `state/store.ts` `chatInfo` history layer | sparse override draft, busy, error |
| Chat Regex tab | `state/store.ts` `chatInfo` disabled ids, profile/universe rules | disabled-id draft, busy, error |
| Chat lorebook and starred | server books/entries and favorites are screen-local; `state/changes.ts` invalidates | selected book/entry, drafts, widths, collapsed/advanced rows |
| History browser | REST turns/search are screen-local | scope, role/member/origin filters, query, hits, focus |
| Context inspector | `state/store.ts` context/chatInfo, `state/compressor.ts` | tab, draft overrides, busy/error |
| Turn detail and image inspector | REST turn/image props | tab, draft settings, busy/error |
| Library screens | REST lists are screen-local; `state/changes.ts` invalidates | selection, editor draft, guided-open, visible count |
| Settings screen and tabs | preference stores (`state/ui.ts`, `state/layout.ts`, `state/history.ts`, `state/debug.ts`, ...) | active tab/pane, per-tab drafts |
| Debug window and admin users | `state/debug.ts`, REST debug/users data | active tab, form fields, list cache |
| Dialogs, toast, pickers | none | open/value/focus state owned by the control |

Changes:

1. Add `setLayout(patch)` to `state/layout.ts` for an apply-and-mirror update that emits without writing the profile. Keep `saveLayout(patch)` as the debounced profile write.
2. Remove `_partyWidth`, `_activityWidth`, and `_promptHeight` as authorities from `chat-workspace.ts`. Subscribe to `state/layout.ts`, render from that snapshot, call `setLayout` on resize, and debounce `saveLayout`; keep the splitter controlled by `layout`.
3. Make `state/store.ts` `refreshChatSettings()` return the loaded `ChatInfo` and remain the only chat-session read path for panels.
4. Replace `api.chats.get` in `chat-settings.ts`, `chat-history-panel.ts`, `chat-images-panel.ts`, and `chat-connection.ts` with `store.chatInfo` (or `store.refreshChatSettings()` when absent). Keep their editable drafts local; writes still call `api.chats.updateSettings` and `store.setChatInfo`.
5. Add a store subscription to the three chat-scope tab panels so a same-window `store.setChatInfo` updates their inherited layers without a new request; `ChatScopeElement` continues to own remote-change reloads.
6. Do not move tab selection, search/history filters, library list caches, or selection into stores; they stay component-local and are named in the table above.
7. Document the final owners in `docs/subsystems/ui.md` and add the `state/layout.ts` and `state/rails.ts` rows to its Ownership table.

Tests:

- `layout.test.ts`: `setLayout` emits and mirrors without calling `saveUserConfig`; `saveLayout` still writes.
- Chat panel tests: hydrate from a mock `store.chatInfo`, assert no `api.chats.get`, and assert a `store.setChatInfo` update repaints inherited values while a dirty draft survives.
- Add a `chat-workspace` test that resizing emits a layout update and persists only after the debounce.

Acceptance: every panel has one named owner for live data and one named owner for transient state; no panel re-fetches `ChatInfo` outside `state/store.ts`; cross-window sync still uses `state/changes.ts` plus the `BroadcastChannel` and id re-read path.

## Execution phases

| Phase | Scope | Gate |
|---|---|---|
| P1 | Add `setLayout`; make `chat-workspace` read and write the layout store; remove its width/height authorities | `layout.test.ts`, new `chat-workspace` test |
| P2 | Hydrate `chat-settings`, `chat-history-panel`, `chat-images-panel`, and `chat-connection` from `store.chatInfo`; remove panel `api.chats.get` calls | panel tests, `store.test.ts` |
| P3 | Update `docs/subsystems/ui.md` ownership rows, close `ui-work.md`, append changelog, run full verification | `npm test`, `npm run build`, `docs.ps1 -Check`, old-path grep |

## Verification

- `cmd /c npm run build` from `webui/`.
- `cmd /c npm test` from `webui/`.
- `scripts/docs.ps1 -Check` from the repository root.
- `git grep` for old module paths returns no hits.

## Open questions

- Element tags: keep the semantic tags or rename them to `ui-*` in a dedicated pass. A tag pass touches every template, test query, and CSS selector; do it separately from module renaming.
- Class names: `UIPicker`, `UIPickerOption`, `UISplitter`, and `UITabs` use a different capitalization than `UiDialog`, `UiField`, and `UiPopover`. Normalize only if it is worth the churn.
- `prompt-dialog`: keep it as an overlay singleton or fold its chrome into `ui-dialog`. The imperative API should stay stable either way.
