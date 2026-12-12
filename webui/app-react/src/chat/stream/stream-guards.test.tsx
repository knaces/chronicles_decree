// @vitest-environment happy-dom
// Structural guards for the A2 card tree (ui-chat-stream.md 6.1, 8.1, 9 A2.5):
// one scroll owner, no nested scroller, surface hooks, the progress pair, and a
// text delta that never re-renders the turn list.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { act } from "react";
import type { ReactElement, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { AppProviders } from "../../design/mantine-provider";
import { ChatStream } from "./chat-stream";
import type { StreamTurnContext } from "./chat-stream";
import { createStageTextStore } from "./stage-text";
import { createStreamUi } from "../state/stream-ui";
import { LiveTail } from "./live-tail";
import { projectStream } from "./project-stream";
import { StreamTurn } from "./stream-turn";
import { createFixtureModel, makeTurn, sealedTurns } from "../../test/stream-fixtures";
import type {
  ChatTurn,
  Placeholder,
  StreamModel,
  TailAnnotation,
  TurnItem,
} from "./types";

// happy-dom rewrites `import.meta.url`; resolve the directory from the process.
const STREAM_DIR = [
  join(process.cwd(), "src", "chat", "stream"),
  join(process.cwd(), "app-react", "src", "chat", "stream"),
].find((candidate) => existsSync(candidate)) as string;

const SRC_DIR = [
  join(process.cwd(), "src"),
  join(process.cwd(), "app-react", "src"),
].find((candidate) => existsSync(candidate)) as string;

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

/** The stream plus the layers that must never own a scroller (B1). */
const GUARD_DIRS = [
  STREAM_DIR,
  join(SRC_DIR, "chat", "host"),
  join(SRC_DIR, "chat", "data"),
];

/** Every shipped source under the guard dirs, labelled `<folder>/<file>`. */
function guardedSources(): Array<{ file: string; text: string }> {
  const out: Array<{ file: string; text: string }> = [];
  for (const dir of GUARD_DIRS) {
    for (const name of readdirSync(dir).filter(
      (entry) =>
        /\.(ts|tsx|css)$/.test(entry) && !/\.test\.(ts|tsx)$/.test(entry),
    )) {
      out.push({
        file: `${basename(dir)}/${name}`,
        text: stripComments(readFileSync(join(dir, name), "utf8")),
      });
    }
  }
  return out;
}

/** Comments may name the rule; only shipped declarations count. */
function stripComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

const CARD_FILES = [
  "boundary-card.tsx",
  "greeting-card.tsx",
  "message-card.tsx",
  "live-slot.tsx",
  "live-tail.tsx",
  "tail-group.tsx",
  "stream-turn.tsx",
  "reasoning-block.tsx",
  "media-block.tsx",
  "markdown-stream.tsx",
];

function ctxFor(isLive: boolean, placeholders: Placeholder[] = []): StreamTurnContext {
  return {
    isLive,
    highlight: false,
    placeholders,
    onGrowth: () => {},
    onPreserveSelection: () => {},
  };
}

function annotation(text: string, pending: boolean): TailAnnotation {
  return {
    stages: [{ stage: "primary", member: null, candidates: [text], index: 0, pending }],
    pending,
    phase: "reply",
  };
}

function modelFor(
  rows: ChatTurn[],
  tail: TailAnnotation | null,
  anchorId: number | null,
): StreamModel {
  return projectStream({ rows, annotation: tail, anchorId, structureRev: 0 });
}

describe("stream-single-scroll-owner", () => {
  it("declares the only scroller in the ChatStream viewport style", () => {
    const hits: Array<{ file: string; count: number }> = [];
    for (const { file, text } of guardedSources()) {
      const count = (text.match(/overflowY|overflow-y/g) ?? []).length;
      if (count > 0) hits.push({ file, count });
    }
    expect(hits).toEqual([{ file: "stream/chat-stream.tsx", count: 1 }]);
  });

  it("gives the host and data layers no scroller and no scroll max-height", () => {
    const layers = guardedSources().filter(({ file }) => !file.startsWith("stream/"));
    expect(layers.length).toBeGreaterThan(0);
    for (const { file, text } of layers) {
      expect({ file, nested: /overflowY|overflow-y/.test(text) }).toEqual({
        file,
        nested: false,
      });
      expect({ file, scrollMaxHeight: /maxHeight/.test(text) }).toEqual({
        file,
        scrollMaxHeight: false,
      });
    }
  });
});

describe("stream-no-nested-scroll", () => {
  it("gives every card and primitive no scroller and no scroll max-height", () => {
    for (const name of CARD_FILES) {
      const text = stripComments(readFileSync(join(STREAM_DIR, name), "utf8"));
      expect({ name, nested: /overflowY|overflow-y/.test(text) }).toEqual({
        name,
        nested: false,
      });

      for (const match of text.matchAll(/maxHeight\s*:\s*([^,\n}]+)/g)) {
        const value = match[1].trim();
        if (value.startsWith('"')) {
          expect({ name, value }).toEqual({
            name,
            value: expect.stringMatching(/dvh"$/),
          });
          continue;
        }
        const constant = new RegExp(`const ${value}\\s*=\\s*"([^"]+)"`).exec(text);
        expect({ name, value, constant: constant?.[1] }).toEqual({
          name,
          value,
          constant: expect.stringMatching(/dvh$/),
        });
      }
    }
  });
});

describe("stream-data-ui-hooks", () => {
  it("emits the surface hooks and no invented state", async () => {
    const base = sealedTurns(1);
    const completed = modelFor(
      [...base.rows],
      { ...base.annotation, pending: false },
      base.anchorId,
    );
    const view = await mount(
      <StreamTurn
        model={completed}
        item={completed.items[completed.items.length - 1]}
        ctx={ctxFor(true)}
        ui={createStreamUi()}
        stageText={createStageTextStore()}
      />,
    );
    try {
      expect(view.container.querySelector('[data-ui-surface="chat-boundary"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-surface="chat-tail"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-surface="live-tail"]')).toBeNull();
      // Cards never invent a `data-ui-state`; only the stream root and the live
      // tail own one (8.1).
      expect(view.container.querySelectorAll("[data-ui-state]")).toHaveLength(0);
    } finally {
      await view.unmount();
    }

    const greetingRows = [
      makeTurn({
        id: 1,
        role: "assistant",
        text: "hello",
        meta: { slot: "greeting", owner_kind: "greeting", system: true },
      }),
    ];
    const greeting = modelFor(greetingRows, null, null);
    const greetingView = await mount(
      <StreamTurn
        model={greeting}
        item={greeting.items[0]}
        ctx={ctxFor(false)}
        ui={createStreamUi()}
        stageText={createStageTextStore()}
      />,
    );
    try {
      expect(
        greetingView.container.querySelector('[data-ui-surface="chat-greeting"]'),
      ).not.toBeNull();
    } finally {
      await greetingView.unmount();
    }

    const liveRows = [
      makeTurn({ id: 1, role: "user", text: "prompt" }),
      makeTurn({ id: 2, ts: 0, text: "partial", meta: { slot: "main" } }),
    ];
    const streaming = modelFor(liveRows, annotation("partial", true), 1);
    expect(streaming.status).toBe("streaming");
    const liveView = await mount(
      <StreamTurn
        model={streaming}
        item={streaming.items[0]}
        ctx={ctxFor(true)}
        ui={createStreamUi()}
        stageText={createStageTextStore()}
      />,
    );
    try {
      const live = liveView.container.querySelector<HTMLElement>(
        '[data-ui-surface="live-tail"]',
      );
      expect(live?.getAttribute("data-ui-state")).toBe("streaming");
      expect(
        liveView.container.querySelector('[data-ui-surface="chat-message"]'),
      ).not.toBeNull();
    } finally {
      await liveView.unmount();
    }

    const streamView = await mount(<ChatStream model={streaming} />);
    try {
      expect(
        streamView.container
          .querySelector("[data-ui-surface=chat-stream]")
          ?.getAttribute("data-ui-state"),
      ).toBe("streaming");
    } finally {
      await streamView.unmount();
    }
  });
});

describe("live-tail-progress", () => {
  function progressVar(container: HTMLElement): number {
    const ring = container.querySelector<HTMLElement>(
      '[style*="--border-animate-progress"]',
    );
    return Number(
      ring?.style.getPropertyValue("--border-animate-progress") ?? "NaN",
    );
  }

  it("renders exactly the progress pair it was given", async () => {
    const progress = { steps: 4, done: 1 };
    const view = await mount(
      <LiveTail state="streaming" progress={progress}>
        <span>tail</span>
      </LiveTail>,
    );
    try {
      expect(progressVar(view.container)).toBeCloseTo(
        progress.done / progress.steps,
      );
    } finally {
      await view.unmount();
    }
  });

  it("never renders a full ring while streaming", async () => {
    const view = await mount(
      <LiveTail state="streaming" progress={{ steps: 3, done: 3 }}>
        <span>tail</span>
      </LiveTail>,
    );
    try {
      const value = progressVar(view.container);
      expect(value).toBeLessThan(1);
      expect(value).toBeCloseTo(0.99);
    } finally {
      await view.unmount();
    }
  });

  it("counts stages, so a party:group placeholder adds no step", () => {
    const rows = [
      makeTurn({ id: 1, role: "user", text: "prompt" }),
      makeTurn({ id: 2, ts: 0, text: "", meta: { slot: "main" } }),
    ];
    const tail: TailAnnotation = {
      stages: [
        { stage: "primary", member: null, candidates: ["a"], index: 0, pending: true },
        { stage: "party", member: null, candidates: ["b"], index: 0, pending: true },
      ],
      pending: true,
    };
    const withoutGroup = projectStream({
      rows,
      annotation: tail,
      anchorId: 1,
      structureRev: 0,
    });
    const withGroup = projectStream({
      rows,
      annotation: tail,
      anchorId: 1,
      structureRev: 0,
      placeholders: [
        { stage: "party", member: null, afterRowId: 1, reservedPosition: 9000 },
      ],
    });
    expect(withGroup.progress.steps).toBe(withoutGroup.progress.steps);
    expect(withGroup.progress.steps).toBe(2);
  });
});

describe("stream-token-flood-no-list-rerender", () => {
  it("does not re-render the turn list for a text-only delta", async () => {
    const base = sealedTurns(4);
    const fixture = createFixtureModel(base.rows, {
      annotation: base.annotation,
      anchorId: base.anchorId,
    });
    const stageText = createStageTextStore({ main: "" });
    const ui = createStreamUi();
    let calls = 0;

    const renderTurn = (item: TurnItem, ctx: StreamTurnContext): ReactNode => {
      calls += 1;
      return (
        <StreamTurn
          model={fixture.snapshot()}
          item={item}
          ctx={ctx}
          ui={ui}
          stageText={stageText}
        />
      );
    };

    const view = await mount(
      <ChatStream model={fixture.snapshot()} renderTurn={renderTurn} />,
    );
    try {
      expect(calls).toBeGreaterThan(0);
      const before = calls;
      const snapshot = fixture.snapshot();

      await act(async () => {
        for (let index = 0; index < 50; index += 1) {
          stageText.append("main", "x");
        }
      });

      expect(calls).toBe(before);
      expect(fixture.snapshot()).toBe(snapshot);
      expect(view.container.textContent).toContain("x".repeat(50));
    } finally {
      await view.unmount();
    }
  });
});

describe("dev stream host guards", () => {
  it("adds no scroller to the kitchen sink or the demo module", () => {
    const kitchen = stripComments(readFileSync(join(SRC_DIR, "dev", "kitchen-sink.tsx"), "utf8"));
    const demo = stripComments(readFileSync(join(SRC_DIR, "dev", "stream-demo.ts"), "utf8"));

    expect({ demo: /overflowY|overflow-y/.test(demo) }).toEqual({ demo: false });

    // The kitchen-sink page itself is the pre-existing scroller; the Chat
    // stream stage adds a second one nowhere.
    const hits = [...kitchen.matchAll(/overflowY|overflow-y/g)];
    expect(hits).toHaveLength(1);
    expect(kitchen).toContain('overflowY: "auto"');

    const stageStyle = /STREAM_STAGE_STYLE: CSSProperties = \{[^}]*\}/.exec(kitchen)?.[0] ?? "";
    expect(stageStyle).not.toBe("");
    expect(stageStyle).not.toMatch(/overflow/);
  });

  it("keeps the kitchen sink out of the static entry imports", () => {
    const main = stripComments(readFileSync(join(SRC_DIR, "main.ts"), "utf8"));
    expect(main).not.toMatch(/from\s+"\.\/dev\/kitchen-sink"/);
    expect(main).toContain('import("./dev/kitchen-sink")');
    expect(main).toContain("isKitchenSinkPath");
  });
});
