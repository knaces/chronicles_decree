// @vitest-environment happy-dom
// DEV-only turn commit profiler (ui-cutover.md 9.1 P-2, 9.2): per-turn-key
// counters on `window.__uiPerf.turnCommits`, split sealed vs live, plus the
// reset hook and the stream render-path wiring. A commit is recorded under the
// flag in effect for that render; a Profiler re-renders when its parent renders
// OR its own subtree commits, so a sealed turn only records 0 while nothing
// re-renders it (the P3A A2 property the P-2 spec asserts over a chunk stream).

import { act, useState } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { ChatStream } from "../chat/stream/chat-stream";
import { projectStream } from "../chat/stream/project-stream";
import { sealedTurns } from "../test/stream-fixtures";
import { profileTurn, resetTurnCommits } from "./stream-profiler";
import type { TurnCommitCounts } from "./stream-profiler";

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

function commits(): Record<string, TurnCommitCounts> {
  return window.__uiPerf?.turnCommits ?? {};
}

function countsFor(key: string): TurnCommitCounts | undefined {
  return commits()[key];
}

// Stable element identity: the sealed body never re-renders on its own.
const STABLE_SEALED = <div data-body="sealed">sealed</div>;

let bumpLocal: (() => void) | null = null;

function LocalBody(): ReactElement {
  const [n, setN] = useState(0);
  bumpLocal = () => setN((value) => value + 1);
  return <div data-body="local">{n}</div>;
}

function Pair({ text, live }: { text: string; live: boolean }): ReactElement {
  return (
    <div>
      {profileTurn("turn-1", false, STABLE_SEALED)}
      {profileTurn("turn-2", live, <div data-body="live">{text}</div>)}
    </div>
  );
}

function PairWithLocal(): ReactElement {
  return (
    <div>
      {profileTurn("turn-1", false, STABLE_SEALED)}
      {profileTurn("turn-2", true, <LocalBody />)}
    </div>
  );
}

afterEach(() => {
  document.body.innerHTML = "";
  delete window.__uiPerf;
  bumpLocal = null;
});

describe("stream profiler", () => {
  it("records one commit per turn key, split by sealed/live", async () => {
    const view = await mount(<Pair text="a" live />);
    expect(commits()).toEqual({
      "turn-1": { sealed: 1, live: 0 },
      "turn-2": { sealed: 0, live: 1 },
    });
    await view.unmount();
  });

  it("leaves sealed turns at zero across a live-only update", async () => {
    const view = await mount(<PairWithLocal />);
    expect(countsFor("turn-1")).toEqual({ sealed: 1, live: 0 });
    expect(countsFor("turn-2")).toEqual({ sealed: 0, live: 1 });

    resetTurnCommits();
    expect(commits()).toEqual({});

    await act(async () => {
      bumpLocal?.();
    });
    // Only the live subtree committed: the sealed key has no entry at all.
    expect(countsFor("turn-1")).toBeUndefined();
    expect(countsFor("turn-2")).toEqual({ sealed: 0, live: 1 });
    await view.unmount();
  });

  it("buckets each render under its live flag and reset clears the map", async () => {
    const view = await mount(<Pair text="a" live />);
    resetTurnCommits();
    expect(commits()).toEqual({});

    await view.render(<Pair text="b" live />);
    expect(commits()).toEqual({
      "turn-1": { sealed: 1, live: 0 },
      "turn-2": { sealed: 0, live: 1 },
    });

    // The same key rendered sealed afterwards counts under `sealed`, so a
    // streamed turn's live and sealed phases stay distinguishable.
    await view.render(<Pair text="c" live={false} />);
    expect(countsFor("turn-1")).toEqual({ sealed: 2, live: 0 });
    expect(countsFor("turn-2")).toEqual({ sealed: 1, live: 1 });
    await view.unmount();
  });

  it("ChatStream records every rendered turn: sealed keys never live, live key never sealed", async () => {
    resetTurnCommits();
    const base = sealedTurns(2);
    const model = projectStream({
      rows: base.rows,
      annotation: base.annotation,
      anchorId: base.anchorId,
      structureRev: 0,
    });
    const view = await mount(<ChatStream model={model} />);

    const keys = model.items.map((item) => item.key);
    expect(Object.keys(commits()).sort()).toEqual([...keys].sort());
    for (const item of model.items) {
      const counts = countsFor(item.key);
      expect(counts).toBeDefined();
      if (item.annotation === null) {
        expect(counts?.sealed).toBeGreaterThanOrEqual(1);
        expect(counts?.live).toBe(0);
      } else {
        expect(counts?.live).toBeGreaterThanOrEqual(1);
        expect(counts?.sealed).toBe(0);
      }
    }
    await view.unmount();
  });
});
