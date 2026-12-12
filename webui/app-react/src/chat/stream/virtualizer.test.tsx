// @vitest-environment happy-dom
// Sealed virtualizer (ui-chat-stream.md 6.3): disabled below the threshold,
// one item per sealed turn, item array identity memoized on the projection.

import { act, useRef } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { ChatStream } from "./chat-stream";
import { projectStream } from "./project-stream";
import { useSealedVirtualizer } from "./virtualizer";
import type { SealedVirtualizerHandle } from "./virtualizer";
import type { StreamModel, TurnItem } from "./types";
import {
  createFixtureModel,
  sealedTurns,
} from "../../test/stream-fixtures";
import type { SealedTurns } from "../../test/stream-fixtures";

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

async function mountStream(initial: StreamModel): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<ChatStream model={initial} />);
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

let probeHandle: SealedVirtualizerHandle | null = null;

function VirtualProbe({
  enabled,
  items,
}: {
  enabled: boolean;
  items: TurnItem[];
}): ReactElement {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const handle = useSealedVirtualizer({
    enabled,
    items,
    getScrollElement: () => scrollRef.current,
    estimateSize: 40,
  });
  probeHandle = handle;
  return (
    <div ref={scrollRef} data-probe-scroll style={{ height: 300, overflowY: "auto" }} />
  );
}

async function mountProbe(
  enabled: boolean,
  items: TurnItem[],
): Promise<() => Promise<void>> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  probeHandle = null;
  await act(async () => {
    root.render(<VirtualProbe enabled={enabled} items={items} />);
  });
  return async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  };
}

function sealedItems(count: number): TurnItem[] {
  return model(sealedTurns(count)).items.slice(0, count);
}

describe("useSealedVirtualizer", () => {
  it("returns null and measures nothing while disabled", async () => {
    const unmount = await mountProbe(false, sealedItems(5));
    try {
      expect(probeHandle).toBeNull();
    } finally {
      await unmount();
    }
  });

  it("exposes a handle whose count is the item count", async () => {
    const items = sealedItems(5);
    const unmount = await mountProbe(true, items);
    try {
      expect(probeHandle).not.toBeNull();
      const handle = probeHandle as SealedVirtualizerHandle;
      expect(handle.virtualizer.options.count).toBe(items.length);
      expect(handle.indexForTurnKey(items[2].key)).toBe(2);
      expect(handle.indexForTurnKey("turn:missing")).toBeUndefined();
    } finally {
      await unmount();
    }
  });

  it("mounts no virtualized container at 60 sealed turns and one at 61", async () => {
    const sixty = await mountStream(model(sealedTurns(60)));
    try {
      expect(sixty.container.querySelector("[data-stream-virtualized]")).toBeNull();
      expect(sixty.container.querySelector("[data-stream-sealed]")).not.toBeNull();
    } finally {
      await sixty.unmount();
    }

    const sixtyOne = await mountStream(model(sealedTurns(61)));
    try {
      expect(sixtyOne.container.querySelector("[data-stream-virtualized]")).not.toBeNull();
    } finally {
      await sixtyOne.unmount();
    }
  });

  it("keeps the sealed item array across a text bump and rebuilds on structureRev", async () => {
    const base = sealedTurns(61);
    const fixture = createFixtureModel(base.rows, {
      annotation: base.annotation,
      anchorId: base.anchorId,
    });
    const first = fixture.snapshot();
    const view = await mountStream(first);

    const originalSlice = Array.prototype.slice;
    const receivers: unknown[][] = [];
    const spy = vi
      .spyOn(Array.prototype, "slice")
      .mockImplementation(function (
        this: unknown[],
        start?: number,
        end?: number,
      ): unknown[] {
        receivers.push(this);
        return originalSlice.call(this, start, end) as unknown[];
      });

    try {
      await view.render(<ChatStream model={first} />);
      expect(receivers).not.toContain(first.items);

      receivers.length = 0;
      fixture.appendText("main", "more");
      const textOnly = fixture.snapshot();
      expect(textOnly).toBe(first);
      await view.render(<ChatStream model={textOnly} />);
      expect(receivers).not.toContain(first.items);

      receivers.length = 0;
      fixture.bumpStructure();
      const next = fixture.snapshot();
      expect(next).not.toBe(first);
      await view.render(<ChatStream model={next} />);
      expect(receivers).toContain(next.items);
    } finally {
      spy.mockRestore();
      await view.unmount();
    }
  });
});
