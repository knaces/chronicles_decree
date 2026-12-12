// @vitest-environment happy-dom
// Chat stream root (ui-chat-stream.md 6.1, 8.1): the single scroll owner, the
// hook values, the always-mounted hot region, and the text/height neutrality of
// the A1 shells.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { ChatStream } from "./chat-stream";
import { projectStream } from "./project-stream";
import type {
  Placeholder,
  StreamModel,
  StreamStatus,
  TailAnnotation,
  TailRow,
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

  it("reserves overflow-y for chat-stream.tsx in the source", () => {
    const offenders = sourceFiles().filter(
      (name) =>
        name !== "chat-stream.tsx" &&
        /overflowY|overflow-y/.test(readFileSync(join(STREAM_DIR, name), "utf8")),
    );
    expect(offenders).toEqual([]);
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
