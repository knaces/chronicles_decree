// @vitest-environment happy-dom
// Stream turn (ui-chat-stream.md 9 A2.2/A2.3): opener card by kind, the live
// tail only while pending/streaming, ordinals from the item, and the orphan
// list without a boundary card.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../../design/mantine-provider";
import { createStageTextStore } from "./stage-text";
import { createStreamUi } from "../state/stream-ui";
import { projectStream } from "./project-stream";
import { OrphanTail, StreamTurn } from "./stream-turn";
import type { StreamTurnContext } from "./chat-stream";
import { makeTurn } from "../../test/stream-fixtures";
import type { ChatTurn, StreamModel, TailAnnotation } from "./types";

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function mount(element: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<AppProviders>{element}</AppProviders>);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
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

afterEach(() => {
  document.body.innerHTML = "";
});

function ctxFor(isLive: boolean): StreamTurnContext {
  return {
    isLive,
    highlight: false,
    placeholders: [],
    onGrowth: () => {},
    onPreserveSelection: () => {},
  };
}

function liveAnnotation(text: string, pending: boolean): TailAnnotation {
  return {
    stages: [{ stage: "primary", member: null, candidates: [text], index: 0, pending }],
    pending,
    phase: "reply",
  };
}

function model(rows: ChatTurn[], annotation: TailAnnotation | null, anchorId: number | null): StreamModel {
  return projectStream({ rows, annotation, anchorId, structureRev: 0 });
}

describe("StreamTurn", () => {
  it("renders the boundary card and a pending live tail", async () => {
    const rows = [
      makeTurn({ id: 1, role: "user", text: "prompt" }),
      makeTurn({ id: 2, ts: 0, text: "", meta: { slot: "main" } }),
    ];
    const stream = model(rows, liveAnnotation("", true), 1);
    const view = await mount(
      <StreamTurn
        model={stream}
        item={stream.items[0]}
        ctx={ctxFor(true)}
        ui={createStreamUi()}
        stageText={createStageTextStore({ main: "" })}
      />,
    );
    try {
      expect(
        view.container.querySelector('[data-ui-surface="chat-boundary"]'),
      ).not.toBeNull();
      expect(view.container.querySelector('[data-ui-surface="chat-tail"]')).not.toBeNull();
      const live = view.container.querySelector<HTMLElement>(
        '[data-ui-surface="live-tail"]',
      );
      expect(live?.getAttribute("data-ui-state")).toBe("pending");
    } finally {
      await view.unmount();
    }
  });

  it("unmounts the live tail once the annotation is no longer pending", async () => {
    const rows = [
      makeTurn({ id: 1, role: "user", text: "prompt" }),
      makeTurn({ id: 2, text: "done", meta: { slot: "main" } }),
    ];
    const stream = model(rows, liveAnnotation("done", false), 1);
    const view = await mount(
      <StreamTurn
        model={stream}
        item={stream.items[0]}
        ctx={ctxFor(true)}
        ui={createStreamUi()}
        stageText={createStageTextStore()}
      />,
    );
    try {
      expect(stream.status).toBe("completed");
      expect(view.container.querySelector('[data-ui-surface="live-tail"]')).toBeNull();
      expect(view.container.querySelector('[data-ui-surface="chat-tail"]')).not.toBeNull();
      expect(view.container.textContent).toContain("done");
    } finally {
      await view.unmount();
    }
  });

  it("uses the greeting card at the item ordinal", async () => {
    const rows = [
      makeTurn({ id: 1, role: "user", text: "hi" }),
      makeTurn({ id: 2, text: "yo", meta: { slot: "main" } }),
      makeTurn({
        id: 3,
        text: "welcome",
        meta: { slot: "greeting", owner_kind: "greeting", system: true },
      }),
    ];
    const stream = model(rows, null, null);
    const greeting = stream.items.find((item) => item.kind === "greeting");
    expect(greeting?.ordinal).toBe(1);
    const view = await mount(
      <StreamTurn
        model={stream}
        item={greeting!}
        ctx={ctxFor(false)}
        ui={createStreamUi()}
        stageText={createStageTextStore()}
      />,
    );
    try {
      expect(
        view.container.querySelector('[data-ui-surface="chat-greeting"]'),
      ).not.toBeNull();
      expect(view.container.querySelector('[data-ui-surface="chat-boundary"]')).toBeNull();
      expect(view.container.textContent).toContain("Turn 1");
    } finally {
      await view.unmount();
    }
  });

  it("forwards opener actions and variants to the greeting card", async () => {
    const rows = [
      makeTurn({
        id: 1,
        text: "welcome",
        meta: { slot: "greeting", owner_kind: "greeting", system: true },
      }),
    ];
    const stream = model(rows, null, null);
    const greeting = stream.items[0];
    expect(greeting.kind).toBe("greeting");
    const run = vi.fn();
    const onNext = vi.fn();
    const view = await mount(
      <StreamTurn
        model={stream}
        item={greeting}
        ctx={ctxFor(false)}
        ui={createStreamUi()}
        stageText={createStageTextStore()}
        openerActions={[{ id: "delete", label: "Delete greeting", run }]}
        openerVariants={{ index: 0, total: 2, onNext }}
      />,
    );
    try {
      expect(view.container.querySelector("[data-variant-count]")?.textContent).toBe(
        "1/2",
      );
      await act(async () => {
        view.container
          .querySelector<HTMLButtonElement>('[aria-label="Next variant"]')
          ?.click();
      });
      expect(onNext).toHaveBeenCalledTimes(1);

      await act(async () => {
        view.container
          .querySelector<HTMLButtonElement>('[aria-label="Message actions"]')
          ?.click();
      });
      const item = Array.from(
        document.body.querySelectorAll<HTMLElement>('[role="menuitem"], button'),
      ).find((node) => node.textContent === "Delete greeting");
      await act(async () => {
        item?.click();
      });
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });

  it("renders orphan rows under Ungrouped with no boundary card", async () => {
    const rows = [
      makeTurn({ id: 1, role: "assistant", text: "stray", meta: { slot: "main" } }),
      makeTurn({ id: 2, role: "user", text: "prompt" }),
      makeTurn({ id: 3, role: "assistant", text: "reply", meta: { slot: "main" } }),
    ];
    const stream = model(rows, null, null);
    const orphan = stream.items[0];
    expect(orphan.kind).toBe("orphan");
    const view = await mount(
      <StreamTurn
        model={stream}
        item={orphan}
        ctx={ctxFor(false)}
        ui={createStreamUi()}
        stageText={createStageTextStore()}
      />,
    );
    try {
      expect(view.container.textContent).toContain("Ungrouped");
      expect(view.container.querySelector('[data-ui-surface="chat-boundary"]')).toBeNull();
      expect(view.container.textContent).toContain("stray");
    } finally {
      await view.unmount();
    }
  });

  it("renders model.orphanTail through OrphanTail", async () => {
    const rows = [makeTurn({ id: 1, role: "assistant", text: "stray" })];
    const stream = model(rows, null, null);
    const view = await mount(
      <OrphanTail
        rows={stream.orphanTail}
        ui={createStreamUi()}
        stageText={createStageTextStore()}
      />,
    );
    try {
      expect(
        view.container.querySelector('[data-ui-surface="chat-orphan"]'),
      ).not.toBeNull();
      expect(view.container.textContent).toContain("Ungrouped");
      expect(view.container.querySelector('[data-ui-surface="chat-message"]')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });
});
