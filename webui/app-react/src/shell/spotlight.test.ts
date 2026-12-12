// @vitest-environment happy-dom
// Registry behavior plus a render smoke for the shell component: an empty
// registry opened through `spotlight.open()` shows `nothingFound`.

import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { spotlight } from "@mantine/spotlight";
import {
  SpotlightShell,
  clearSpotlightActions,
  registerSpotlightActions,
  resolveSpotlightActions,
  subscribeSpotlight,
} from "./spotlight";
import type { SpotlightAction } from "./spotlight";
import { overlayStack } from "./overlay-stack";

function action(
  id: string,
  label: string,
  overrides: Partial<SpotlightAction> = {},
): SpotlightAction {
  return { id, label, group: "General", run: () => {}, ...overrides };
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

afterEach(async () => {
  clearSpotlightActions();
  overlayStack.clear();
  await act(async () => {
    spotlight.close();
  });
});

describe("spotlight registry", () => {
  it("groups actions in insertion order and drops empty groups", () => {
    registerSpotlightActions("Navigation", [
      action("settings", "Open settings", { group: "Navigation", keywords: ["prefs"] }),
      action("switch", "Switch UI", { group: "Navigation" }),
    ]);
    registerSpotlightActions("Layout", [action("rails", "Toggle left rail", { group: "Layout" })]);

    const groups = resolveSpotlightActions();
    expect(groups.map((group) => group.group)).toEqual(["Navigation", "Layout"]);
    expect(groups[0].actions.map((entry) => entry.id)).toEqual(["settings", "switch"]);
    expect(groups[1].actions.map((entry) => entry.id)).toEqual(["rails"]);
    expect(groups).toBe(resolveSpotlightActions());
  });

  it("replaces a duplicate id instead of appending it", () => {
    registerSpotlightActions("Navigation", [
      action("open", "Open settings", { group: "Navigation" }),
    ]);
    registerSpotlightActions("Navigation", [
      action("open", "Open preferences", { group: "Navigation" }),
    ]);

    const [group] = resolveSpotlightActions();
    expect(group.actions).toHaveLength(1);
    expect(group.actions[0].label).toBe("Open preferences");
  });

  it("disposes only the ids it registered", () => {
    const disposeNavigation = registerSpotlightActions("Navigation", [
      action("settings", "Open settings", { group: "Navigation" }),
    ]);
    const disposeLayout = registerSpotlightActions("Layout", [
      action("rails", "Toggle rails", { group: "Layout" }),
    ]);

    disposeNavigation();
    expect(resolveSpotlightActions().map((group) => group.group)).toEqual(["Layout"]);

    disposeLayout();
    expect(resolveSpotlightActions()).toEqual([]);
  });

  it("notifies subscribers and clears the registry", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeSpotlight(listener);
    const dispose = registerSpotlightActions("Navigation", [
      action("settings", "Open settings", { group: "Navigation" }),
    ]);
    expect(listener).toHaveBeenCalledTimes(1);

    dispose();
    expect(listener).toHaveBeenCalledTimes(2);

    clearSpotlightActions();
    expect(listener).toHaveBeenCalledTimes(3);
    expect(resolveSpotlightActions()).toEqual([]);

    unsubscribe();
    registerSpotlightActions("Layout", [action("rails", "Toggle rails", { group: "Layout" })]);
    expect(listener).toHaveBeenCalledTimes(3);
    clearSpotlightActions();
  });
});

describe("SpotlightShell", () => {
  it("renders nothingFound when opened with no registered actions", async () => {
    clearSpotlightActions();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          h(
            MantineProvider,
            null,
            h(SpotlightShell, { nothingFound: h("span", null, "No matching actions") }),
          ),
        );
      });
      await act(async () => {
        spotlight.open();
      });
      await flush();
      expect(document.body.textContent).toContain("No matching actions");
    } finally {
      await act(async () => {
        spotlight.close();
      });
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });
});

describe("SpotlightShell overlay entry", () => {
  async function mountShell(): Promise<{ root: Root; container: HTMLDivElement }> {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    await act(async () => {
      root.render(h(MantineProvider, null, h(SpotlightShell)));
    });
    return { root, container };
  }

  async function unmountShell(view: { root: Root; container: HTMLDivElement }): Promise<void> {
    await act(async () => {
      spotlight.close();
    });
    await act(async () => {
      view.root.unmount();
    });
    view.container.remove();
  }

  it("pushes one spotlight entry on open and removes it on close", async () => {
    const view = await mountShell();
    try {
      expect(overlayStack.size()).toBe(0);

      await act(async () => {
        spotlight.open();
      });
      await flush();
      expect(overlayStack.size()).toBe(1);
      expect(overlayStack.top()?.kind).toBe("spotlight");

      await act(async () => {
        spotlight.close();
      });
      await flush();
      expect(overlayStack.size()).toBe(0);
    } finally {
      await unmountShell(view);
    }
  });

  it("outranks a dialog that was pushed before the spotlight opened", async () => {
    const view = await mountShell();
    const dialogId = overlayStack.push({ kind: "dialog", onEsc: vi.fn() });
    try {
      await act(async () => {
        spotlight.open();
      });
      await flush();

      expect(overlayStack.top()?.kind).toBe("spotlight");
      expect(overlayStack.isTop(dialogId)).toBe(false);

      await act(async () => {
        spotlight.close();
      });
      await flush();
      expect(overlayStack.top()?.id).toBe(dialogId);
    } finally {
      overlayStack.remove(dialogId);
      await unmountShell(view);
    }
  });
});
