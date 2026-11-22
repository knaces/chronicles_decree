# Refactor track (post-foundation)

Status: R1 (command bus + shortcuts), R2 (component directories), and R3
(design tokens) landed 2026-11-22; R4 (listener consistency) audited and closed
with no code change. Foundation hardening (FR-00..FR-26) and the D-105 storage
migration are complete; these were the remaining structure/mechanism refactors
from `foundation-replan.md` section B.

## Current audit

Already landed from the replan's B list:

- B1/B2: shared override shell (`override-views`/`override-domains`) and the
  `SparseOverrides` controller are used by history, images, and compression.
- B3: one `errorMessage` helper in `api/errors.ts`.
- B4: `WINDOW_KINDS` drives the union and `kindOf`; `ShellWindow` is gone.
- B5: shared connection capability predicates/options and the connection
  selectors.
- B6: one `/defaults` cache (`state/defaults.ts`).
- B7: `route[T]` covers the simple CRUD writes; job starts stay explicit by
  design.
- B8/B9: path/root-containment helpers, the storage/chat/party/universe splits,
  and the pure row/box builders landed.
- B11: the dead module (`state/generations.ts`), duplicate download helper, and
  listed dead exports are removed; the stale test import was renamed.

Still open:

| ID | Item | Why it matters |
|---|---|---|
| D-026 | App-wide command bus + keyboard shortcuts | Menus, keyboard, and future command surfaces need one typed action path; otherwise every new shortcut re-implements a menu event |
| D-012 | Physical component directories | Ownership is stable now; a moves-only layout pass makes the ~100 flat components navigable. Last, per the replan |
| B10 | Design-token bypass in older screens | Screens that hardcode `.hint`/11px ignore Appearance settings |
| B12 | Immediate-fire listener inconsistency | Pop-out windows rely on the shared-change modules firing on subscribe; only fix when a module is touched |

## R1. App command bus + keyboard shortcuts (D-026) - landed 2026-11-22

Extend the existing menu model instead of adding a second action system:

- `state/command-bus.ts` owns the `MenuCommand` union, handler registration,
  and `runCommand`. `components/menu/types.ts` re-exports the type; menu
  builders are unchanged.
- `dispatchMenuCommand` tries the bus first, then falls back to the existing
  bubbling events. Tests and child windows without a handler keep the event
  path.
- The master `app-shell` registers the one handler: library/settings/users/
  chat settings/lorebooks/context/debug/close-chat/party/activity/compressor.
- `state/shortcuts.ts` maps canonical combos to the same commands. Initial set:
  `Ctrl/Cmd+,` settings, `Ctrl/Cmd+Shift+L` chat lorebooks, `Ctrl/Cmd+Shift+X`
  context. Chat-scoped shortcuts are ignored on landing; plain/Alt combos are
  ignored while typing.
- `command-help` lists the registry (`APP_SHORTCUTS`) alongside prompt commands
  and macros, so help cannot drift.

Gate: command-bus/shortcut unit tests, menu dispatch tests unchanged, WebUI
lint/test/build, `scripts/check`.

## R2. Component directory layout (D-012) - landed 2026-11-22

Grouped the flat `components/` tree by owner without behavior edits:

```text
components/
  chat/        chat workspace, history, last-reply, prompt bar, turn view,
               party manager, media rail, generation queue, status bar
  settings/    settings screen/tabs, profile, appearance, connections,
               images, history, compression, regex, quick replies, shared,
               backup, debug, account, system
  library/     library shell, promptbook/universes/characters, editors,
               pick panels, image gallery, defaults picker
  menu/        existing app-menu subsystem
  overlays/    app-overlays, dialogs, child-window content, command help
  ui/          styles, primitives (ui-select/multiselect/splitter/toggle/
               popover/help/tabs, virtual list/scroller, combobox, token-count)
```

Rules: moves + import rewrites only; no element/state moves that change
ownership; `scripts/check` after the pass. The family moves landed in one
commit because the import rewrite (including test `vi.mock` paths) is global -
splitting by family would leave the tree uncompilable between commits. Keep
`components/` root only for `app-shell.ts`, `app-shell-windows.ts`, and the PWA
manifest test.

## R3. Design-token pass (B10) - landed 2026-11-22

Promoted `.hint`, `.badge`, `.row`, `.actions`, and control text sizes to
`uiStyles`/tokens one screen family at a time; local copies were deleted only
after every user in that family moved. Verified Appearance font/density changes
reach the migrated screens.

Landed:
- `uiStyles` owns `.actions` (the previous `.actions-bar` stays as an alias and
  both share the narrow-screen rules).
- Settings family: `debug-image-lab`, `payload-preview`, `settings-about`,
  `settings-account`, `settings-appearance`, `settings-backup`,
  `settings-connections`, `settings-debug`, `settings-generation`,
  `settings-profile`, `settings-scroll`, `settings-shared`, `settings-system`,
  `settings-users`, plus the shared `override-views` shell used by
  history/images/compression.
- Chat family: `chat-explorer`, `chat-lorebook`, `chat-options-editor`,
  `chat-settings`, `context-inspector`, `image-inspector`,
  `party-settings-form`, and `party-trigger-modal`.
- Library family: `defaults-picker`, `settings-promptbook`,
  `settings-universes`, and the universe lorebook tab.
- Overlays: `login-screen`, `command-help`, `connection-guide`, and
  `prompt-dialog`.
- Deliberate deviations kept (they are not duplicates): accent/risk/type
  badges, the connections 2 px nav row, compact inline-edit/party-manager
  rows, the trigger modal's single-line hint, library/list row templates
  rendered inside `virtual-list`/`ui-select-option`, `chat-menu`'s header
  action cluster, the image-gallery upload row, and label-sized hints
  (defaults-picker, turn-detail).
- Verified live: document-level `--ui-font-hint` reaches migrated hints, and
  the shared row/actions render token gaps with wrapping.

## R4. Listener consistency (B12) - closed 2026-11-22 (no code change)

When a state module is next touched, align its subscribe behavior
(immediate-fire where pop-outs rely on it) and use the existing shared broadcast
channel rather than opening a new one. No project-wide signal migration.

Audit result: the data bus landed by D-095 is the one cross-window channel
(`state/sync.ts`), `publishChange`/`subscribeChange` cover the data domains, and
the shared caches (`quick-replies`, `connections`, `profile`) already fire
immediately on subscribe so a popped-out window paints without a change event.
The only other `BroadcastChannel` instances are the debug relays in
`state/capture.ts` and `state/log.ts`, which are intentional. Future state
modules follow the same pattern; no signal migration is scheduled.

## Sequencing

1. R1 command bus + shortcuts (this packet).
2. R2 directories, one family per commit.
3. R3 tokens (screen families, highest-visibility first) - landed.
4. R4 audit - closed; future modules follow the shared bus.
