// The live-tail wrapper (ui-chat-stream.md 5, 9 A2.2/A2.3). It is the only
// product importer of `windows/live-tail-border`; the wrapper adds no padding,
// margin, or height, so the ring rides the existing card box and the stream
// stays the only scroller.

import type { CSSProperties, ReactElement, ReactNode } from "react";
import { LiveTailBorder } from "../../windows/live-tail-border";
import type { StreamProgress } from "./types";

export interface LiveTailProps {
  state: "pending" | "streaming";
  progress: StreamProgress;
  children?: ReactNode;
}

const WRAP_STYLE: CSSProperties = { minWidth: 0 };

export function LiveTail({
  state,
  progress,
  children,
}: LiveTailProps): ReactElement {
  return (
    <div data-ui-surface="live-tail" data-ui-state={state} style={WRAP_STYLE}>
      <LiveTailBorder state={state} progress={progress}>
        {children}
      </LiveTailBorder>
    </div>
  );
}
