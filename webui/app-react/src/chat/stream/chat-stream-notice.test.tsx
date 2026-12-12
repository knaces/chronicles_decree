// @vitest-environment happy-dom
// The `onNotice` seam (ui-chat-stream.md 9 A2.1): the option exists on
// `StreamScrollOptions` but A1 dropped it, so it is asserted at the boundary
// where `ChatStream` calls the scroll controller.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => {
  const noop = () => {};
  return {
    options: null as Record<string, unknown> | null,
    stub: {
      scrollRef: { current: null },
      isPinned: true,
      highlightTurnKey: null,
      scrollToLatest: noop,
      send: noop,
      preserveOnSelection: noop,
      handleGrowth: noop,
      handleShrink: noop,
      scrollToTurn: noop,
      capturePrependAnchor: () => null,
      restorePrependAnchor: () => "missing",
      scrollHandlers: {
        onScroll: noop,
        onWheelCapture: noop,
        onTouchStartCapture: noop,
        onKeyDownCapture: noop,
      },
    },
  };
});

vi.mock("./use-stream-scroll", () => ({
  useStreamScroll: (options: Record<string, unknown>) => {
    state.options = options;
    return state.stub;
  },
}));

import { ChatStream } from "./chat-stream";
import { projectStream } from "./project-stream";
import { sealedTurns } from "../../test/stream-fixtures";

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function mount(element: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(element);
  });
  return {
    container,
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function liveModel(): ReturnType<typeof projectStream> {
  const base = sealedTurns(1);
  return projectStream({
    rows: base.rows,
    annotation: base.annotation,
    anchorId: base.anchorId,
    structureRev: 0,
  });
}

describe("ChatStream onNotice forwarding", () => {
  it("forwards onNotice verbatim to the scroll controller", async () => {
    const onNotice = vi.fn();
    const view = await mount(<ChatStream model={liveModel()} onNotice={onNotice} />);
    try {
      expect(state.options?.onNotice).toBe(onNotice);
      expect(state.options?.pendingTurns).toBe(0);
    } finally {
      await view.unmount();
    }
  });

  it("leaves onNotice unset when the host passes none", async () => {
    const view = await mount(<ChatStream model={liveModel()} />);
    try {
      expect(state.options?.onNotice).toBeUndefined();
    } finally {
      await view.unmount();
    }
  });
});
