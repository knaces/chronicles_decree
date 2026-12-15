// Chat stream shortcuts (ui-chat-stream.md, ui-foundation.md 13.3 D-14).
// `KeyBinding[]` only: the one document listener lives in `shell/key-scope.ts`
// and this module never mounts a second `KeyScope`.
//
// These ride the `surface` scope, so a mounted stream outranks a shell chord on
// the same keys while every global chord (Ctrl+K, Ctrl+B) still works. A dialog
// or lightbox on top owns focus (`dialogOwnsFocus`), so Alt+Arrow never moves a
// stream behind a sheet.

import type { KeyBinding } from "../../shell/key-scope";
import { dialogOwnsFocus } from "../composer/composer-bindings";

export interface StreamBindingActions {
  previousTurn(): void;
  nextTurn(): void;
  latest(): void;
  variant(direction: -1 | 1): void;
}

export function streamBindings(actions: StreamBindingActions): KeyBinding[] {
  const when = (): boolean => !dialogOwnsFocus();
  return [
    {
      id: "chat.stream.previousTurn",
      label: "Previous turn",
      group: "Chat",
      scope: "surface",
      chord: { key: "ArrowUp", alt: true },
      when,
      run: (event) => {
        // Alt+Arrow is the browser's scroll gesture; the stream owns it here.
        event.preventDefault();
        actions.previousTurn();
      },
    },
    {
      id: "chat.stream.nextTurn",
      label: "Next turn",
      group: "Chat",
      scope: "surface",
      chord: { key: "ArrowDown", alt: true },
      when,
      run: (event) => {
        event.preventDefault();
        actions.nextTurn();
      },
    },
    {
      id: "chat.stream.latest",
      label: "Jump to latest",
      group: "Chat",
      scope: "surface",
      chord: { key: "End", alt: true },
      when,
      run: (event) => {
        event.preventDefault();
        actions.latest();
      },
    },
    {
      id: "chat.stream.previousVariant",
      label: "Previous variant",
      group: "Chat",
      scope: "surface",
      chord: { key: "ArrowLeft", alt: true },
      when,
      run: (event) => {
        // Alt+Left is the browser's Back gesture in Chrome, Edge, and Firefox.
        event.preventDefault();
        actions.variant(-1);
      },
    },
    {
      id: "chat.stream.nextVariant",
      label: "Next variant",
      group: "Chat",
      scope: "surface",
      chord: { key: "ArrowRight", alt: true },
      when,
      run: (event) => {
        event.preventDefault();
        actions.variant(1);
      },
    },
  ];
}
