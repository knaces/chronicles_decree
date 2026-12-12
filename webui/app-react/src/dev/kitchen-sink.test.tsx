// @vitest-environment happy-dom
// Smoke test for the dev-only kitchen sink: every primitive renders on one
// page, the window layer shows its two demo windows, and unmount removes every
// overlay entry it pushed. No drag simulation.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { AppProviders } from "../design/mantine-provider";
import { mergePatch } from "../host/ui-state-client";
import type { RowState, RowStore } from "../host/ui-state-row";
import { overlayStack } from "../shell/overlay-stack";
import { createTabRegistry } from "../shell/tabs/registry";
import { fakeRows, fakeRowStore } from "../test/rows";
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

describe("KitchenSink", () => {
  it("renders every primitive, two demo windows, and leaves no overlay entry behind", async () => {
    const baseline = overlayStack.size();
    const { context, tabs } = fixtures();
    const view = mount(<KitchenSink context={context} tabs={tabs} />);
    await flush();

    expect(view.container.querySelector('[data-ui-surface="kitchen-sink"]')).not.toBeNull();

    const states = [...view.container.querySelectorAll("[data-ui-state]")].map((node) =>
      node.getAttribute("data-ui-state"),
    );
    // `completed` is the ChatStream root's status (8.1); the rest are the
    // state-kit blocks.
    expect(states.sort()).toEqual(["completed", "content", "empty", "error", "loading"]);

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

  it("renders the chat stream section and switches scenario state", async () => {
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

  it("renders the media demo inside a message card with a reserved ratio", async () => {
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

  it("renders the system-rows demo details trigger and no stage scroller", async () => {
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
});
