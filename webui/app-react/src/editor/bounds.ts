// Content bounds (ui-editor-shell.md 4.3, E-10). This is the only module that
// turns a bound into a width. A page declares `form | page | fill` and the
// shell applies it; no page module may set `maxWidth` itself.
//
// `EDITOR_CSS` is injected once per document (`p4a-editor-css`) and owns the
// gutter (24px at a >= 760px container, 16px below), the 64ch prose measure,
// the 56/48 header, the 40px section strip, the footer strip, and the < 560px
// collapse of the destructive action and the secondary command slot into their
// overflow menus. The container is `data-ui-editor-root`, so a window or popout
// switches at the same width as a page.

import type { CSSProperties } from "react";
import type { EditorBound } from "./types";

export const EDITOR_CSS_ID = "p4a-editor-css";

/** px limit per bound; `null` fills the container. */
export const BOUND_LIMITS = {
  form: 760,
  page: 960,
  fill: null,
} as const satisfies Record<EditorBound, number | null>;

const BOUND_VALUES: readonly EditorBound[] = ["form", "page", "fill"];

export function isEditorBound(value: unknown): value is EditorBound {
  return typeof value === "string" && (BOUND_VALUES as readonly string[]).includes(value);
}

/** The centered, clamped content box for one bound. */
export function boundStyle(bound: EditorBound): CSSProperties {
  const limit = BOUND_LIMITS[bound];
  return {
    width: "100%",
    maxWidth: limit === null ? "100%" : `${limit}px`,
    marginInline: "auto",
  };
}

/** Bound attribute plus style, spread onto the shell's inner content div. */
export function boundProps(bound: EditorBound): {
  "data-ui-bound": EditorBound;
  style: CSSProperties;
} {
  return { "data-ui-bound": bound, style: boundStyle(bound) };
}

export const EDITOR_CSS = `[data-ui-editor-root] {
  container-name: editor;
  container-type: inline-size;
}

[data-ui-editor-header] {
  display: flex;
  align-items: center;
  gap: var(--ui-space-2);
  min-width: 0;
  height: 56px;
  padding-inline: var(--ui-space-4);
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-panel);
}

[data-ui-editor-root][data-ui-editor-width="compact"] [data-ui-editor-header] {
  height: 48px;
}

[data-ui-editor-tabs] {
  height: 40px;
  min-width: 0;
  padding-inline: var(--ui-space-3);
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-panel);
}

[data-ui-editor-nav] {
  min-height: 0;
  border-inline-end: 1px solid var(--ui-border);
}

[data-ui-editor-content] {
  padding-inline: 16px;
  padding-block: var(--ui-space-4);
}

[data-ui-editor-root] [data-ui-prose] {
  max-width: 64ch;
}

[data-ui-action-region] {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  min-width: 0;
  padding: var(--ui-space-2) var(--ui-space-4);
  border-top: 1px solid var(--ui-border);
  background: var(--ui-panel);
}

[data-ui-editor-compact-destructive] {
  display: none;
}

[data-ui-action-secondary-overflow] {
  display: none;
}

@container editor (min-width: 760px) {
  [data-ui-editor-content] {
    padding-inline: 24px;
  }
}

@container editor (max-width: 559px) {
  [data-ui-editor-root][data-ui-editor-compact-actions="true"] [data-ui-editor-compact-destructive] {
    display: inline-flex;
  }

  [data-ui-editor-root][data-ui-editor-compact-actions="true"] [data-ui-action-destructive] {
    display: none;
  }

  [data-ui-action-secondary] {
    display: none;
  }

  [data-ui-action-secondary-overflow] {
    display: inline-flex;
  }
}
`;

/** Idempotent by element id: a second call is a no-op. */
export function ensureEditorStyles(doc: Document = document): void {
  if (doc.getElementById(EDITOR_CSS_ID)) return;
  const style = doc.createElement("style");
  style.id = EDITOR_CSS_ID;
  style.textContent = EDITOR_CSS;
  doc.head.appendChild(style);
}
