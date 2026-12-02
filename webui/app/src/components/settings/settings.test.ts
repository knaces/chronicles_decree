// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

// The workspace wiring is what this suite pins; the panes themselves have
// their own suites, so they are lightweight custom-element stubs here.
function stubElement(tag: string): void {
  if (!customElements.get(tag)) customElements.define(tag, class extends HTMLElement {});
}
vi.mock("./settings-connections", () => {
  stubElement("settings-connections");
  return {};
});
vi.mock("./settings-defaults", () => {
  stubElement("settings-defaults");
  return {};
});
vi.mock("./settings-generation", () => {
  stubElement("settings-generation");
  return {};
});
vi.mock("./settings-images", () => {
  stubElement("settings-images");
  return {};
});
vi.mock("./settings-profile", () => {
  stubElement("settings-profile");
  return {};
});

import "./settings";
import type { SettingsScreen } from "./settings";
import type { SettingsTab } from "./settings-tabs";

async function mount(initialTab: SettingsTab | ""): Promise<SettingsScreen> {
  const el = document.createElement("settings-screen") as SettingsScreen;
  el.initialTab = initialTab;
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

function paneTags(el: SettingsScreen): string[] {
  return [
    "settings-connections",
    "settings-defaults",
    "settings-generation",
    "settings-images",
  ].filter((tag) => el.shadowRoot!.querySelector(tag) !== null);
}

function tabsHost(el: SettingsScreen, id: string): HTMLElement {
  const host = el.shadowRoot!.querySelector<HTMLElement>(`#${id}`);
  if (!host) throw new Error(`${id} tabs not found`);
  return host;
}

function workspaceButton(el: SettingsScreen, label: string): HTMLButtonElement {
  const host = tabsHost(el, "workspace-tabs");
  const buttons = [
    ...host.shadowRoot!.querySelectorAll<HTMLButtonElement>("button[role='tab']"),
  ];
  const found = buttons.find((button) => button.textContent?.trim() === label);
  if (!found) throw new Error(`workspace button ${label} not found`);
  return found;
}

function activeStripTab(el: SettingsScreen): string {
  const host = tabsHost(el, "settings-tabs");
  return host.shadowRoot!.querySelector<HTMLButtonElement>("button.active")?.textContent?.trim() ?? "";
}

function headerTitle(el: SettingsScreen): string {
  return el.shadowRoot!.querySelector("header strong")?.textContent?.trim() ?? "";
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("settings generation workspace", () => {
  it("opens a legacy connections/image tab inside the workspace", async () => {
    const images = await mount("images");
    expect(paneTags(images)).toEqual(["settings-images"]);
    expect(headerTitle(images)).toBe("Generation");
    expect(activeStripTab(images)).toBe("");
    expect(workspaceButton(images, "Images").getAttribute("aria-selected")).toBe("true");
    expect(
      images.shadowRoot!.querySelector(".workspace-flow")?.textContent,
    ).toContain("connections");
    document.body.innerHTML = "";

    const connections = await mount("connections");
    expect(paneTags(connections)).toEqual(["settings-connections"]);
    expect(workspaceButton(connections, "Connections").getAttribute("aria-selected")).toBe("true");
  });

  it("keeps the old Global Queue deep link on the queue pane", async () => {
    const el = await mount("generation");
    expect(paneTags(el)).toEqual(["settings-generation"]);
    expect(workspaceButton(el, "Global Queue").getAttribute("aria-selected")).toBe("true");
    // The queue is a form pane, so it does not take the connections fill layout.
    expect(el.shadowRoot!.querySelector("main")!.classList.contains("fill")).toBe(false);
  });

  it("switches panes without leaving the screen", async () => {
    const el = await mount("connections");
    expect(el.shadowRoot!.querySelector("main")!.classList.contains("fill")).toBe(true);
    workspaceButton(el, "Global Queue").click();
    await el.updateComplete;
    expect(paneTags(el)).toEqual(["settings-generation"]);
    expect(el.shadowRoot!.querySelector("main")!.classList.contains("fill")).toBe(false);
    workspaceButton(el, "Images").click();
    await el.updateComplete;
    expect(paneTags(el)).toEqual(["settings-images"]);
    // The workspace is its own page, so no Settings tab is highlighted.
    expect(headerTitle(el)).toBe("Generation");
    expect(activeStripTab(el)).toBe("");
    workspaceButton(el, "Connections").click();
    await el.updateComplete;
    expect(paneTags(el)).toEqual(["settings-connections"]);
  });

  it("opens the defaults pane from a hint link event", async () => {
    const el = await mount("profile");
    const profile = el.shadowRoot!.querySelector("settings-profile")!;
    profile.dispatchEvent(
      new CustomEvent("open-generation-pane", {
        detail: "defaults",
        bubbles: true,
        composed: true,
      }),
    );
    await el.updateComplete;
    expect(paneTags(el)).toEqual(["settings-defaults"]);
    expect(headerTitle(el)).toBe("Generation");
    expect(workspaceButton(el, "Defaults").getAttribute("aria-selected")).toBe("true");
  });

  it("does not put a pane id in the top-level strip", async () => {
    const el = await mount("profile");
    const labels = [
      ...tabsHost(el, "settings-tabs").shadowRoot!.querySelectorAll<HTMLButtonElement>(
        "button[role='tab']",
      ),
    ].map((button) => button.textContent?.trim() ?? "");
    expect(headerTitle(el)).toBe("Settings");
    expect(labels).not.toContain("Generation");
    expect(labels).not.toContain("Connections");
    expect(labels).not.toContain("Global Queue");
    expect(labels).not.toContain("Images");
    // Non-generation tabs still render directly.
    expect(el.shadowRoot!.querySelector("settings-profile")).not.toBeNull();
    expect(el.shadowRoot!.querySelector(".workspace")).toBeNull();
  });
});
