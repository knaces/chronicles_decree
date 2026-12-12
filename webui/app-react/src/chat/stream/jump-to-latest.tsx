// Jump-to-latest pill (ui-chat-stream.md 6.1, 6.2). Absolutely positioned
// above the composer, outside the content flow; it renders nothing when hidden
// so it never intercepts a pointer unless it is visible.

import type { CSSProperties, ReactElement } from "react";
import { IconArrowDown } from "@tabler/icons-react";

export interface JumpToLatestProps {
  visible: boolean;
  onClick(): void;
}

const PILL_STYLE: CSSProperties = {
  position: "absolute",
  bottom: 8,
  right: 12,
  height: 32,
  minWidth: 32,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: "0 10px",
  border: "none",
  borderRadius: "var(--ui-radius-md)",
  background: "var(--ui-accent)",
  color: "var(--ui-bg)",
  cursor: "pointer",
  pointerEvents: "auto",
  zIndex: 1,
};

export function JumpToLatest({
  visible,
  onClick,
}: JumpToLatestProps): ReactElement | null {
  if (!visible) return null;
  return (
    <button
      type="button"
      data-stream-jump
      aria-label="Jump to latest"
      onClick={onClick}
      style={PILL_STYLE}
    >
      <IconArrowDown size={16} aria-hidden />
    </button>
  );
}
