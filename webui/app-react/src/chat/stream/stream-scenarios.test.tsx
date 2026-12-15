// @vitest-environment happy-dom
// Scenario contracts from ui-chat-stream.md 10 (A2 rows): grouped party split,
// a swipe that never jumps, system rows in details, media anchored to a
// message, guided-draft states, the orphan tail, lore rows, and both greeting
// positions.

import { act } from "react";
import type { ReactElement, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../../design/mantine-provider";
import { ChatStream } from "./chat-stream";
import type { StreamTurnContext } from "./chat-stream";
import { createStageTextStore } from "./stage-text";
import { createStreamUi } from "../state/stream-ui";
import { projectStream } from "./project-stream";
import { StreamTurn } from "./stream-turn";
import { makeTurn } from "../../test/stream-fixtures";
import type { MediaItem } from "./media-block";
import type {
  ChatTurn,
  StreamModel,
  TailAnnotation,
  TurnItem,
} from "./types";

interface Mounted {
  container: HTMLDivElement;
  render(next: ReactElement): Promise<void>;
  unmount(): Promise<void>;
}

async function mount(element: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const render = async (next: ReactElement): Promise<void> => {
    await act(async () => {
      root.render(<AppProviders>{next}</AppProviders>);
    });
  };
  await render(element);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return {
    container,
    render,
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

function project(
  rows: ChatTurn[],
  annotation: TailAnnotation | null = null,
  anchorId: number | null = null,
): StreamModel {
  return projectStream({ rows, annotation, anchorId, structureRev: 0 });
}

function turnRows(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll("[data-stream-row]")).map(
    (node) => node.getAttribute("data-stream-row") ?? "",
  );
}

function messageCards(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>('[data-ui-surface="chat-message"]'),
  );
}

describe("F4_party-grouped-stream-split", () => {
  it("splits complete spans, keeps the open span as text, and substitutes rows on commit", async () => {
    const rows = [
      makeTurn({ id: 1, role: "user", text: "prompt", meta: { owner_kind: "user" } }),
    ];
    const tail: TailAnnotation = {
      stages: [
        { stage: "party", member: null, candidates: [""], index: 0, pending: true },
      ],
      pending: true,
      phase: "party",
    };
    const stageText = createStageTextStore();
    const ui = createStreamUi();
    let current = project(rows, tail, 1);

    const renderTurn = (item: TurnItem, ctx: StreamTurnContext): ReactNode => (
      <StreamTurn model={current} item={item} ctx={ctx} ui={ui} stageText={stageText} />
    );

    const view = await mount(
      <ChatStream model={current} renderTurn={renderTurn} />,
    );
    try {
      await act(async () => {
        stageText.append("party", '<turn character="Aria">one</turn><turn character="Bran">tw');
      });
      let cards = messageCards(view.container);
      expect(cards).toHaveLength(2);
      expect(cards[0].textContent).toContain("Aria");
      expect(cards[0].textContent).toContain("one");
      expect(cards[1].textContent).toContain("tw");

      await act(async () => {
        stageText.append("party", "o</turn>");
      });
      cards = messageCards(view.container);
      expect(cards).toHaveLength(2);
      expect(cards[1].textContent).toContain("Bran");
      expect(cards[1].textContent).toContain("two");

      // Commit: one row per member replaces the provisional grouped line.
      current = project([
        ...rows,
        makeTurn({ id: 2, text: "one", member: 0, meta: { slot: "party:0" } }),
        makeTurn({ id: 3, text: "two", member: 1, meta: { slot: "party:1" } }),
      ]);
      await view.render(<ChatStream model={current} renderTurn={renderTurn} />);

      const committed = messageCards(view.container);
      expect(committed).toHaveLength(2);
      expect(committed.every((card) => !card.hasAttribute("data-stream-live"))).toBe(true);
      expect(view.container.textContent).toContain("one");
      expect(view.container.textContent).toContain("two");
    } finally {
      await view.unmount();
    }
  });
});

describe("F13_swipe-select-no-jump", () => {
  // The 2px browser probe is a manual matrix item; here we assert that the
  // selection path writes no scroll position, preserves row order, and never
  // calls the imperative scroll-into-view API.
  it("selects a variant without scrolling or reordering rows", async () => {
    const rows = [
      makeTurn({ id: 1, role: "user", text: "u1" }),
      makeTurn({ id: 2, text: "a1", meta: { slot: "main" } }),
      makeTurn({ id: 3, role: "user", text: "anchor" }),
      makeTurn({ id: 4, text: "first", meta: { slot: "main" } }),
    ];
    const tail: TailAnnotation = {
      stages: [
        { stage: "primary", member: null, candidates: ["first", "second"], index: 0, pending: true },
      ],
      pending: true,
      phase: "reply",
    };
    const model = project(rows, tail, 3);
    const ui = createStreamUi();
    const stageText = createStageTextStore();
    const preserve = vi.fn();
    const deltas: number[] = [];

    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
    const scrollIntoView = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoView;

    const renderTurn = (item: TurnItem, ctx: StreamTurnContext): ReactNode => (
      <StreamTurn
        model={model}
        item={item}
        ctx={ctx}
        ui={ui}
        stageText={stageText}
        onVariant={(_row, delta) => {
          preserve();
          deltas.push(delta);
          ctx.onPreserveSelection();
        }}
      />
    );

    const view = await mount(<ChatStream model={model} renderTurn={renderTurn} />);
    try {
      const viewport = view.container.querySelector<HTMLElement>(
        "[data-stream-viewport]",
      ) as HTMLElement;
      let top = 120;
      Object.defineProperty(viewport, "scrollTop", {
        configurable: true,
        get: () => top,
        set: (value: number) => {
          top = value;
        },
      });

      const ids = turnRows(view.container);
      const next = view.container.querySelector<HTMLButtonElement>(
        '[aria-label="Next variant"]',
      );
      expect(next).not.toBeNull();
      await act(async () => {
        next?.click();
      });

      expect(deltas).toEqual([1]);
      expect(preserve).toHaveBeenCalledTimes(1);
      expect(scrollIntoView).not.toHaveBeenCalled();
      expect(top).toBe(120);
      expect(turnRows(view.container)).toEqual(ids);
    } finally {
      await view.unmount();
      HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
    }
  });
});

describe("F15_system-row-in-details", () => {
  it("never renders a system row as a message and lists it in details", async () => {
    const systemRow = makeTurn({
      id: 3,
      role: "system",
      text: "system note",
      origin: "lore",
      position: 1300,
      meta: { system: true },
    });
    const rows = [
      makeTurn({ id: 1, role: "user", text: "prompt" }),
      makeTurn({ id: 2, text: "reply", meta: { slot: "main" } }),
      systemRow,
    ];
    const model = project(rows);
    const ui = createStreamUi();
    const stageText = createStageTextStore();
    const renderTurn = (item: TurnItem, ctx: StreamTurnContext): ReactNode => (
      <StreamTurn
        model={model}
        item={item}
        ctx={ctx}
        ui={ui}
        stageText={stageText}
        systemRows={[systemRow]}
      />
    );

    const view = await mount(<ChatStream model={model} renderTurn={renderTurn} />);
    try {
      expect(model.items).toHaveLength(1);
      expect(messageCards(view.container)).toHaveLength(1);
      expect(view.container.textContent).not.toContain("system note");

      const details = view.container.querySelector<HTMLButtonElement>(
        '[aria-label="Details"]',
      );
      await act(async () => {
        details?.click();
      });
      expect(
        document.body.querySelector("[data-system-row]")?.textContent,
      ).toContain("system note");
    } finally {
      await view.unmount();
    }
  });
});

describe("F16_image-row-not-a-turn", () => {
  it("renders media inside the anchored message and opens no turn", async () => {
    const rows = [
      makeTurn({ id: 1, role: "user", text: "prompt" }),
      makeTurn({ id: 2, text: "reply", meta: { slot: "main" } }),
    ];
    const model = project(rows);
    const media: MediaItem[] = [
      { id: "img1", url: "/scene.png", alt: "scene", width: 16, height: 9 },
    ];
    const ui = createStreamUi();
    const stageText = createStageTextStore();
    const renderTurn = (item: TurnItem, ctx: StreamTurnContext): ReactNode => (
      <StreamTurn
        model={model}
        item={item}
        ctx={ctx}
        ui={ui}
        stageText={stageText}
        mediaFor={(row) => (row.row.id === 2 ? media : null)}
      />
    );

    const view = await mount(<ChatStream model={model} renderTurn={renderTurn} />);
    try {
      const turns = view.container.querySelectorAll("[data-stream-turn]");
      expect(turns).toHaveLength(1);

      const block = view.container.querySelector<HTMLElement>("[data-media-block]");
      expect(block).not.toBeNull();
      const card = block?.closest<HTMLElement>('[data-ui-surface="chat-message"]');
      expect(card?.getAttribute("data-stream-row")).toBe("2");
      expect(view.container.querySelectorAll("[data-stream-turn]")).toHaveLength(1);
      expect(messageCards(view.container)).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });
});

describe("F14_guided-draft-not-stream", () => {
  it("renders idle and greeting without a live tail", async () => {
    const empty = project([]);
    const ui = createStreamUi();
    const stageText = createStageTextStore();
    const renderTurn = (item: TurnItem, ctx: StreamTurnContext): ReactNode => (
      <StreamTurn model={empty} item={item} ctx={ctx} ui={ui} stageText={stageText} />
    );

    const idle = await mount(<ChatStream model={empty} renderTurn={renderTurn} />);
    try {
      expect(
        idle.container
          .querySelector("[data-ui-surface=chat-stream]")
          ?.getAttribute("data-ui-state"),
      ).toBe("idle");
      expect(idle.container.querySelector('[data-ui-surface="live-tail"]')).toBeNull();
    } finally {
      await idle.unmount();
    }

    const greeting = project([
      makeTurn({
        id: 1,
        role: "assistant",
        text: "hello",
        meta: { slot: "greeting", owner_kind: "greeting", system: true },
      }),
    ]);
    const greetingRenderTurn = (
      item: TurnItem,
      ctx: StreamTurnContext,
    ): ReactNode => (
      <StreamTurn
        model={greeting}
        item={item}
        ctx={ctx}
        ui={ui}
        stageText={stageText}
      />
    );
    const greetingView = await mount(
      <ChatStream model={greeting} renderTurn={greetingRenderTurn} />,
    );
    try {
      expect(greeting.status).toBe("greeting");
      expect(
        greetingView.container
          .querySelector("[data-ui-surface=chat-stream]")
          ?.getAttribute("data-ui-state"),
      ).toBe("greeting");
      expect(
        greetingView.container.querySelector('[data-ui-surface="live-tail"]'),
      ).toBeNull();
    } finally {
      await greetingView.unmount();
    }
  });
});

describe("F17_autopilot-orphan-tail", () => {
  it("renders Ungrouped with no boundary card", async () => {
    const model = project([
      makeTurn({ id: 1, role: "assistant", text: "stray", meta: { slot: "main" } }),
      makeTurn({ id: 2, role: "user", text: "prompt" }),
      makeTurn({ id: 3, role: "assistant", text: "reply", meta: { slot: "main" } }),
    ]);
    const ui = createStreamUi();
    const stageText = createStageTextStore();
    const renderTurn = (item: TurnItem, ctx: StreamTurnContext): ReactNode => (
      <StreamTurn model={model} item={item} ctx={ctx} ui={ui} stageText={stageText} />
    );

    const view = await mount(<ChatStream model={model} renderTurn={renderTurn} />);
    try {
      expect(view.container.textContent).toContain("Ungrouped");
      const orphan = view.container.querySelector('[data-ui-surface="chat-orphan"]');
      expect(orphan).not.toBeNull();
      expect(orphan?.textContent).toContain("stray");
      expect(orphan?.querySelector("[data-stream-row]")).not.toBeNull();
      expect(
        orphan?.querySelector('[data-ui-surface="chat-boundary"]'),
      ).toBeNull();
      // The later turn still has its own boundary card.
      expect(
        view.container.querySelectorAll('[data-ui-surface="chat-boundary"]'),
      ).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });
});

describe("F18_lore-not-a-row", () => {
  it("counts no message for a lore row and shows it in details", async () => {
    const loreRow = makeTurn({
      id: 3,
      role: "system",
      text: "lore excerpt",
      origin: "lore",
      position: 1200,
      meta: { system: true },
    });
    const model = project([
      makeTurn({ id: 1, role: "user", text: "prompt" }),
      makeTurn({ id: 2, text: "reply", meta: { slot: "main" } }),
      loreRow,
    ]);
    const ui = createStreamUi();
    const stageText = createStageTextStore();
    const renderTurn = (item: TurnItem, ctx: StreamTurnContext): ReactNode => (
      <StreamTurn
        model={model}
        item={item}
        ctx={ctx}
        ui={ui}
        stageText={stageText}
        systemRows={[loreRow]}
      />
    );

    const view = await mount(<ChatStream model={model} renderTurn={renderTurn} />);
    try {
      expect(messageCards(view.container)).toHaveLength(1);
      expect(view.container.textContent).not.toContain("lore excerpt");

      await act(async () => {
        view.container
          .querySelector<HTMLButtonElement>('[aria-label="Details"]')
          ?.click();
      });
      const entry = document.body.querySelector("[data-system-row]");
      expect(entry?.textContent).toContain("lore excerpt");
      expect(entry?.textContent).toContain("origin lore");
    } finally {
      await view.unmount();
    }
  });
});

describe("F1_first-open-with-greeting", () => {
  it("keeps the greeting at ordinal 0 ahead of the sealed turns", async () => {
    const model = project([
      makeTurn({
        id: 1,
        role: "assistant",
        text: "welcome",
        meta: { slot: "greeting", owner_kind: "greeting", system: true },
      }),
      makeTurn({ id: 2, role: "user", text: "prompt" }),
      makeTurn({ id: 3, text: "reply", meta: { slot: "main" } }),
    ]);
    const ui = createStreamUi();
    const stageText = createStageTextStore();
    const renderTurn = (item: TurnItem, ctx: StreamTurnContext): ReactNode => (
      <StreamTurn model={model} item={item} ctx={ctx} ui={ui} stageText={stageText} />
    );

    const view = await mount(<ChatStream model={model} renderTurn={renderTurn} />);
    try {
      expect(model.items[0].kind).toBe("greeting");
      expect(model.items[0].ordinal).toBe(0);
      const firstTurn = view.container.querySelector("[data-stream-turn]");
      expect(firstTurn?.getAttribute("data-stream-greeting")).toBe("turn:1");
      const greeting = view.container.querySelector(
        '[data-ui-surface="chat-greeting"]',
      );
      expect(greeting?.textContent).toContain("Turn 0");
      expect(view.container.querySelectorAll("[data-ui-surface=chat-greeting]")).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });
});

describe("F1_greeting-appended-at-tail", () => {
  it("opens its own turn and ordinal with an empty tail", async () => {
    const model = project([
      makeTurn({ id: 1, role: "user", text: "prompt" }),
      makeTurn({ id: 2, text: "reply", meta: { slot: "main" } }),
      makeTurn({
        id: 3,
        role: "assistant",
        text: "new greeting",
        meta: { slot: "greeting", owner_kind: "greeting", system: true },
      }),
    ]);
    const ui = createStreamUi();
    const stageText = createStageTextStore();
    const renderTurn = (item: TurnItem, ctx: StreamTurnContext): ReactNode => (
      <StreamTurn model={model} item={item} ctx={ctx} ui={ui} stageText={stageText} />
    );

    const view = await mount(<ChatStream model={model} renderTurn={renderTurn} />);
    try {
      expect(model.items).toHaveLength(2);
      expect(model.items[1].kind).toBe("greeting");
      expect(model.items[1].ordinal).toBe(1);
      expect(model.items[1].tail).toHaveLength(0);

      const greeting = view.container.querySelector(
        '[data-stream-greeting="turn:3"]',
      );
      expect(greeting).not.toBeNull();
      expect(greeting?.querySelector('[data-ui-surface="chat-greeting"]')).not.toBeNull();
      expect(greeting?.querySelector('[data-ui-surface="chat-message"]')).toBeNull();
      expect(greeting?.textContent).toContain("Turn 1");
    } finally {
      await view.unmount();
    }
  });
});
