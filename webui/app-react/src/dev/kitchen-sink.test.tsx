// @vitest-environment happy-dom
// Smoke test for the dev-only kitchen sink: every primitive renders on one
// page, the window layer shows its two demo windows, and unmount removes every
// overlay entry it pushed. No drag simulation.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../design/mantine-provider";
import { mergePatch } from "../host/ui-state-client";
import type { RowState, RowStore } from "../host/ui-state-row";
import { overlayStack } from "../shell/overlay-stack";
import { createTabRegistry } from "../shell/tabs/registry";
import { VIRTUAL_OVERSCAN } from "../collections/collection-list";
import { fakeRows, fakeRowStore } from "../test/rows";
import { waitUntil } from "../test/wait-for";
import { KitchenSink } from "./kitchen-sink";

/** The same minimal in-memory row double the window tests use. */
function memoryRow(
  address: { namespace: string; key: string; scope: string },
  initial: unknown,
): RowStore {
  let state: RowState = {
    value: initial,
    revision: 0,
    schemaVersion: 1,
    pending: false,
    status: "idle",
  };
  const listeners = new Set<(next: RowState) => void>();
  const emit = () => {
    for (const listener of [...listeners]) listener(state);
  };
  const store = {
    address,
    getState: () => state,
    subscribe: (listener: (next: RowState) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    rehydrate: () => {},
    applyRemote: (row: { value?: unknown; revision?: number } | undefined) => {
      state = { ...state, value: row?.value, revision: row?.revision ?? 0 };
      emit();
    },
    set: (next: unknown) => {
      state = { ...state, value: next };
      emit();
    },
    patch: (patch: Record<string, unknown>) => {
      state = { ...state, value: mergePatch(state.value ?? {}, patch) };
      emit();
    },
    flush: async () => {},
    destroy: () => {},
  };
  return store as unknown as RowStore;
}

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function mount(element: ReactElement): Mounted {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(<AppProviders>{element}</AppProviders>);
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

function fixtures() {
  const theme = fakeRowStore(
    { namespace: "theme", key: "active" },
    {
      activeId: "studio",
      themes: [
        {
          id: "studio",
          name: "Studio",
          config: { colorScheme: "light", sizePreset: "compact" },
        },
      ],
    },
  );
  const registry = memoryRow(
    { namespace: "windows", key: "registry", scope: "ui" },
    { open: [], host: {} },
  );
  const rows = fakeRows(theme, registry);
  const tabs = createTabRegistry({ store: registry });
  return { context: { rows, uiId: "test" }, tabs };
}

// P4B/R3.3: happy-dom has no layout, so the 500-row virtualizer would render an
// empty window. Report a viewport for that stage's one scroll owner only.
const VIRTUAL_VIEWPORT = 360;

function stubVirtualViewport(height: number): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      if (
        this.hasAttribute("data-collection-scroll") &&
        this.closest('[data-kitchen-collection="500"]') !== null
      ) {
        return height;
      }
      return descriptor?.get ? (descriptor.get.call(this) as number) : 0;
    },
  });
  return () => {
    if (descriptor) Object.defineProperty(HTMLElement.prototype, "clientHeight", descriptor);
    else Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
  };
}

// The guided window body's panes read `/connections` and the profile guide; the
// dev page mounts with no server, so each read fails fast into its own
// documented disconnected state instead of reaching the network.
beforeEach(() => {
  vi.stubGlobal("fetch", async () => {
    throw new Error("offline");
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("KitchenSink", () => {
  // The page mounts every primitive on each case; the full suite runs files in
  // parallel, so each case gets headroom over the 5 s default.
  const PAGE_TIMEOUT = 20_000;

  it("renders every primitive, two demo windows, and leaves no overlay entry behind", { timeout: PAGE_TIMEOUT }, async () => {
    const baseline = overlayStack.size();
    const { context, tabs } = fixtures();
    const view = mount(<KitchenSink context={context} tabs={tabs} />);
    await flush();

    expect(view.container.querySelector('[data-ui-surface="kitchen-sink"]')).not.toBeNull();

    const states = new Set(
      [...view.container.querySelectorAll("[data-ui-state]")].map((node) =>
        node.getAttribute("data-ui-state"),
      ),
    );
    // `completed` is the ChatStream root's status (8.1), `idle`/`blocked` the
    // turn action bar's coverage state (C-17), the six job labels the job card's
    // presentation states (C-14); the rest are the state-kit blocks.
    expect([...states].sort()).toEqual([
      "blocked",
      "cancelled",
      "completed",
      "content",
      "done",
      "empty",
      "error",
      "failed",
      "idle",
      "loading",
      "paused",
      "queued",
      "running",
    ]);

    expect(view.container.querySelector('[data-ui-surface="window-layer"]')).not.toBeNull();
    expect(view.container.querySelectorAll('[data-ui-surface^="window:"]')).toHaveLength(2);

    const zProbe = view.container.querySelector("[data-kitchen-z-probe]")?.textContent ?? "";
    expect(zProbe).toContain("100");
    expect(zProbe).toContain("149");
    expect(zProbe).toContain("300");

    // The theme sample row reads the active theme, never a default copy.
    expect(view.container.querySelector("[data-kitchen-theme]")?.textContent).toContain("Studio");
    expect(view.container.querySelector("[data-kitchen-scheme]")?.textContent).toContain("light");

    expect(overlayStack.size()).toBeGreaterThan(baseline);
    await view.unmount();
    expect(overlayStack.size()).toBe(baseline);
    expect(document.querySelector('[data-ui-surface="kitchen-sink"]')).toBeNull();
  });

  it("renders the chat stream section and switches scenario state", { timeout: PAGE_TIMEOUT }, async () => {
    const { context, tabs } = fixtures();
    const view = mount(<KitchenSink context={context} tabs={tabs} />);
    await flush();
    try {
      const streamRoot = () =>
        view.container.querySelector<HTMLElement>(
          '[data-ui-surface="chat-stream"]',
        );
      expect(streamRoot()).not.toBeNull();
      expect(streamRoot()?.getAttribute("data-ui-state")).toBe("completed");
      expect(
        view.container.querySelector("[data-kitchen-stream-scenario]")?.textContent,
      ).toBe("completed");

      await act(async () => {
        view.container
          .querySelector<HTMLButtonElement>(
            '[data-kitchen-stream-choice="streaming-primary"]',
          )
          ?.click();
      });
      await flush();
      expect(streamRoot()?.getAttribute("data-ui-state")).toBe("streaming");
      expect(
        view.container.querySelector("[data-kitchen-stream-scenario]")?.textContent,
      ).toBe("streaming-primary");
      expect(
        view.container.querySelector('[data-ui-surface="live-tail"]'),
      ).not.toBeNull();

      // The notice toggle layers `error` over the same surface.
      await act(async () => {
        view.container
          .querySelector<HTMLButtonElement>("[data-kitchen-stream-notice]")
          ?.click();
      });
      await flush();
      expect(streamRoot()?.getAttribute("data-ui-state")).toBe("error");
      await act(async () => {
        view.container
          .querySelector<HTMLButtonElement>("[data-kitchen-stream-notice]")
          ?.click();
      });
      await flush();
      expect(streamRoot()?.getAttribute("data-ui-state")).toBe("streaming");
    } finally {
      await view.unmount();
    }
  });

  it("renders the media demo inside a message card with a reserved ratio", { timeout: PAGE_TIMEOUT }, async () => {
    const { context, tabs } = fixtures();
    const view = mount(<KitchenSink context={context} tabs={tabs} />);
    await flush();
    try {
      await act(async () => {
        view.container
          .querySelector<HTMLButtonElement>('[data-kitchen-stream-choice="media"]')
          ?.click();
      });
      await flush();

      expect(
        view.container.querySelector('[data-ui-surface="chat-message"]'),
      ).not.toBeNull();
      // The collapsed group opens to the reserved-ratio frames.
      await act(async () => {
        view.container
          .querySelector<HTMLButtonElement>("[data-media-toggle]")
          ?.click();
      });
      await flush();

      const frame = view.container.querySelector<HTMLElement>("[data-media-item]");
      expect(frame).not.toBeNull();
      expect(frame?.style.aspectRatio).toBe("16 / 9");
      expect(
        frame?.closest('[data-ui-surface="chat-message"]'),
      ).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("renders the system-rows demo details trigger and no stage scroller", { timeout: PAGE_TIMEOUT }, async () => {
    const { context, tabs } = fixtures();
    const view = mount(<KitchenSink context={context} tabs={tabs} />);
    await flush();
    try {
      const stage = view.container.querySelector<HTMLElement>(
        "[data-kitchen-stream-stage]",
      );
      expect(stage).not.toBeNull();
      expect(stage?.style.overflowY).toBe("");
      expect(stage?.style.overflow).toBe("");

      await act(async () => {
        view.container
          .querySelector<HTMLButtonElement>(
            '[data-kitchen-stream-choice="system-rows"]',
          )
          ?.click();
      });
      await flush();

      expect(
        view.container.querySelector('[aria-label="Details"]'),
      ).not.toBeNull();
      // System rows never render as message cards.
      expect(view.container.textContent).not.toContain(
        "Lore: the Ashfall gate closes at dusk.",
      );
    } finally {
      await view.unmount();
    }
  });

  // P3B Phase 3: every new cell is identified by a data-ui-* or data-kitchen-*
  // hook; no assertion here needs a Mantine class (I-38).
  it("renders the Phase 3 action, job, feed-cap, and dock edges", { timeout: PAGE_TIMEOUT }, async () => {
    const { context, tabs } = fixtures();
    const view = mount(<KitchenSink context={context} tabs={tabs} />);
    await flush();
    try {
      const surface = (
        hook: string,
        value: string,
        uiSurface: string,
      ): Element | null =>
        view.container.querySelector(
          `[data-${hook}="${value}"] [data-ui-surface="${uiSurface}"]`,
        );

      // Each cell exposes the surface it claims.
      expect(surface("kitchen-action-edge", "older-turn", "turn-actions")).not.toBeNull();
      expect(
        surface("kitchen-job-record", "demo-running-silent", "job-card"),
      ).not.toBeNull();
      expect(surface("kitchen-dock", "expanded", "job-dock")).not.toBeNull();

      // Action bar edges.
      const edge = (id: string) =>
        view.container.querySelector(`[data-kitchen-action-edge="${id}"]`);

      const blocked = edge("blocked-reason");
      expect(
        blocked
          ?.querySelector('[data-ui-surface="turn-actions"]')
          ?.getAttribute("data-ui-state"),
      ).toBe("blocked");
      expect(
        blocked?.querySelector('button[aria-label="Stop generation"]'),
      ).not.toBeNull();
      const reason = blocked?.querySelector<HTMLSpanElement>(
        'span[title="The reply is still streaming."]',
      );
      expect(reason).not.toBeNull();
      expect(
        reason?.querySelector<HTMLButtonElement>('button[aria-label="Copy"]')
          ?.disabled,
      ).toBe(true);

      const variants = edge("variants-n");
      expect(variants?.querySelector("[data-variant-control]")).not.toBeNull();
      expect(variants?.querySelector("[data-variant-count]")?.textContent).toBe(
        "1/5",
      );

      const none = edge("no-candidates");
      expect(none?.querySelectorAll("button")).toHaveLength(1);
      expect(
        none
          ?.querySelector('[data-ui-surface="turn-actions"]')
          ?.getAttribute("data-ui-state"),
      ).toBe("idle");
      expect(
        none?.querySelector('button[title="No further actions"]'),
      ).not.toBeNull();

      const older = edge("older-turn");
      expect(
        older?.querySelector('button[aria-label="Regenerate turn"]'),
      ).not.toBeNull();
      expect(
        older
          ?.querySelector('[data-ui-surface="turn-actions"]')
          ?.getAttribute("data-ui-state"),
      ).toBe("idle");

      // Job card edges.
      const card = (id: string) =>
        view.container.querySelector<HTMLElement>(
          `[data-kitchen-job-record="${id}"] [data-ui-surface="job-card"]`,
        );

      const offline = card("demo-network-issue");
      expect(offline?.getAttribute("data-ui-state")).toBe("paused");
      expect(offline?.querySelector("[data-job-paused]")?.textContent).toBe(
        "Waiting for connection",
      );
      expect(offline?.querySelector("[data-job-excerpt]")).toBeNull();
      expect(offline?.querySelector("[data-job-chars]")).toBeNull();

      const silent = card("demo-running-silent");
      expect(silent?.getAttribute("data-ui-state")).toBe("running");
      expect(silent?.querySelector("[data-job-excerpt]")).toBeNull();
      expect(silent?.querySelector("[data-job-chars]")).toBeNull();

      const throttled = card("demo-paused");
      expect(throttled?.getAttribute("data-ui-state")).toBe("paused");
      expect(throttled?.querySelector("[data-job-retry-in]")?.textContent).toBe(
        "Retry in 4s",
      );

      expect(
        card("demo-done")?.querySelector("[data-job-thumbnail]"),
      ).not.toBeNull();
      expect(card("demo-queued")?.querySelector("[data-job-queue]")?.textContent).toBe(
        "Queued #2",
      );
      expect(
        card("demo-failed")?.querySelector("[data-job-attempt]")?.textContent,
      ).toBe("Attempt 2/3");

      // Feed cap: `selectFeed` truncates the 60 local records at MAX_FEED.
      const cap = view.container.querySelector("[data-kitchen-feed-cap]");
      expect(cap?.textContent).toContain("60 records -> 50 cards");
      expect(cap?.querySelectorAll('[data-ui-surface="job-card"]')).toHaveLength(0);
      await act(async () => {
        cap
          ?.querySelector<HTMLButtonElement>("[data-kitchen-feed-cap-toggle]")
          ?.click();
      });
      await flush();
      expect(cap?.querySelectorAll('[data-ui-surface="job-card"]')).toHaveLength(50);

      // Dock states: 3 cards plus the "+2" overflow, then the collapsed pill.
      const expanded = view.container.querySelector<HTMLElement>(
        '[data-kitchen-dock="expanded"] [data-ui-surface="job-dock"]',
      );
      expect(expanded?.getAttribute("data-job-dock")).toBe("expanded");
      expect(expanded?.querySelectorAll("[data-job-card]")).toHaveLength(3);
      expect(expanded?.querySelector("[data-job-more]")?.textContent).toBe("+2");

      const collapsed = view.container.querySelector<HTMLElement>(
        '[data-kitchen-dock="collapsed"] [data-ui-surface="job-dock"]',
      );
      expect(collapsed?.getAttribute("data-job-dock")).toBe("collapsed");
      expect(collapsed?.querySelectorAll("[data-job-card]")).toHaveLength(0);
      expect(collapsed?.querySelector("[data-job-pill]")?.textContent).toBe("3");
    } finally {
      await view.unmount();
    }
  });

  // P4B/R3.3: every cell is stamped with `data-kitchen-*`, so no assertion needs
  // a Mantine class. The collection counts are one selectable fixture over the
  // real workspace, both row heights and the two 60px settings cells are prop
  // views, and the lorebook stage is the real three-pane workspace.
  it("renders the selectable collection counts, row heights, and the real lorebook panes", { timeout: PAGE_TIMEOUT }, async () => {
    const restore = stubVirtualViewport(VIRTUAL_VIEWPORT);
    const { context, tabs } = fixtures();
    const view = mount(<KitchenSink context={context} tabs={tabs} />);
    try {
      await flush();

      const stage = (): Element | null =>
        view.container.querySelector("[data-kitchen-collection]");
      const rowsIn = (node: Element | null): number =>
        node?.querySelectorAll("[data-ui-collection-row]").length ?? -1;
      const choose = async (count: number): Promise<void> => {
        await act(async () => {
          view.container
            .querySelector<HTMLButtonElement>(`[data-kitchen-collection-choice="${count}"]`)
            ?.click();
        });
        await flush();
      };

      expect(view.container.querySelectorAll("[data-kitchen-collection-choice]")).toHaveLength(4);
      expect(view.container.querySelectorAll("[data-kitchen-collection]")).toHaveLength(1);

      await choose(0);
      expect(stage()?.getAttribute("data-kitchen-collection")).toBe("0");
      expect(rowsIn(stage())).toBe(0);
      expect(stage()?.querySelector('[data-ui-state="empty"]')).not.toBeNull();
      expect(stage()?.querySelector("[data-collection-virtual]")).toBeNull();

      // 1 row: split panes at 900 px, the detail footer is the stub slot.
      await choose(1);
      expect(rowsIn(stage())).toBe(1);
      expect(stage()?.getAttribute("data-kitchen-collection-width")).toBe("620");
      expect(stage()?.querySelector("[data-collection-detail-footer]")).not.toBeNull();
      expect(stage()?.querySelector("[data-ui-collection-detail]")).not.toBeNull();

      // 50 rows: still plain rows; the bulk stage preselects a row so the bar
      // (not the footer) shows.
      await choose(50);
      expect(rowsIn(stage())).toBe(50);
      expect(stage()?.querySelector("[data-collection-virtual]")).toBeNull();
      expect(stage()?.querySelector("[data-ui-collection-bulk]")).not.toBeNull();

      // 500 rows: the shipped virtualization, not a test-only branch.
      await choose(500);
      expect(stage()?.getAttribute("data-kitchen-collection-width")).toBe("900");
      expect(stage()?.querySelector("[data-collection-virtual]")).not.toBeNull();
      const rendered = rowsIn(stage());
      const bounded = Math.ceil(VIRTUAL_VIEWPORT / 56) + 2 * VIRTUAL_OVERSCAN + 2;
      expect(rendered).toBeGreaterThan(0);
      expect(rendered).toBeLessThan(500);
      expect(rendered).toBeLessThanOrEqual(bounded);

      const rowHeights = (stamp: string): HTMLElement[] =>
        Array.from(
          view.container.querySelectorAll<HTMLElement>(
            `[data-kitchen-collection-rows="${stamp}"] [data-ui-collection-row]`,
          ),
        );
      expect(rowHeights("56")).toHaveLength(2);
      for (const row of rowHeights("56")) expect(row.style.height).toBe("56px");
      expect(rowHeights("64")).toHaveLength(2);
      for (const row of rowHeights("64")) expect(row.style.height).toBe("64px");

      // The 60px cells are the imported connections views, no fork.
      const connectionRow = view.container.querySelector<HTMLElement>(
        '[data-kitchen-collection-rows="60-connection"] [data-ui-connection-row]',
      );
      expect(connectionRow?.style.height).toBe("60px");
      expect(connectionRow?.querySelectorAll("[data-ui-row-badge]")).toHaveLength(2);
      expect(connectionRow?.querySelector("[data-ui-row-kebab]")).not.toBeNull();

      const cacheHeader = view.container.querySelector<HTMLElement>(
        '[data-kitchen-collection-rows="60-cache-header"] [data-ui-cache-header="kitchen-demo"]',
      );
      expect(cacheHeader?.style.height).toBe("60px");

      // The real three-pane lorebook workspace: books, entries, and a live editor.
      const lorebook = view.container.querySelector("[data-kitchen-lorebook]");
      expect(lorebook?.querySelectorAll("[data-ui-lorebook-pane]")).toHaveLength(3);
      expect(lorebook?.querySelectorAll("[data-ui-lorebook-region]")).toHaveLength(3);
      expect(lorebook?.querySelectorAll("[data-ui-lorebook-book-row]").length).toBeGreaterThan(0);
      expect(lorebook?.querySelectorAll("[data-ui-lorebook-entry-row]").length).toBeGreaterThan(0);
      await waitUntil(
        () => lorebook?.querySelector("[data-ui-lorebook-entry-description]") !== null,
      );
      // Exactly one action region: the entry editor's footer.
      expect(lorebook?.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);

      // The collection and row stages never mount an action region of their own.
      for (const cell of [
        stage(),
        ...Array.from(view.container.querySelectorAll("[data-kitchen-collection-rows]")),
      ]) {
        expect(cell?.querySelectorAll("[data-ui-action-region]")).toHaveLength(0);
      }
    } finally {
      await view.unmount();
      restore();
    }
  });

  // P4B/R3.3: the real guided window body, mounted at its three threshold widths.
  it("mounts the guided window body at 759, 760, and 1100", { timeout: PAGE_TIMEOUT }, async () => {
    const { context, tabs } = fixtures();
    const view = mount(<KitchenSink context={context} tabs={tabs} />);
    try {
      await flush();
      await waitUntil(
        () =>
          view.container.querySelector(
            '[data-kitchen-guided="759"] [data-ui-surface="guided-window"]',
          ) !== null,
      );
      const layoutAt = (width: number): string | null =>
        view.container
          .querySelector(`[data-kitchen-guided="${width}"] [data-guided-layout]`)
          ?.getAttribute("data-guided-layout") ?? null;

      expect(layoutAt(759)).toBe("stacked");
      expect(layoutAt(760)).toBe("narrow");
      expect(layoutAt(1100)).toBe("wide");

      for (const width of [759, 760, 1100]) {
        const stage = view.container.querySelector(`[data-kitchen-guided="${width}"]`);
        expect(stage?.getAttribute("data-kitchen-guided-layout")).toBe(layoutAt(width));
        expect(stage?.querySelectorAll("[data-guided-layout]")).toHaveLength(1);
        expect(
          stage
            ?.querySelector('[data-ui-surface="guided-window"]')
            ?.getAttribute("data-guided-width"),
        ).toBe(String(width));
        // Both panes and the one window footer are the body's own chrome.
        expect(stage?.querySelectorAll("[data-guided-pane]")).toHaveLength(2);
        expect(stage?.querySelector("[data-guided-footer]")).not.toBeNull();
        expect(stage?.querySelector("[data-guided-stepper]")).not.toBeNull();
      }
      // An empty generation session renders no `View requests (N)` jump.
      expect(view.container.querySelector("[data-guided-jump]")).toBeNull();
      expect(view.container.querySelectorAll("[data-kitchen-guided]")).toHaveLength(3);
    } finally {
      await view.unmount();
    }
  });
});
