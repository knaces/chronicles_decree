// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppMenu } from "./app-menu";

const storeMock = vi.hoisted(() => ({
  compressorConfig: { enabled: false, rate: 0.6 },
  subscribe: vi.fn(() => () => {}),
}));

vi.mock("../../state/store", () => ({ store: storeMock }));
vi.mock("../../api/client", () => ({
  api: { user: { get: vi.fn(async () => ({ name: "admin" })) } },
}));
vi.mock("../../state/auth", () => ({ auth: { isAdmin: true } }));

import "./landing-menu";

async function mount(): Promise<HTMLElement> {
  const el = document.createElement("landing-menu") as HTMLElement & { updateComplete: Promise<unknown> };
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

function appMenu(el: HTMLElement): AppMenu {
  return el.shadowRoot!.querySelector("app-menu") as AppMenu;
}

function rootLabels(el: HTMLElement): string[] {
  return [...appMenu(el).shadowRoot!.querySelectorAll(".menubar button")]
    .map((b) => b.textContent?.trim() ?? "");
}

function itemButton(el: HTMLElement, label: string): HTMLButtonElement {
  const found = [...appMenu(el).shadowRoot!.querySelectorAll<HTMLButtonElement>("button")]
    .find((b) => b.textContent?.trim().startsWith(label));
  if (!found) throw new Error(`menu item ${label} not found`);
  return found;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("landing menu", () => {
  it("keeps library actions at the top level and nests Users under Settings", async () => {
    const el = await mount();
    const labels = rootLabels(el);
    expect(labels).toEqual(["Search history", "Universes", "Promptbook", "Characters", "Lorebooks", "Settings ▾"]);
    expect(labels).not.toContain("Users");

    itemButton(el, "Settings").click();
    await appMenu(el).updateComplete;
    const panel = appMenu(el).shadowRoot!.querySelector('[data-panel-path="settings"]')!;
    const text = panel.textContent ?? "";
    for (const label of ["Profile", "Generation", "History", "System", "Shared", "Debug", "Users"]) {
      expect(text).toContain(label);
    }
    // The generation panes live in the shared workspace submenu.
    expect(text).not.toContain("Connections");
    itemButton(el, "Generation").click();
    await appMenu(el).updateComplete;
    const panes = appMenu(el).shadowRoot!.querySelector(
      '[data-panel-path="settings|settings:generation"]',
    )!;
    expect(panes.textContent).toContain("Connections");
    expect(panes.textContent).toContain("Global Queue");
    expect(panes.textContent).toContain("Images");
  });

  it("opens Settings on the selected tab", async () => {
    const el = await mount();
    const events: Array<{ tab?: string }> = [];
    el.addEventListener("open-settings", (e) => events.push((e as CustomEvent).detail));
    itemButton(el, "Settings").click();
    await appMenu(el).updateComplete;
    itemButton(el, "Generation").click();
    await appMenu(el).updateComplete;
    itemButton(el, "Images").click();
    expect(events).toEqual([{ tab: "images" }]);
  });

  it("opens user management from the Settings dropdown", async () => {
    const el = await mount();
    let opened = 0;
    el.addEventListener("open-users", () => opened++);
    itemButton(el, "Settings").click();
    await appMenu(el).updateComplete;
    itemButton(el, "Users").click();
    expect(opened).toBe(1);
  });

  it("dispatches library selections", async () => {
    const el = await mount();
    const events: string[] = [];
    el.addEventListener("open-library", (e) => events.push((e as CustomEvent).detail));
    itemButton(el, "Promptbook").click();
    expect(events).toEqual(["promptbook"]);
  });

  it("renders one compact accordion menu on narrow headers", async () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes("max-width: 900px"),
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
    try {
      const el = await mount();
      const menus = [...el.shadowRoot!.querySelectorAll("app-menu")] as AppMenu[];
      expect(menus).toHaveLength(1);
      expect(menus[0].compact).toBe(true);
      expect(menus[0].compactLabel).toBe("Menu");
    } finally {
      window.matchMedia = original;
    }
  });
});
