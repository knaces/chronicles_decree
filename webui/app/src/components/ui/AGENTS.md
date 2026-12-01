# UI kit tripwires

- Every component or helper module is `ui-<component>.ts`; `styles.ts` and `ui-kit.ts` are the only exceptions.
- Reuse the existing control before adding one; a new primitive needs two real consumers.
- Components own behavior; screens own state/layout. No local modal, listbox, tab, or palette.
- Compose `sharedStyles` + `uiStyles`; use `formStyles`/`libraryStyles` only for their legacy shapes.
- Tokens only: `--space-*`, `--radius*`, `--font-*`, semantic colors; no hardcoded palette.
- One picker (`ui-picker`), one dialog (`ui-dialog`/`prompt-dialog`), one popover (`ui-popover`), one tooltip (`ui-help`).
- Picker mechanics live in `ui-picker-state.ts`/`ui-picker-menu.ts`/`ui-picker-keys.ts`; `ui-picker.ts` stays the public element shell.
- One overlay/focus/positioning path; do not add a second clamp/flip implementation.
- Virtual row templates render inside `virtual-list`/`virtual-scroller`; style them with the documented row classes.
- Add a test and a `?window=ui-kit` example; regenerate `docs/generated/ui-components.md`.
