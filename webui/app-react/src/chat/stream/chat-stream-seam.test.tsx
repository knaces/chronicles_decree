// @vitest-environment happy-dom
// Additive ChatStream seam (ui-chat-stream.md 9 A2.1): `renderTurn` replaces
// only the inner turn body, the A1 wrapper and hooks are unchanged, per-turn
// placeholders never render twice, and `onGrowth` keeps one identity.

import { act } from "react";
import type { ReactElement, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { ChatStream } from "./chat-stream";
import type { StreamTurnContext } from "./chat-stream";
import { projectStream } from "./project-stream";
import type { Placeholder, TurnItem } from "./types";
import { createFixtureModel, makeTurn, sealedTurns } from "../../test/stream-fixtures";

interface Mounted {
  container: HTMLDivElement;
  render(next: ReactElement): Promise<void>;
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
    async render(next) {
      await act(async () => {
        root.render(next);
      });
    },
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

interface Seen {
  item: TurnItem;
  ctx: StreamTurnContext;
}

function recordingBody(): {
  calls: Seen[];
  renderTurn: (item: TurnItem, ctx: StreamTurnContext) => ReactNode;
} {
  const calls: Seen[] = [];
  const renderTurn = (item: TurnItem, ctx: StreamTurnContext): ReactNode => {
    calls.push({ item, ctx });
    return (
      <div
        data-turn-body={item.key}
        data-turn-live={ctx.isLive ? "true" : "false"}
        data-turn-highlight={ctx.highlight ? "true" : "false"}
        data-turn-placeholders={ctx.placeholders.length}
        data-turn-preserve={typeof ctx.onPreserveSelection}
      />
    );
  };
  return { calls, renderTurn };
}

describe("ChatStream renderTurn seam", () => {
  it("replaces the inner body and keeps the A1 wrapper", async () => {
    const base = sealedTurns(2);
    const fixture = createFixtureModel(base.rows, {
      annotation: base.annotation,
      anchorId: base.anchorId,
    });
    const body = recordingBody();
    const view = await mount(
      <ChatStream model={fixture.snapshot()} renderTurn={body.renderTurn} />,
    );
    try {
      // The default row shell never renders in this path.
      expect(view.container.querySelector("[data-stream-row]")).toBeNull();
      expect(
        view.container.querySelectorAll("[data-turn-body]").length,
      ).toBe(fixture.snapshot().items.length);

      const boundary = view.container.querySelector(
        `[data-stream-boundary="turn:${base.anchorId}"]`,
      );
      expect(boundary).not.toBeNull();
      expect(boundary?.querySelector("[data-turn-body]")).not.toBeNull();

      const live = view.container.querySelector(
        `[data-turn-body="turn:${base.anchorId}"]`,
      );
      expect(live?.getAttribute("data-turn-live")).toBe("true");

      const sealed = view.container.querySelector('[data-turn-body="turn:1"]');
      expect(sealed?.getAttribute("data-turn-live")).toBe("false");
      expect(sealed?.getAttribute("data-turn-highlight")).toBe("false");
    } finally {
      await view.unmount();
    }
  });

  it("hands each turn only its own placeholders and never double renders", async () => {
    const base = sealedTurns(2);
    const live: Placeholder = {
      stage: "party",
      member: 1,
      afterRowId: base.anchorId,
      reservedPosition: 9000,
    };
    const sealed: Placeholder = {
      stage: "primary",
      member: null,
      afterRowId: 2,
      reservedPosition: 5,
    };
    const fixture = createFixtureModel(base.rows, {
      annotation: base.annotation,
      anchorId: base.anchorId,
      placeholders: [live, sealed],
    });
    const body = recordingBody();
    const view = await mount(
      <ChatStream model={fixture.snapshot()} renderTurn={body.renderTurn} />,
    );
    try {
      expect(view.container.querySelector("[data-stream-placeholder]")).toBeNull();

      const liveCtx = body.calls.find(
        (call) => call.item.key === `turn:${base.anchorId}`,
      )?.ctx;
      expect(liveCtx?.placeholders).toEqual([live]);

      const sealedCtx = body.calls.find((call) => call.item.key === "turn:1")?.ctx;
      expect(sealedCtx?.placeholders).toEqual([sealed]);

      const untouched = body.calls.find((call) => call.item.key === "turn:3")?.ctx;
      expect(untouched?.placeholders).toEqual([]);
    } finally {
      await view.unmount();
    }
  });

  it("keeps the greeting hook and marks no boundary for a sealed greeting", async () => {
    const rows = [
      makeTurn({
        id: 1,
        role: "assistant",
        text: "hello",
        meta: { slot: "greeting", owner_kind: "greeting", system: true },
      }),
      makeTurn({ id: 2, role: "user", text: "hi", meta: { owner_kind: "user" } }),
      makeTurn({ id: 3, role: "assistant", text: "yo", meta: { slot: "main" } }),
    ];
    const model = projectStream({
      rows,
      annotation: null,
      anchorId: null,
      structureRev: 0,
    });
    const body = recordingBody();
    const view = await mount(<ChatStream model={model} renderTurn={body.renderTurn} />);
    try {
      const greeting = view.container.querySelector(
        '[data-stream-greeting="turn:1"]',
      );
      expect(greeting).not.toBeNull();
      expect(greeting?.querySelector("[data-turn-body]")).not.toBeNull();
      expect(view.container.querySelector("[data-stream-boundary]")).toBeNull();

      const greetingCtx = body.calls.find((call) => call.item.key === "turn:1")?.ctx;
      expect(greetingCtx?.isLive).toBe(false);
    } finally {
      await view.unmount();
    }
  });

  it("keeps the virtualized positioning and hot region around a host body", async () => {
    const base = sealedTurns(61);
    const fixture = createFixtureModel(base.rows, {
      annotation: base.annotation,
      anchorId: base.anchorId,
    });
    const body = recordingBody();
    const view = await mount(
      <ChatStream model={fixture.snapshot()} renderTurn={body.renderTurn} />,
    );
    try {
      expect(view.container.querySelector("[data-stream-virtualized]")).not.toBeNull();
      const boundary = view.container.querySelector(
        `[data-stream-boundary="turn:${base.anchorId}"]`,
      );
      expect(boundary?.querySelector("[data-turn-body]")).not.toBeNull();
      expect(
        view.container.querySelector('[data-stream-hot] [data-stream-row]'),
      ).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("gives onGrowth and onPreserveSelection one identity and callable hooks", async () => {
    const base = sealedTurns(1);
    const fixture = createFixtureModel(base.rows, {
      annotation: base.annotation,
      anchorId: base.anchorId,
    });
    const body = recordingBody();
    const view = await mount(
      <ChatStream model={fixture.snapshot()} renderTurn={body.renderTurn} />,
    );
    try {
      await view.render(
        <ChatStream model={fixture.snapshot()} renderTurn={body.renderTurn} />,
      );

      const live = body.calls.filter(
        (call) => call.item.key === `turn:${base.anchorId}`,
      );
      expect(live.length).toBeGreaterThanOrEqual(2);
      const first = live[0].ctx.onGrowth;
      expect(live.every((call) => call.ctx.onGrowth === first)).toBe(true);
      const preserve = live[0].ctx.onPreserveSelection;
      expect(typeof preserve).toBe("function");
      expect(live.every((call) => call.ctx.onPreserveSelection === preserve)).toBe(
        true,
      );
      expect(
        view.container.querySelector(
          `[data-turn-body="turn:${base.anchorId}"]`,
        )?.getAttribute("data-turn-preserve"),
      ).toBe("function");

      await act(async () => {
        first();
        preserve();
      });
    } finally {
      await view.unmount();
    }
  });
});
