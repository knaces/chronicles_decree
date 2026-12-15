// Composer key bindings (ui-composer-jobs.md C-3, P2-14, spec 4.8).
// One `KeyBinding[]` for the shell's single registry: `Ctrl/Cmd+Enter` commits
// on any pointer and is explicitly allowed in an editable target. Enter and
// the slash-menu keys are handled by the textarea itself (they are not
// document shortcuts), so no second document listener exists.
//
// A dialog or lightbox owns focus: no shortcut fires while one is on top.

import type { KeyBinding } from "../../shell/key-scope";
import { overlayStack } from "../../shell/overlay-stack";

export function dialogOwnsFocus(): boolean {
  const top = overlayStack.top();
  return top?.kind === "dialog" || top?.kind === "lightbox";
}

export function composerBindings(commit: () => void): KeyBinding[] {
  return [
    {
      id: "composer.commit",
      label: "Send message",
      group: "Composer",
      // `ctrl` matches Ctrl or Cmd with no Shift/Alt (key-scope.ts).
      chord: { key: "Enter", ctrl: true },
      allowInEditable: true,
      when: () => !dialogOwnsFocus(),
      run: (event) => {
        event.preventDefault();
        commit();
      },
    },
  ];
}
