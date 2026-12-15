// @vitest-environment happy-dom
// The global/brand menu (P2 shell, P1 ui-switch): `/uis` is read on open,
// targets render from served UIs, the choice carries the last chat id plus the
// leave-all guard, and a failed `/uis` read leaves the shell intact.

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../design/mantine-provider";
import { flush } from "../test/wait-for";
import { GlobalMenu, parseServedUis, servedUiLabel } from "./global-menu";

const switchUiMock = vi.hoisted(() =>
  vi.fn(
    async (
      _target: string,
      _options?: { chatId?: string; guard?: () => Promise<boolean> },
    ) => true,
  ),
);
vi.mock("../host/ui-switch", () => ({ switchUi: switchUiMock }));

let container: HTMLDivElement | null = null;
let root: Root | null = null;

async function mount(chatId: string | null): Promise<void> {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <AppProviders>
        <GlobalMenu chatId={chatId} />
      </AppProviders>,
    );
  });
}

function trigger(): HTMLButtonElement | null {
  return document.body.querySelector<HTMLButtonElement>('button[aria-label="Global menu"]');
}

function menuItems(): HTMLElement[] {
  return Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'));
}

async function click(element: HTMLElement | null): Promise<void> {
  await act(async () => {
    element?.click();
  });
  await flush();
}

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount();
    });
    root = null;
  }
  container?.remove();
  container = null;
  document.body.innerHTML = "";
  switchUiMock.mockClear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("served UI labels", () => {
  it("keeps the id when the name is absent or the same, else shows both", () => {
    expect(servedUiLabel({ id: "theme-b", name: "" })).toBe("theme-b");
    expect(servedUiLabel({ id: "react", name: "React" })).toBe("react");
    expect(servedUiLabel({ id: "react", name: "Chronicles" })).toBe("Chronicles (react)");
  });

  it("skips malformed /uis rows instead of throwing", () => {
    expect(
      parseServedUis([
        { id: "default", name: "Default", version: "1", entry: "index.html", hasMetadata: true },
        { id: "" },
        "junk",
      ]).map((ui) => ui.id),
    ).toEqual(["default"]);
  });
});

describe("GlobalMenu", () => {
  it("fetches /uis on open and switches to a target with the last chat and leave-all guard", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify([
            {
              id: "default",
              name: "Chronicles Decree",
              version: "1",
              apiVersion: 1,
              entry: "index.html",
              hasMetadata: true,
            },
            {
              id: "theme-b",
              name: "",
              version: "",
              entry: "index.html",
              hasMetadata: false,
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);
    await mount("42");

    await click(trigger());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const switchItem = menuItems().find((item) => /switch ui/i.test(item.textContent ?? ""));
    expect(switchItem).toBeDefined();
    await click(switchItem ?? null);

    const target = menuItems().find((item) => /theme-b/i.test(item.textContent ?? ""));
    expect(target).toBeDefined();
    expect(document.body.querySelector('[role="menu"]')).not.toBeNull();
    await click(target ?? null);

    expect(switchUiMock).toHaveBeenCalledTimes(1);
    const [targetId, options] = switchUiMock.mock.calls[0];
    expect(targetId).toBe("theme-b");
    expect(options?.chatId).toBe("42");
    expect(typeof options?.guard).toBe("function");
    await expect(options?.guard?.()).resolves.toBe(true);
  });

  it("keeps the shell usable when /uis fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network down");
      }),
    );
    await mount(null);

    await click(trigger());
    expect(warn).toHaveBeenCalled();
    const switchItem = menuItems().find((item) => /switch ui/i.test(item.textContent ?? ""));
    expect(switchItem).toBeDefined();
    expect(switchItem?.hasAttribute("disabled")).toBe(true);
    expect(switchUiMock).not.toHaveBeenCalled();
  });
});
