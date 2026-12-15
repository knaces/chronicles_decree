// @vitest-environment happy-dom
// Chat stream root (ui-chat-stream.md 6.1, 8.1): the single scroll owner, the
// hook values, the always-mounted hot region, and the text/height neutrality of
// the A1 shells.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import type { ReactElement, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { shellKeyRegistry } from "../../shell/key-scope";
import { ChatStream } from "./chat-stream";
import { projectStream } from "./project-stream";
import { createStreamUi } from "../state/stream-ui";
import type {
  Placeholder,
  StreamModel,
  StreamStatus,
  TailAnnotation,
  TailRow,
  TurnItem,
} from "./types";
import {
  createFixtureModel,
  makeTurn,
  sealedTurns,
} from "../../test/stream-fixtures";
import type { SealedTurns } from "../../test/stream-fixtures";

// vitest's happy-dom environment rewrites `import.meta.url`, so the source
// scan resolves the directory from the process instead.
const STREAM_DIR = [
  join(process.cwd(), "src", "chat", "stream"),
  join(process.cwd(), "app-react", "src", "chat", "stream"),
].find((candidate) => existsSync(candidate)) as string;

function model(base: SealedTurns): StreamModel {
  return projectStream({
    rows: base.rows,
    annotation: base.annotation,
    anchorId: base.anchorId,
    structureRev: 0,
  });
}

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

async function frame(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

function annotation(text: string, pending: boolean): TailAnnotation {
  return {
    stages: [{ stage: "primary", member: null, candidates: [text], index: 0, pending }],
    pending,
    phase: "reply",
  };
}

function statusModel(status: StreamStatus): StreamModel {
  const base = sealedTurns(1);
  switch (status) {
    case "idle":
      return projectStream({ rows: [], annotation: null, anchorId: null, structureRev: 0 });
    case "greeting":
      return projectStream({
        rows: [
          makeTurn({
            id: 1,
            role: "assistant",
            text: "hello",
            meta: { slot: "greeting", owner_kind: "greeting", system: true },
          }),
        ],
        annotation: null,
        anchorId: null,
        structureRev: 0,
      });
    case "pending":
      return projectStream({
        rows: base.rows,
        annotation: annotation("", true),
        anchorId: base.anchorId,
        structureRev: 0,
      });
    case "streaming":
      return projectStream({
        rows: base.rows,
        annotation: annotation("partial", true),
        anchorId: base.anchorId,
        structureRev: 0,
      });
    case "completed":
      return projectStream({
        rows: base.rows,
        annotation: annotation("done", false),
        anchorId: base.anchorId,
        structureRev: 0,
      });
    case "broken":
      return projectStream({
        rows: [makeTurn({ id: 1, role: "user", text: "prompt" })],
        annotation: null,
        anchorId: null,
        structureRev: 0,
      });
  }
}

const STATUSES: StreamStatus[] = [
  "greeting",
  "idle",
  "pending",
  "streaming",
  "completed",
  "broken",
];

function rootOf(container: HTMLElement): HTMLElement {
  return container.querySelector<HTMLElement>(
    '[data-ui-surface="chat-stream"]',
  ) as HTMLElement;
}

function sourceFiles(): string[] {
  return readdirSync(STREAM_DIR).filter(
    (name) => /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name),
  );
}

describe("ChatStream hooks", () => {
  it.each(STATUSES)("reports status %s and becomes ready", async (status) => {
    const view = await mount(<ChatStream model={statusModel(status)} />);
    try {
      const root = rootOf(view.container);
      expect(root.dataset.uiState).toBe(status);
      expect(root.getAttribute("data-ui-ready")).toBe("surface");
    } finally {
      await view.unmount();
    }
  });

  it("reports an error notice as a sibling banner", async () => {
    const view = await mount(
      <ChatStream model={statusModel("streaming")} notice="Out of sync" />,
    );
    try {
      expect(rootOf(view.container).dataset.uiState).toBe("error");
      const notice = view.container.querySelector<HTMLElement>("[data-stream-notice]");
      expect(notice).not.toBeNull();
      expect(notice?.getAttribute("role")).toBe("status");
      expect(notice?.textContent).toBe("Out of sync");
      expect(
        view.container.querySelector("[data-stream-viewport] [data-stream-notice]"),
      ).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});

describe("ChatStream scroll owner", () => {
  it("has exactly one inline overflow-y element", async () => {
    const view = await mount(<ChatStream model={model(sealedTurns(61))} />);
    try {
      const scrollers = Array.from(
        view.container.querySelectorAll<HTMLElement>("*"),
      ).filter((element) => element.style.overflowY === "auto");
      expect(scrollers).toHaveLength(1);
      expect(scrollers[0].hasAttribute("data-stream-viewport")).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it("is the focusable skip-link target", async () => {
    const view = await mount(<ChatStream model={model(sealedTurns(2))} />);
    try {
      const viewport = view.container.querySelector<HTMLElement>("[data-stream-viewport]");
      expect(viewport?.id).toBe("chat-stream");
      expect(viewport?.getAttribute("tabindex")).toBe("-1");
      // The target is the scroll viewport, not the surface root.
      expect(rootOf(view.container).id).toBe("");
    } finally {
      await view.unmount();
    }
  });

  it("reserves overflow-y for chat-stream.tsx in the source", () => {
    const offenders = sourceFiles().filter(
      (name) =>
        name !== "chat-stream.tsx" &&
        /overflowY|overflow-y/.test(readFileSync(join(STREAM_DIR, name), "utf8")),
    );
    expect(offenders).toEqual([]);
  });
});

describe("ChatStream pending scroll", () => {
  /** Counts `scrollTop` writes, so "scrolled" is a behavior, not a class. */
  function watchScrollTop(viewport: HTMLElement): { writes(): number } {
    let top = 0;
    let writes = 0;
    Object.defineProperty(viewport, "scrollTop", {
      configurable: true,
      get: () => top,
      set: (value: number) => {
        writes += 1;
        top = value;
      },
    });
    return { writes: () => writes };
  }

  it("scrolls to a pending target once and clears the slot", async () => {
    const ui = createStreamUi();
    const view = await mount(<ChatStream model={model(sealedTurns(2))} uiStore={ui} />);
    try {
      const viewport = view.container.querySelector<HTMLElement>(
        "[data-stream-viewport]",
      ) as HTMLElement;
      // Let the mount pin settle before counting writes.
      await frame();
      const watch = watchScrollTop(viewport);

      await act(async () => {
        ui.setPendingScroll({ turnKey: "turn:3", highlightUntil: 1_000 });
      });
      await frame();

      // One centered write (happy-dom offsets are 0) and an empty slot: the same
      // target can never scroll twice.
      expect(watch.writes()).toBe(1);
      expect(ui.getState().pendingScroll).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("scrolls nothing and keeps the slot empty without a target", async () => {
    const ui = createStreamUi();
    const view = await mount(<ChatStream model={model(sealedTurns(2))} uiStore={ui} />);
    try {
      const viewport = view.container.querySelector<HTMLElement>(
        "[data-stream-viewport]",
      ) as HTMLElement;
      await frame();
      const watch = watchScrollTop(viewport);
      await frame();

      expect(watch.writes()).toBe(0);
      expect(ui.getState().pendingScroll).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});

describe("ChatStream virtualization split", () => {
  it("mounts the non-virtualized list at 60 sealed turns and the virtualizer at 61", async () => {
    const sixty = await mount(<ChatStream model={model(sealedTurns(60))} />);
    try {
      expect(sixty.container.querySelector("[data-stream-virtualized]")).toBeNull();
      expect(sixty.container.querySelector("[data-stream-sealed]")).not.toBeNull();
    } finally {
      await sixty.unmount();
    }

    const sixtyOne = await mount(<ChatStream model={model(sealedTurns(61))} />);
    try {
      expect(sixtyOne.container.querySelector("[data-stream-virtualized]")).not.toBeNull();
    } finally {
      await sixtyOne.unmount();
    }
  });

  it("marks only the live turn as the boundary", async () => {
    const base = sealedTurns(500);
    const view = await mount(<ChatStream model={model(base)} />);
    try {
      const boundaries = view.container.querySelectorAll("[data-stream-boundary]");
      expect(boundaries).toHaveLength(1);
      expect(boundaries[0].getAttribute("data-stream-boundary")).toBe(
        `turn:${base.anchorId}`,
      );
      expect(
        view.container.querySelector("[data-stream-virtualized] [data-stream-boundary]"),
      ).toBeNull();
      const hot = view.container.querySelector("[data-stream-hot]");
      expect(hot?.contains(boundaries[0])).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it("marks no boundary in the sub-threshold sealed list", async () => {
    const view = await mount(<ChatStream model={model(sealedTurns(60))} />);
    try {
      expect(
        view.container.querySelector("[data-stream-sealed] [data-stream-boundary]"),
      ).toBeNull();
      const boundaries = view.container.querySelectorAll("[data-stream-boundary]");
      expect(boundaries).toHaveLength(1);
      const hot = view.container.querySelector("[data-stream-hot]");
      expect(hot?.contains(boundaries[0])).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it.each([61, 500])(
    "keeps the live tail and last sealed turn in the hot region at %i",
    async (count) => {
      const base = sealedTurns(count);
      const stream = model(base);
      const view = await mount(<ChatStream model={stream} />);
      try {
        expect(view.container.querySelector("[data-stream-virtualized]")).not.toBeNull();
        const hot = view.container.querySelector<HTMLElement>("[data-stream-hot]");
        expect(hot).not.toBeNull();
        const hotRegion = hot as HTMLElement;

        const lastSealed = stream.items[stream.sealedCount - 1];
        expect(
          hotRegion.querySelector(`[data-stream-turn="${lastSealed.key}"]`),
        ).not.toBeNull();

        const boundary = view.container.querySelector(
          `[data-stream-boundary="turn:${base.anchorId}"]`,
        );
        expect(boundary).not.toBeNull();
        expect(hotRegion.contains(boundary)).toBe(true);

        for (const id of [base.anchorId, base.anchorId + 1]) {
          const row = view.container.querySelector(`[data-stream-row="${id}"]`);
          expect(row).not.toBeNull();
          expect(hotRegion.contains(row)).toBe(true);
          expect(row?.closest("[data-stream-virtualized]")).toBeNull();
        }
      } finally {
        await view.unmount();
      }
    },
  );
});

describe("ChatStream placeholder reserve", () => {
  it("keeps placeholder and row heights equal and the swap scroll-neutral", async () => {
    const base = sealedTurns(1);
    const placeholder: Placeholder = {
      stage: "party",
      member: 1,
      afterRowId: base.anchorId,
      reservedPosition: 9000,
    };
    const fixture = createFixtureModel(base.rows, {
      annotation: base.annotation,
      anchorId: base.anchorId,
      placeholders: [placeholder],
    });
    const view = await mount(<ChatStream model={fixture.snapshot()} />);
    try {
      const node = view.container.querySelector<HTMLElement>("[data-stream-placeholder]");
      expect(node).not.toBeNull();
      expect(node?.style.height).toBe("72px");
      expect(node?.getAttribute("aria-hidden")).toBe("true");

      const row = view.container.querySelector<HTMLElement>("[data-stream-row]");
      expect(row?.style.minHeight).toBe("72px");

      const viewport = view.container.querySelector<HTMLElement>(
        "[data-stream-viewport]",
      ) as HTMLElement;
      let top = 0;
      Object.defineProperty(viewport, "scrollHeight", {
        configurable: true,
        get: () => 2000,
      });
      Object.defineProperty(viewport, "clientHeight", {
        configurable: true,
        get: () => 800,
      });
      Object.defineProperty(viewport, "scrollTop", {
        configurable: true,
        get: () => top,
        set: (value: number) => {
          // Browsers clamp to the scrollable range; the stub must too.
          top = Math.min(value, 2000 - 800);
        },
      });
      top = 1200;
      await frame();
      const before = top;

      fixture.setPlaceholders([]);
      await view.render(<ChatStream model={fixture.snapshot()} />);
      await frame();

      expect(view.container.querySelector("[data-stream-placeholder]")).toBeNull();
      expect(Math.abs(top - before)).toBeLessThanOrEqual(2);
    } finally {
      await view.unmount();
    }
  });
});

describe("ChatStream text independence", () => {
  it("does not re-render rows for text-only mutation", async () => {
    const base = sealedTurns(2);
    const fixture = createFixtureModel(base.rows, {
      annotation: base.annotation,
      anchorId: base.anchorId,
    });
    const renderRow = vi.fn((row: TailRow) => (
      <div data-stream-row={row.row.id} data-stream-stage={row.stage}>
        {row.row.text}
      </div>
    ));
    const view = await mount(
      <ChatStream model={fixture.snapshot()} renderRow={renderRow} />,
    );
    try {
      const calls = renderRow.mock.calls.length;
      expect(calls).toBeGreaterThan(0);
      for (let index = 0; index < 50; index += 1) {
        fixture.appendText("main", "x");
      }
      await act(async () => {});
      expect(renderRow.mock.calls.length).toBe(calls);
    } finally {
      await view.unmount();
    }
  });
});

describe("ChatStream keyboard shortcuts", () => {
  /** Alt+Arrow as the registry sees it: no target element, so not editable. */
  function altEvent(key: string): KeyboardEvent {
    return {
      key,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: true,
      target: null,
      defaultPrevented: false,
      isComposing: false,
      preventDefault: () => {},
    } as unknown as KeyboardEvent;
  }

  async function pressAlt(key: string): Promise<boolean> {
    let handled = false;
    await act(async () => {
      handled = shellKeyRegistry.handle(altEvent(key));
    });
    return handled;
  }

  interface Layout {
    top(): number;
    setTop(value: number): void;
    writes(): number;
  }

  /**
   * happy-dom has no layout, so the turns and the viewport report the geometry
   * the scroll hook and the resolver read (`offsetTop`, `offsetHeight`,
   * `scrollTop`, `clientHeight`).
   */
  function stubLayout(
    viewport: HTMLElement,
    turns: HTMLElement[],
    options: { turnHeight?: number; clientHeight?: number; scrollHeight?: number } = {},
  ): Layout {
    const turnHeight = options.turnHeight ?? 200;
    const clientHeight = options.clientHeight ?? 300;
    const scrollHeight = options.scrollHeight ?? 800;
    let top = 0;
    let writes = 0;

    turns.forEach((turn, index) => {
      Object.defineProperty(turn, "offsetTop", {
        configurable: true,
        get: () => index * turnHeight,
      });
      Object.defineProperty(turn, "offsetHeight", {
        configurable: true,
        get: () => turnHeight,
      });
    });
    Object.defineProperty(viewport, "clientHeight", {
      configurable: true,
      get: () => clientHeight,
    });
    Object.defineProperty(viewport, "scrollHeight", {
      configurable: true,
      get: () => scrollHeight,
    });
    Object.defineProperty(viewport, "scrollTop", {
      configurable: true,
      get: () => top,
      set: (value: number) => {
        writes += 1;
        // Browsers clamp to the scrollable range; the stub must too.
        top = Math.min(Math.max(0, value), Math.max(0, scrollHeight - clientHeight));
      },
    });

    return {
      top: () => top,
      setTop: (value: number) => {
        top = value;
      },
      writes: () => writes,
    };
  }

  function viewportOf(container: HTMLElement): HTMLDivElement {
    return container.querySelector<HTMLDivElement>(
      "[data-stream-viewport]",
    ) as HTMLDivElement;
  }

  function turnsOf(container: HTMLElement): HTMLElement[] {
    return Array.from(container.querySelectorAll<HTMLElement>("[data-stream-turn]"));
  }

  function variantTurn(
    clicks: string[],
    options: { disabled?: boolean } = {},
  ): (item: TurnItem) => ReactNode {
    return (item) => (
      <div data-turn-body={item.key}>
        <button data-ui-variant-prev onClick={() => clicks.push(`${item.key}:prev`)} />
        <button
          data-ui-variant-next
          disabled={options.disabled === true}
          onClick={() => clicks.push(`${item.key}:next`)}
        />
      </div>
    );
  }

  it("moves to the neighbouring turn with Alt+Up and Alt+Down", async () => {
    const stream = model(sealedTurns(3));
    const keys = stream.items.map((item) => item.key);
    const view = await mount(<ChatStream model={stream} />);
    try {
      await frame();
      const viewport = viewportOf(view.container);
      const probe = stubLayout(viewport, turnsOf(view.container));
      expect(turnsOf(view.container).map((turn) => turn.dataset.streamTurn)).toEqual(keys);

      // The reading line sits at the viewport middle: turns are 200px tall in a
      // 300px viewport, so scrollTop 350 puts it inside the third turn.
      probe.setTop(350);
      await frame();

      expect(await pressAlt("ArrowUp")).toBe(true);
      // Centering the second turn: 200 - (300 - 200) / 2.
      expect(probe.top()).toBe(150);

      expect(await pressAlt("ArrowDown")).toBe(true);
      expect(probe.top()).toBe(350);

      expect(await pressAlt("ArrowDown")).toBe(true);
      // The last turn clamps to the scrollable end (800 - 300).
      expect(probe.top()).toBe(500);
    } finally {
      await view.unmount();
    }
  });

  it("jumps to the latest turn with Alt+End", async () => {
    const stream = model(sealedTurns(3));
    const view = await mount(<ChatStream model={stream} />);
    try {
      await frame();
      const viewport = viewportOf(view.container);
      const probe = stubLayout(viewport, turnsOf(view.container));
      probe.setTop(150);
      await frame();
      const before = probe.writes();

      expect(await pressAlt("End")).toBe(true);
      expect(probe.top()).toBe(500);
      expect(probe.writes()).toBeGreaterThan(before);
    } finally {
      await view.unmount();
    }
  });

  it("clicks the focused turn's variant controls with Alt+Left and Alt+Right", async () => {
    const clicks: string[] = [];
    const stream = model(sealedTurns(3));
    const keys = stream.items.map((item) => item.key);
    const view = await mount(
      <ChatStream model={stream} renderTurn={variantTurn(clicks)} />,
    );
    try {
      const focused = view.container.querySelector<HTMLButtonElement>(
        `[data-stream-turn="${keys[1]}"] [data-ui-variant-next]`,
      );
      expect(focused).not.toBeNull();
      await act(async () => {
        focused?.focus();
      });
      expect(document.activeElement).toBe(focused);

      expect(await pressAlt("ArrowRight")).toBe(true);
      expect(clicks).toEqual([`${keys[1]}:next`]);

      expect(await pressAlt("ArrowLeft")).toBe(true);
      expect(clicks).toEqual([`${keys[1]}:next`, `${keys[1]}:prev`]);
    } finally {
      await view.unmount();
    }
  });

  it("falls back to the resolved turn when nothing is focused", async () => {
    const clicks: string[] = [];
    const stream = model(sealedTurns(3));
    const keys = stream.items.map((item) => item.key);
    const view = await mount(
      <ChatStream model={stream} renderTurn={variantTurn(clicks)} />,
    );
    try {
      await frame();
      const probe = stubLayout(viewportOf(view.container), turnsOf(view.container));
      probe.setTop(0);
      await frame();

      expect(await pressAlt("ArrowRight")).toBe(true);
      expect(clicks).toEqual([`${keys[0]}:next`]);
    } finally {
      await view.unmount();
    }
  });

  it("no-ops when the turn has no variant control or the control is disabled", async () => {
    const clicks: string[] = [];
    const stripped = await mount(
      <ChatStream
        model={model(sealedTurns(1))}
        renderTurn={(item) => <div data-turn-body={item.key} />}
      />,
    );
    try {
      expect(await pressAlt("ArrowLeft")).toBe(true);
      expect(clicks).toEqual([]);
    } finally {
      await stripped.unmount();
    }

    const disabled = await mount(
      <ChatStream
        model={model(sealedTurns(1))}
        renderTurn={variantTurn(clicks, { disabled: true })}
      />,
    );
    try {
      expect(await pressAlt("ArrowRight")).toBe(true);
      expect(clicks).toEqual([]);
    } finally {
      await disabled.unmount();
    }
  });
});
