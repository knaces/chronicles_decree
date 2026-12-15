// @vitest-environment happy-dom
// Nav chrome only: real anchors, one active row, no empty group headers, a
// cancellable navigation, roving keyboard focus, and the compact Select. The
// entry fixture is `visibleSettingsTabs` output, never a hand-written list.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { MantineProvider } from "@mantine/core";
import { settingsPath } from "../host/url";
import { SETTINGS_TAB_MAP, visibleSettingsTabs } from "./tab-map";
import { SETTINGS_NAV_COMPACT_WIDTH, SurfaceNav } from "./surface-nav";
import type { SettingsNavEvent } from "./surface-nav";

const ALL_IDS = SETTINGS_TAB_MAP.map((entry) => entry.id);

const ENTRIES = visibleSettingsTabs({ isAdmin: true, registered: ALL_IDS });

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function mount(tree: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<MantineProvider>{tree}</MantineProvider>);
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

function nav(overrides: Partial<Parameters<typeof SurfaceNav>[0]> = {}): ReactElement {
  return (
    <SurfaceNav
      uiId="react"
      entries={ENTRIES}
      activeId="chat-config"
      isAdmin
      {...overrides}
    />
  );
}

function anchors(container: HTMLElement): HTMLAnchorElement[] {
  return [...container.querySelectorAll<HTMLAnchorElement>("[data-ui-nav-item]")];
}

function keydown(target: Element, key: string): void {
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
}

describe("SurfaceNav", () => {
  it("renders one real anchor per visible entry with the settings href", async () => {
    const view = await mount(nav());
    try {
      expect(view.container.querySelector('[data-ui-surface="settings-nav"]')).not.toBeNull();
      const links = anchors(view.container);
      expect(links).toHaveLength(ENTRIES.length);
      expect(links.map((link) => link.getAttribute("href"))).toEqual(
        ENTRIES.map((entry) => settingsPath("react", entry.id)),
      );
      // Roving tabindex: exactly one tab stop.
      expect(links.filter((link) => link.tabIndex === 0)).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });

  it("marks exactly one row as the current page", async () => {
    const view = await mount(nav({ activeId: "queue" }));
    try {
      const current = view.container.querySelectorAll("[aria-current='page']");
      expect(current).toHaveLength(1);
      expect(current[0].getAttribute("data-ui-nav-item")).toBe("queue");
      expect(current[0].getAttribute("data-ui-active")).toBe("true");
      expect(view.container.querySelectorAll("[data-ui-active]")).toHaveLength(1);
      expect(view.container.querySelector('[data-ui-active="false"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("renders a count badge only for entries that carry a count", async () => {
    const view = await mount(nav({ counts: { queue: 3 } }));
    try {
      const badges = view.container.querySelectorAll("[data-ui-nav-count]");
      expect(badges).toHaveLength(1);
      expect(badges[0].textContent).toBe("3");
      expect(badges[0].closest("[data-ui-nav-item]")?.getAttribute("data-ui-nav-item")).toBe(
        "queue",
      );
    } finally {
      await view.unmount();
    }
  });

  it("never renders a group header for a filtered-empty group", async () => {
    const entries = ENTRIES.filter(
      (entry) => entry.group === "Profile" || entry.group === "Data",
    );
    const view = await mount(nav({ entries }));
    try {
      const headers = [
        ...view.container.querySelectorAll("[data-ui-nav-group]"),
      ].map((header) => header.getAttribute("data-ui-nav-group"));
      expect(headers).toEqual(["Profile", "Data"]);
      expect(view.container.querySelector("[data-ui-nav-group='Generation']")).toBeNull();
      expect(view.container.querySelector("[data-ui-nav-group='Admin']")).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("renders nothing when every entry is filtered out", async () => {
    const view = await mount(nav({ entries: [] }));
    try {
      expect(view.container.querySelector('[data-ui-surface="settings-nav"]')).toBeNull();
      expect(anchors(view.container)).toHaveLength(0);
    } finally {
      await view.unmount();
    }
  });

  it("cancels navigation when onNavigate returns false", async () => {
    const onNavigate = vi.fn((_event: SettingsNavEvent) => false);
    const view = await mount(nav({ onNavigate }));
    try {
      const before = window.location.href;
      const link = anchors(view.container)[0];
      let notCancelled = true;
      await act(async () => {
        notCancelled = link.dispatchEvent(
          new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }),
        );
      });
      expect(notCancelled).toBe(false);
      expect(onNavigate).toHaveBeenCalledTimes(1);
      expect(onNavigate.mock.calls[0][0]).toMatchObject({
        id: "chat-config",
        href: settingsPath("react", "chat-config"),
      });
      expect(window.location.href).toBe(before);
    } finally {
      await view.unmount();
    }
  });

  it("moves roving focus with Up/Down/Home/End", async () => {
    const view = await mount(nav());
    try {
      const links = anchors(view.container);
      const last = links.length - 1;
      await act(async () => {
        links[0].focus();
      });
      expect(document.activeElement).toBe(links[0]);

      await act(async () => {
        keydown(links[0], "ArrowDown");
      });
      expect(document.activeElement).toBe(links[1]);

      await act(async () => {
        keydown(document.activeElement as Element, "ArrowDown");
      });
      expect(document.activeElement).toBe(links[2]);

      await act(async () => {
        keydown(document.activeElement as Element, "End");
      });
      expect(document.activeElement).toBe(links[last]);

      await act(async () => {
        keydown(document.activeElement as Element, "Home");
      });
      expect(document.activeElement).toBe(links[0]);

      await act(async () => {
        keydown(links[0], "ArrowUp");
      });
      expect(document.activeElement).toBe(links[0]);
      expect(links.filter((link) => link.tabIndex === 0)).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });

  it("replaces the list with a searchable Select when compact", async () => {
    const view = await mount(nav({ compact: true }));
    try {
      expect(anchors(view.container)).toHaveLength(0);
      expect(view.container.querySelector("[data-ui-nav-group]")).toBeNull();
      const select = view.container.querySelector<HTMLInputElement>("[role='combobox']");
      expect(select).not.toBeNull();
      expect(select?.value).toBe("Chat Config");
      expect(view.container.querySelector('[data-ui-compact="true"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-surface="settings-nav"]')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("measures the editor root, not its nav column, to choose expanded vs compact", async () => {
    const observed: Element[] = [];
    let emit: ((width: number) => void) | undefined;
    class FakeResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        emit = (width) => {
          callback(
            [{ contentRect: { width } } as ResizeObserverEntry],
            this as unknown as ResizeObserver,
          );
        };
      }
      observe(target: Element): void {
        observed.push(target);
      }
      unobserve(): void {}
      disconnect(): void {}
    }
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
    const view = await mount(
      <div data-ui-editor-root>
        <div data-ui-editor-nav>{nav()}</div>
      </div>,
    );
    try {
      expect(observed).toHaveLength(1);
      expect(observed[0].hasAttribute("data-ui-editor-root")).toBe(true);
      expect(observed[0].hasAttribute("data-ui-editor-nav")).toBe(false);
      expect(anchors(view.container)).toHaveLength(ENTRIES.length);
      expect(view.container.querySelector("[data-ui-nav-group]")).not.toBeNull();

      await act(async () => {
        emit?.(SETTINGS_NAV_COMPACT_WIDTH);
      });
      expect(anchors(view.container)).toHaveLength(ENTRIES.length);
      expect(view.container.querySelector("[data-ui-compact='true']")).toBeNull();

      await act(async () => {
        emit?.(SETTINGS_NAV_COMPACT_WIDTH - 1);
      });
      expect(anchors(view.container)).toHaveLength(0);
      expect(view.container.querySelector("[data-ui-compact='true']")).not.toBeNull();
    } finally {
      globalThis.ResizeObserver = original;
      await view.unmount();
    }
  });

  it("pins the compact threshold at the collection 760px container rule", () => {
    expect(SETTINGS_NAV_COMPACT_WIDTH).toBe(760);
  });
});
