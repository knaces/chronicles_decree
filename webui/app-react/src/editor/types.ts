// Shared editor vocabulary (ui-editor-shell.md 4.1-4.4). Types only: no React,
// no DOM, no module state, no I/O. Every editor module imports these names from
// here so the shell, the action region, and the surface table cannot drift.

/** One action-region status. `invalid` keeps the dirty baseline and adds the
 * validation summary; it is never a fifth "saved" shape. */
export type SaveState =
  | "clean"
  | "dirty"
  | "saving"
  | "saved"
  | "error"
  | "conflict"
  | "invalid";

/** Which config domain a surface edits; drives the header badge and gates. */
export type EditorScope = "profile" | "chat" | "admin";

/** Where a surface is mounted. `rail` is deliberately absent (E-05): a 260px
 * rail is not an editor, and `defineSurface` rejects it at runtime. */
export type EditorHost = "page" | "window" | "popout" | "dialog";

/** The only three content widths (E-10). `bounds.ts` is the single place a
 * width is applied; pages declare one and never set `maxWidth`. */
export type EditorBound = "form" | "page" | "fill";
