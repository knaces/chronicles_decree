// Job shortcuts (ui-composer-jobs.md C-15, P2-14). `KeyBinding[]` only: the
// one document listener lives in `shell/key-scope.ts` and the shell composes
// this array with `shellBindings`/`composerBindings`. No `KeyScope` here.

import type { KeyBinding } from "../shell/key-scope";

/** `Ctrl/Cmd+J` toggles this window's dock (one dock per focused document). */
export function jobBindings(onToggleDock: () => void): KeyBinding[] {
  return [
    {
      id: "jobs.toggleDock",
      label: "Toggle job dock",
      group: "Jobs",
      chord: { key: "j", ctrl: true },
      allowInEditable: true,
      run: (event) => {
        // Chrome's default Ctrl+J opens Downloads; the dock owns the chord.
        event.preventDefault();
        onToggleDock();
      },
    },
  ];
}
