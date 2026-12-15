// Skip links (ui-foundation.md F-21, P5 Phase 6). The chat route mounts two
// focus-revealed anchors before the shell's header, so a keyboard or screen
// reader user reaches the stream and the composer without tabbing through the
// toolbar, both rails, and every message action first.
//
// Load-bearing rules:
// - The anchors are the first tab stops of the page and are otherwise visually
//   hidden (design/app.css `[data-ui-skip-link]`); the reveal is CSS, never an
//   inline style, so it survives theming.
// - `preventDefault` keeps the hash jump out of history; focus on the target is
//   the action, and the browser scrolls the focused element into view.
// - The targets own their `tabIndex={-1}` (the stream viewport) or are natively
//   editable (the composer textarea); this module only focuses what exists.

import type { ReactElement } from "react";

export interface SkipTarget {
  id: string;
  label: string;
}

/** In tab order: the stream first, then the composer. */
export const SKIP_TARGETS: readonly SkipTarget[] = [
  { id: "chat-stream", label: "Skip to chat stream" },
  { id: "composer", label: "Skip to composer" },
];

function focusTarget(id: string): void {
  const target = document.getElementById(id);
  if (target) target.focus();
}

export function SkipLinks(): ReactElement {
  return (
    <div data-ui-skip-links>
      {SKIP_TARGETS.map((target) => (
        <a
          key={target.id}
          href={`#${target.id}`}
          data-ui-skip-link={target.id}
          onClick={(event) => {
            event.preventDefault();
            focusTarget(target.id);
          }}
        >
          {target.label}
        </a>
      ))}
    </div>
  );
}
