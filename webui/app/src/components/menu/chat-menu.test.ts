// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppMenu } from "./app-menu";

const storeMock = vi.hoisted(() => ({
  compressorConfig: { enabled: false, rate: 0.6 },
  chatInfo: { universe: "CYOA", scenario: "pokemon" },
  activeChatId: 1 as number | null,
  subscribe: vi.fn(() => () => {}),
}));

vi.mock("../../state/store", () => ({ store: storeMock }));
vi.mock("../../state/auth", () => ({ auth: { isAdmin: true } }));

import "./chat-menu";

async function mount(): Promise<HTMLElement & { updateComplete: Promise<unknown> }> {
  const el = document.createElement("chat-menu") as HTMLElement & { updateComplete: Promise<unknown> };
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

function appMenu(el: HTMLElement): AppMenu {
  return el.shadowRoot!.querySelector("app-menu:not(.more)") as AppMenu;
}

function moreMenu(el: HTMLElement): AppMenu {
  return el.shadowRoot!.querySelector("app-menu.more") as AppMenu;
}

function itemButton(el: HTMLElement, label: string): HTMLButtonElement {
  const found = [...appMenu(el).shadowRoot!.querySelectorAll<HTMLButtonElement>("button")]
    .find((b) => b.textContent?.trim().startsWith(label));
  if (!found) throw new Error(`menu item ${label} not found`);
  return found;
}

function directGlobalLabels(el: HTMLElement): string[] {
  const panel = globalPanel(el);
  return [...panel.children]
    .map((child) => child.querySelector("button")?.textContent?.trim() ?? child.textContent?.trim() ?? "")
    .filter(Boolean);
}

function globalPanel(el: HTMLElement): HTMLElement {
  return appMenu(el).shadowRoot!.querySelector('[data-panel-path="global"]') as HTMLElement;
}

function compressor(el: HTMLElement): HTMLElement & { updateComplete: Promise<unknown> } {
  const control = globalPanel(el).querySelector("compress-control") as
    | (HTMLElement & { updateComplete: Promise<unknown> })
    | null;
  if (!control) throw new Error("compress control not found");
  return control;
}

async function openGlobal(el: HTMLElement): Promise<void> {
  itemButton(el, "Global").click();
  await appMenu(el).updateComplete;
}

afterEach(() => {
  document.body.innerHTML = "";
  storeMock.compressorConfig = { enabled: false, rate: 0.6 };
  storeMock.activeChatId = 1;
});

describe("chat menu", () => {
  it("nests Settings and Users inside the Global dropdown", async () => {
    const el = await mount();
    await openGlobal(el);
    const direct = directGlobalLabels(el);
    expect(direct.some((label) => label.startsWith("Close chat"))).toBe(false);
    expect(direct.some((label) => label.startsWith("Universes"))).toBe(true);
    expect(direct.some((label) => label.startsWith("Settings"))).toBe(true);
    expect(direct.some((label) => label.startsWith("Users"))).toBe(false);

    itemButton(el, "Settings").click();
    await appMenu(el).updateComplete;
    const settingsPanel = appMenu(el).shadowRoot!.querySelector('[data-panel-path="global|settings"]')!;
    expect(settingsPanel.textContent).toContain("Users");
    expect(settingsPanel.textContent).toContain("History");
  });

  it("orders Global as Generation, libraries, Settings, Debug, then Compress", async () => {
    const el = await mount();
    await openGlobal(el);
    const labels = directGlobalLabels(el);
    const index = (prefix: string) => labels.findIndex((label) => label.startsWith(prefix));
    expect(labels[0].startsWith("Generation")).toBe(true);
    expect(index("Universes")).toBeGreaterThan(0);
    expect(index("Settings")).toBeGreaterThan(index("Universes"));
    expect(index("Debug")).toBeGreaterThan(index("Settings"));
    expect([...globalPanel(el).children].at(-1)?.querySelector("compress-control")).toBeTruthy();
    expect(index("Generation")).toBeLessThan(index("Universes"));
  });

  it("opens a Generation pane from its top-level submenu", async () => {
    const el = await mount();
    const events: Array<{ tab?: string }> = [];
    el.addEventListener("open-settings", (e) => events.push((e as CustomEvent).detail));
    await openGlobal(el);
    itemButton(el, "Generation").click();
    await appMenu(el).updateComplete;
    itemButton(el, "Global Queue").click();
    expect(events).toEqual([{ tab: "queue" }]);
  });

  it("opens the context inspector from the main menu bar", async () => {
    const el = await mount();
    let opened = 0;
    el.addEventListener("open-context", () => opened++);
    await openGlobal(el);
    expect(directGlobalLabels(el).some((label) => label.startsWith("Context"))).toBe(false);
    const bar = [...el.shadowRoot!.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Context",
    );
    bar?.click();
    expect(opened).toBe(1);
  });

  it("opens history search from the main menu bar", async () => {
    const el = await mount();
    let opened = 0;
    el.addEventListener("open-history-search", () => opened++);
    const bar = [...el.shadowRoot!.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Search",
    );
    bar?.click();
    expect(opened).toBe(1);
  });

  it("opens Settings on a nested tab", async () => {    const el = await mount();
    const events: Array<{ tab?: string }> = [];
    el.addEventListener("open-settings", (e) => events.push((e as CustomEvent).detail));
    await openGlobal(el);
    itemButton(el, "Settings").click();
    await appMenu(el).updateComplete;
    itemButton(el, "History").click();
    expect(events).toEqual([{ tab: "history" }]);
  });

  it("opens the debug terminal from the Global submenu", async () => {
    const el = await mount();
    const events: Array<{ tab?: string } | undefined> = [];
    el.addEventListener("open-debug-window", (e) => events.push((e as CustomEvent).detail));
    await openGlobal(el);
    itemButton(el, "Debug").click();
    await appMenu(el).updateComplete;
    itemButton(el, "Terminal").click();
    expect(events).toEqual([{ tab: "terminal" }]);
  });

  it("keeps Global open while toggling the compressor", async () => {
    const el = await mount();
    let toggled = 0;
    el.addEventListener("toggle-compressor", () => toggled++);
    await openGlobal(el);
    const control = compressor(el);
    await control.updateComplete;
    control.shadowRoot!.querySelector("button")!.click();
    await appMenu(el).updateComplete;
    expect(toggled).toBe(1);
    expect(globalPanel(el)).toBeTruthy();
  });

  it("keeps Global open while changing the compressor rate", async () => {
    storeMock.compressorConfig.enabled = true;
    const el = await mount();
    const rates: number[] = [];
    el.addEventListener("compressor-rate", (e) => rates.push((e as CustomEvent).detail));
    await openGlobal(el);
    const control = compressor(el);
    await control.updateComplete;
    const slider = control.shadowRoot!.querySelector("ui-slider") as HTMLElement;
    const input = slider.shadowRoot!.querySelector('input[type="range"]') as HTMLInputElement;
    expect(input).toBeTruthy();
    input.value = "75";
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await appMenu(el).updateComplete;
    expect(rates).toEqual([0.75]);
    expect(globalPanel(el)).toBeTruthy();
  });

  it("mirrors the action buttons in a More menu for narrow headers", async () => {
    const el = await mount();
    const actions = el.shadowRoot!.querySelector(".actions")!;
    expect(actions.querySelectorAll("button")).toHaveLength(6);

    const more = moreMenu(el);
    const trigger = [...more.shadowRoot!.querySelectorAll("button")].find((b) =>
      b.textContent?.trim().startsWith("More"),
    )!;
    trigger.click();
    await more.updateComplete;
    const panel = more.shadowRoot!.querySelector('[data-panel-path="more"]')!;
    for (const label of [
      "Chat settings",
      "Context",
      "Search history",
      "Lorebooks",
      "Party panel",
      "Activity panel",
    ]) {
      expect(panel.textContent).toContain(label);
    }
  });

  it("runs the same commands from the More menu", async () => {
    const el = await mount();
    let opened = 0;
    el.addEventListener("open-context", () => opened++);
    const more = moreMenu(el);
    [...more.shadowRoot!.querySelectorAll("button")]
      .find((b) => b.textContent?.trim().startsWith("More"))!
      .click();
    await more.updateComplete;
    [...more.shadowRoot!.querySelectorAll<HTMLButtonElement>('[data-panel-path="more"] button')]
      .find((b) => b.textContent?.trim().startsWith("Context"))!
      .click();
    expect(opened).toBe(1);
  });

  it("disables chat-only actions in More when no chat is open", async () => {
    storeMock.activeChatId = null;
    const el = await mount();
    const more = moreMenu(el);
    [...more.shadowRoot!.querySelectorAll("button")]
      .find((b) => b.textContent?.trim().startsWith("More"))!
      .click();
    await more.updateComplete;
    const item = (id: string) =>
      more.shadowRoot!.querySelector<HTMLButtonElement>(`[data-panel-path="more"] [data-menu-id="${id}"]`)!;
    expect(item("chat-settings").disabled).toBe(true);
    expect(item("context").disabled).toBe(true);
    expect(item("lorebooks").disabled).toBe(false);
  });
});
