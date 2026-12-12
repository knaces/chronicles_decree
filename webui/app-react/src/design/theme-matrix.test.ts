// @vitest-environment happy-dom
import { act, createElement } from "react";
import type { ElementType, ReactElement, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Alert, Button, Text, TextInput } from "@mantine/core";
import { spotlight } from "@mantine/spotlight";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "./mantine-provider";
import { COLOR_SCHEMES, SIZE_PRESETS, normalizeUiConfig } from "./ui-config";
import type { ColorScheme, SizePreset } from "./ui-config";
import { createRowStore } from "../host/ui-state-row";
import type { RowStore } from "../host/ui-state-row";
import type { UIStateClient } from "../host/ui-state-client";
import { mirrorKey } from "../host/ui-state-mirror";
import { memoryStorage } from "../test/rows";
import {
  clearSpotlightActions,
  registerSpotlightActions,
  resolveSpotlightActions,
} from "../shell/spotlight";

const PRESETS: SizePreset[] = ["compact", "comfortable", "spacious"];

// Both font settings at their extremes; the prose line height rides along.
const FONT_EXTREMES = [
  { fontBody: 11, fontChat: 11, lineHeight: 0 },
  { fontBody: 22, fontChat: 28, lineHeight: 2.2 },
];

function fakeStore(namespace: string, key: string, value: unknown) {
  const writes = { set: vi.fn(), patch: vi.fn(), flush: vi.fn(async () => {}) };
  const store = {
    address: { namespace, key, scope: "ui" },
    getState: () => ({
      value,
      revision: 0,
      schemaVersion: 1,
      pending: false,
      status: "idle" as const,
    }),
    subscribe: () => () => {},
    rehydrate: () => {},
    applyRemote: () => {},
    destroy: () => {},
    ...writes,
  };
  return { store: store as unknown as RowStore, writes };
}

// Mantine's polymorphic components do not satisfy createElement's overloads.
function el(component: unknown, props: Record<string, unknown>, ...children: ReactNode[]) {
  return createElement(component as ElementType<Record<string, unknown>>, props, ...children);
}

function probe(scheme: ColorScheme, preset: SizePreset) {
  return createElement(
    "div",
    { "data-ui-probe": `${scheme}-${preset}` },
    el(Button, {}, "Send"),
    el(Text, {}, "Body text"),
    el(TextInput, { placeholder: "Type" }),
    el(Alert, { title: "Alert" }, "Detail"),
  );
}

async function render(node: ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(node);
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

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** Real mirror-backed store for the corrupt-mirror boot case. */
function realThemeStore(initial: Record<string, string> = {}) {
  const queue = vi.fn();
  const client = { queue, async flush() {} } as unknown as UIStateClient;
  const store = createRowStore({
    uiId: "react",
    namespace: "theme",
    key: "active",
    client,
    storage: memoryStorage(initial),
  });
  store.rehydrate();
  return { store, queue };
}

function tokens(): string {
  return document.getElementById("ui-tokens")?.textContent ?? "";
}

describe("theme matrix through the provider", () => {
  for (const scheme of COLOR_SCHEMES) {
    for (const preset of PRESETS) {
      for (const extreme of FONT_EXTREMES) {
        const label = `${scheme}/${preset}/${extreme.fontBody}-${extreme.fontChat}`;
        it(`renders ${label} without writes`, async () => {
          const config = normalizeUiConfig({
            colorScheme: scheme,
            sizePreset: preset,
            fontBody: extreme.fontBody,
            fontChat: extreme.fontChat,
            lineHeight: extreme.lineHeight,
          });
          const theme = fakeStore("theme", "active", {
            activeId: "default",
            themes: [{ id: "default", name: "Default", config }],
          });
          const prefs = fakeStore("prefs", "safeMode", false);

          const view = await render(
            createElement(
              AppProviders,
              { themeStore: theme.store, safeModeStore: prefs.store },
              probe(scheme, preset),
            ),
          );

          try {
            expect(view.container.querySelector("[data-ui-probe]")).not.toBeNull();
            const text = tokens();
            expect(text).toContain(`--ui-bg: ${config.colors.bg};`);
            expect(text).toContain(`--ui-text: ${config.colors.text};`);
            expect(text).toContain(`--ui-font-body: ${extreme.fontBody}px;`);
            expect(text).toContain(`--ui-font-chat: ${extreme.fontChat}px;`);
            expect(text).toContain(
              `--ui-line-height: ${extreme.lineHeight > 0 ? String(extreme.lineHeight) : "normal"};`,
            );
            const factor = SIZE_PRESETS[preset].spacingFactor;
            expect(text).toContain(`--ui-space-1: ${Math.max(1, Math.round(4 * factor))}px;`);
            expect(document.documentElement.hasAttribute("data-ui-contrast")).toBe(
              scheme === "contrast",
            );
            expect(theme.writes.set).not.toHaveBeenCalled();
            expect(theme.writes.patch).not.toHaveBeenCalled();
            expect(theme.writes.flush).not.toHaveBeenCalled();
            expect(prefs.writes.set).not.toHaveBeenCalled();
            expect(prefs.writes.patch).not.toHaveBeenCalled();
            expect(prefs.writes.flush).not.toHaveBeenCalled();
          } finally {
            await view.unmount();
          }
        });
      }
    }
  }
});

describe("provider fallbacks", () => {
  it("renders shipped defaults for a missing theme row and a missing prefs row", async () => {
    const view = await render(createElement(AppProviders, null, probe("dark", "comfortable")));
    try {
      expect(tokens()).toContain("--ui-font-body: 14px;");
      expect(tokens()).toContain("--ui-bg: #14161a;");
      expect(document.documentElement.hasAttribute("data-ui-contrast")).toBe(false);
      expect(view.container.querySelector("[data-ui-probe]")).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("applies custom css in the ui-overrides layer unless safe mode is on", async () => {
    const config = normalizeUiConfig({ customCss: ".x { color: red; }" });
    const value = {
      activeId: "default",
      themes: [{ id: "default", name: "Default", config }],
    };

    const on = await render(
      createElement(
        AppProviders,
        {
          themeStore: fakeStore("theme", "active", value).store,
          safeModeStore: fakeStore("prefs", "safeMode", false).store,
        },
        probe("dark", "comfortable"),
      ),
    );
    try {
      const custom = document.getElementById("ui-custom")?.textContent ?? "";
      expect(custom.startsWith("@layer ui-overrides {")).toBe(true);
      expect(custom).toContain(".x { color: red; }");
    } finally {
      await on.unmount();
    }

    const off = await render(
      createElement(
        AppProviders,
        {
          themeStore: fakeStore("theme", "active", value).store,
          safeModeStore: fakeStore("prefs", "safeMode", true).store,
        },
        probe("dark", "comfortable"),
      ),
    );
    try {
      expect(document.getElementById("ui-custom")?.textContent).toBe("");
    } finally {
      await off.unmount();
    }
  });
});

describe("provider mirror edges", () => {
  it("renders the first item when the stored activeId dangles, with zero writes", async () => {
    const theme = fakeStore("theme", "active", {
      activeId: "gone",
      themes: [
        { id: "first", name: "First", config: normalizeUiConfig({ colorScheme: "light" }) },
        { id: "second", name: "Second", config: normalizeUiConfig({ colorScheme: "contrast" }) },
      ],
    });

    const view = await render(
      createElement(AppProviders, { themeStore: theme.store }, probe("light", "comfortable")),
    );
    try {
      expect(tokens()).toContain("--ui-bg: #f6f7f9;");
      expect(document.documentElement.hasAttribute("data-ui-contrast")).toBe(false);
      expect(theme.writes.set).not.toHaveBeenCalled();
      expect(theme.writes.patch).not.toHaveBeenCalled();
      expect(theme.writes.flush).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }
  });

  it("boots shipped defaults from a corrupt theme mirror without throwing", async () => {
    const key = mirrorKey("react", "theme", "active", "ui");
    const { store, queue } = realThemeStore({ [key]: "{not json" });
    expect(store.getState().value).toBeUndefined();

    const view = await render(
      createElement(AppProviders, { themeStore: store }, probe("dark", "comfortable")),
    );
    try {
      expect(tokens()).toContain("--ui-bg: #14161a;");
      expect(tokens()).toContain("--ui-font-body: 14px;");
      expect(queue).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }
    expect(queue).not.toHaveBeenCalled();
  });
});

describe("provider spotlight", () => {
  afterEach(async () => {
    clearSpotlightActions();
    await act(async () => {
      spotlight.close();
    });
  });

  it("mounts SpotlightShell over the shared registry", async () => {
    const view = await render(createElement(AppProviders, null, probe("dark", "comfortable")));
    try {
      await act(async () => {
        registerSpotlightActions("Test", [
          { id: "test-open", label: "Test Spotlight Action", group: "Test", run: () => {} },
        ]);
      });
      expect(
        resolveSpotlightActions().some((group) =>
          group.actions.some((entry) => entry.label === "Test Spotlight Action"),
        ),
      ).toBe(true);

      await act(async () => {
        spotlight.open();
      });
      await flush();
      expect(document.body.textContent).toContain("Test Spotlight Action");

      // The exit transition (200ms) unmounts the content after `close()`.
      // Bounded wait rather than a fixed sleep: the transition timer runs next
      // to other suite workers, so a 300 ms deadline is machine-dependent.
      await act(async () => {
        spotlight.close();
        await vi.waitFor(
          () => expect(document.body.textContent).not.toContain("Test Spotlight Action"),
          { timeout: 5000 },
        );
      });
      expect(document.body.textContent).not.toContain("Test Spotlight Action");
    } finally {
      await view.unmount();
    }
  });
});
