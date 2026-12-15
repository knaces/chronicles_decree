// Reasoning preview (ui-chat-stream.md 8, 9 A2.1). Collapsed is a two-line
// clamp; expanded is the full text. Neither state introduces an inner scroller:
// the card grows and the stream remains the only scroller (spec 1.3 rule 5).

import { useId } from "react";
import type { CSSProperties, ReactElement } from "react";

export interface ReasoningBlockProps {
  text: string;
  expanded: boolean;
  onToggle(): void;
}

const ROOT_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--ui-space-1)",
  minWidth: 0,
  fontFamily: "var(--ui-font)",
  fontSize: "var(--ui-font-body)",
  color: "var(--ui-muted)",
};

const EXPANDED_BODY_STYLE: CSSProperties = {
  minWidth: 0,
  whiteSpace: "pre-wrap",
};

const COLLAPSED_BODY_STYLE: CSSProperties = {
  display: "-webkit-box",
  minWidth: 0,
  whiteSpace: "pre-wrap",
  WebkitBoxOrient: "vertical",
  WebkitLineClamp: 2,
  lineClamp: 2,
};

const TOGGLE_STYLE: CSSProperties = {
  alignSelf: "flex-start",
  padding: 0,
  border: "none",
  background: "transparent",
  color: "var(--ui-accent)",
  fontFamily: "var(--ui-font)",
  fontSize: "var(--ui-font-label)",
  cursor: "pointer",
};

export function ReasoningBlock({
  text,
  expanded,
  onToggle,
}: ReasoningBlockProps): ReactElement {
  // `useId` yields `:r0:`; the colons are stripped so the id is selector-safe.
  const bodyId = `reasoning-${useId().replace(/:/g, "")}`;
  return (
    <div data-reasoning-block style={ROOT_STYLE}>
      <div
        id={bodyId}
        data-reasoning-body={expanded ? "expanded" : "collapsed"}
        style={expanded ? EXPANDED_BODY_STYLE : COLLAPSED_BODY_STYLE}
      >
        {text}
      </div>
      <button
        type="button"
        data-reasoning-toggle
        aria-expanded={expanded}
        aria-controls={bodyId}
        onClick={onToggle}
        style={TOGGLE_STYLE}
      >
        {expanded ? "Hide reasoning" : "Show reasoning"}
      </button>
    </div>
  );
}
