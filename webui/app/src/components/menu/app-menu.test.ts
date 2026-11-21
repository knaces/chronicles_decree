// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import "./app-menu";
import type { AppMenu } from "./app-menu";
import type { MenuItem } from "./types";

async function settle(el: AppMenu): Promise<void> {
  await el.updateComplete;
  await new Promise((resolve) => setTimeout(resolve, 0));
  await el.updateComplete;
}

async function mount(items: MenuItem[]): Promise<AppMenu> {
  const el = document.createElement("app-menu") as AppMenu;
  el.items = items;
  document.body.appendChild(el);
  await settle(el);
  return el;
}

function button(el: AppMenu, label: string): HTMLButtonElement {
  const found = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>("button")]
    .find((b) => b.textContent?.trim().startsWith(label));
  if (!found) throw new Error(`button ${label} not found`);
  return found;
}

function rootItems(): MenuItem[] {
  return [
    { id: "plain", label: "Plain" },
    {
      id: "settings",
      label: "Settings",
      children: [
        { id: "profile", label: "Profile" },
        {
          id: "nested",
          label: "Nested",
          children: [{ id: "deep", label: "Deep" }],
        },
        { id: "disabled", label: "Disabled", disabled: true },
        { kind: "separator" },
        {
          kind: "custom",
          id: "custom",
          render: () => {
            const node = document.createElement("button");
            node.textContent = "custom action";
            node.id = "custom-action";
            return node;
          },
        },
      ],
    },
    { id: "right", label: "Right", align: "right", children: [{ id: "r1", label: "R1" }] },
  ];
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("app-menu", () => {
  it("opens and closes a root dropdown on click", async () => {
    const el = await mount(rootItems());
    const settings = button(el, "Settings");
    settings.click();
    await settle(el);
    expect(el.shadowRoot!.querySelector('[data-panel-path="settings"]')).toBeTruthy();
    expect(settings.getAttribute("aria-expanded")).toBe("true");

    settings.click();
    await settle(el);
    expect(el.shadowRoot!.querySelector('[data-panel-path="settings"]')).toBeNull();
  });

  it("marks submenu-bearing panels so nesting is not clipped", async () => {
    const el = await mount(rootItems());
    button(el, "Settings").click();
    await settle(el);
    const panel = el.shadowRoot!.querySelector('[data-panel-path="settings"]')!;
    expect(panel.classList.contains("has-children")).toBe(true);
    expect(panel.classList.contains("leaf")).toBe(false);

    button(el, "Nested").click();
    await settle(el);
    const nested = el.shadowRoot!.querySelector('[data-panel-path="settings|nested"]')!;
    expect(nested.classList.contains("leaf")).toBe(true);
    expect(nested.classList.contains("has-children")).toBe(false);
  });

  it("puts panels in the top layer so ancestors cannot clip them", async () => {
    const el = await mount(rootItems());
    button(el, "Settings").click();
    await settle(el);
    const panel = el.shadowRoot!.querySelector('[data-panel-path="settings"]')!;
    expect(panel.getAttribute("popover")).toBe("manual");
  });

  it("opens a root dropdown on hover while another is open", async () => {
    const el = await mount(rootItems());
    button(el, "Settings").click();
    await settle(el);
    const rightRoot = button(el, "Right").closest(".root")!;
    rightRoot.dispatchEvent(new MouseEvent("mouseenter"));
    await new Promise((resolve) => setTimeout(resolve, 100));
    await settle(el);
    expect(el.shadowRoot!.querySelector('[data-panel-path="right"]')).toBeTruthy();
    expect(el.shadowRoot!.querySelector('[data-panel-path="settings"]')).toBeNull();
  });

  it("opens a submenu on hover and closes it after a leave delay", async () => {
    const el = await mount(rootItems());
    button(el, "Settings").click();
    await settle(el);
    const nested = button(el, "Nested").closest(".sub-wrap")!;
    nested.dispatchEvent(new MouseEvent("mouseenter"));
    await new Promise((resolve) => setTimeout(resolve, 100));
    await settle(el);
    expect(el.shadowRoot!.querySelector('[data-panel-path="settings|nested"]')).toBeTruthy();

    nested.dispatchEvent(new MouseEvent("mouseleave"));
    await new Promise((resolve) => setTimeout(resolve, 100));
    await settle(el);
    expect(el.shadowRoot!.querySelector('[data-panel-path="settings|nested"]')).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 120));
    await settle(el);
    expect(el.shadowRoot!.querySelector('[data-panel-path="settings|nested"]')).toBeNull();
  });

  it("opens a submenu on click and emits the selected leaf path", async () => {
    const el = await mount(rootItems());
    const events: Array<{ id: string; path: string[] }> = [];
    el.addEventListener("menu-select", (e) => {
      events.push((e as CustomEvent).detail);
    });
    button(el, "Settings").click();
    await settle(el);
    button(el, "Nested").click();
    await settle(el);
    expect(el.shadowRoot!.querySelector('[data-panel-path="settings|nested"]')).toBeTruthy();
    button(el, "Deep").click();
    await settle(el);
    expect(events).toEqual([{ id: "deep", path: ["settings", "nested", "deep"], item: expect.anything() }]);
    expect(el.shadowRoot!.querySelector(".panel")).toBeNull();
  });

  it("ignores disabled items", async () => {
    const el = await mount(rootItems());
    const events: string[] = [];
    el.addEventListener("menu-select", (e) => events.push((e as CustomEvent).detail.id));
    button(el, "Settings").click();
    await settle(el);
    button(el, "Disabled").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await settle(el);
    expect(events).toEqual([]);
  });

  it("skips disabled items when arrowing", async () => {
    const el = await mount(rootItems());
    button(el, "Settings").click();
    await settle(el);
    const nested = button(el, "Nested");
    nested.focus();
    nested.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    await settle(el);
    const active = el.shadowRoot!.activeElement as HTMLElement | null;
    expect(active?.textContent?.trim()).toBe("Profile");
  });

  it("keeps the menu open when custom content is clicked", async () => {
    const el = await mount(rootItems());
    button(el, "Settings").click();
    await settle(el);
    const custom = el.shadowRoot!.querySelector("#custom-action") as HTMLButtonElement;
    custom.click();
    await settle(el);
    expect(el.shadowRoot!.querySelector('[data-panel-path="settings"]')).toBeTruthy();
  });

  it("closes on outside click", async () => {
    const el = await mount(rootItems());
    button(el, "Settings").click();
    await settle(el);
    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await settle(el);
    expect(el.shadowRoot!.querySelector(".panel")).toBeNull();
  });

  it("closes the deepest menu on Escape", async () => {
    const el = await mount(rootItems());
    button(el, "Settings").click();
    await settle(el);
    button(el, "Nested").click();
    await settle(el);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle(el);
    expect(el.shadowRoot!.querySelector('[data-panel-path="settings|nested"]')).toBeNull();
    expect(el.shadowRoot!.querySelector('[data-panel-path="settings"]')).toBeTruthy();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle(el);
    expect(el.shadowRoot!.querySelector(".panel")).toBeNull();
  });

  it("opens a submenu with ArrowRight", async () => {
    const el = await mount(rootItems());
    button(el, "Settings").click();
    await settle(el);
    button(el, "Nested").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    await settle(el);
    expect(el.shadowRoot!.querySelector('[data-panel-path="settings|nested"]')).toBeTruthy();
  });

  it("applies right alignment and danger styling", async () => {
    const el = await mount([
      {
        id: "danger",
        label: "Danger",
        align: "right",
        children: [{ id: "boom", label: "Boom", danger: true }],
      },
    ]);
    button(el, "Danger").click();
    await settle(el);
    const panel = el.shadowRoot!.querySelector('[data-panel-path="danger"]')!;
    expect(panel.classList.contains("align-right")).toBe(true);
    button(el, "Boom");
    expect(el.shadowRoot!.querySelector(".item.danger")).toBeTruthy();
  });

  it("exposes stable menu ids for host and panel items", async () => {
    const el = await mount(rootItems());
    expect(el.shadowRoot!.querySelector('[data-menu-id="settings"]')).toBeTruthy();
    button(el, "Settings").click();
    await settle(el);
    expect(el.shadowRoot!.querySelector('[data-menu-id="profile"]')).toBeTruthy();
  });

  it("restores focus to the root trigger when Escape closes the menu", async () => {
    const el = await mount(rootItems());
    const settings = button(el, "Settings");
    settings.focus();
    settings.click();
    await settle(el);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle(el);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    expect(el.shadowRoot!.activeElement).toBe(settings);
  });

  it("closes when the viewport resizes", async () => {
    const el = await mount(rootItems());
    button(el, "Settings").click();
    await settle(el);
    window.dispatchEvent(new Event("resize"));
    await settle(el);
    expect(el.shadowRoot!.querySelector(".panel")).toBeNull();
  });

  it("keeps one roving tab stop across the menubar", async () => {
    const el = await mount(rootItems());
    const roots = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>(".menubar button[data-path]")];
    expect(roots.filter((b) => b.getAttribute("tabindex") === "0")).toHaveLength(1);
    expect(roots[0].getAttribute("tabindex")).toBe("0");

    roots[0].focus();
    roots[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    await settle(el);
    expect(el.shadowRoot!.activeElement).toBe(roots[1]);
    expect(roots[1].getAttribute("tabindex")).toBe("0");
    expect(roots[0].getAttribute("tabindex")).toBe("-1");
  });

  it("wraps with arrows and jumps to the boundaries", async () => {
    const el = await mount(rootItems());
    const roots = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>(".menubar button[data-path]")];
    roots[0].focus();
    roots[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    await settle(el);
    expect(el.shadowRoot!.activeElement).toBe(roots[roots.length - 1]);
    roots[roots.length - 1].dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    await settle(el);
    expect(el.shadowRoot!.activeElement).toBe(roots[0]);
    roots[0].dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    await settle(el);
    expect(el.shadowRoot!.activeElement).toBe(roots[roots.length - 1]);
  });

  it("opens a dropdown with ArrowDown and focuses its first item", async () => {
    const el = await mount(rootItems());
    const settings = button(el, "Settings");
    settings.focus();
    settings.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    await settle(el);
    expect(el.shadowRoot!.querySelector('[data-panel-path="settings"]')).toBeTruthy();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    expect((el.shadowRoot!.activeElement as HTMLElement | null)?.textContent?.trim()).toBe("Profile");
  });

  it("opens with ArrowUp on the last item and supports Home/End inside the panel", async () => {
    const el = await mount(rootItems());
    const settings = button(el, "Settings");
    settings.focus();
    settings.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    await settle(el);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    expect((el.shadowRoot!.activeElement as HTMLElement | null)?.textContent?.trim()).toContain("Nested");

    const nested = button(el, "Nested");
    nested.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    await settle(el);
    expect((el.shadowRoot!.activeElement as HTMLElement | null)?.textContent?.trim()).toBe("Profile");
    nested.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    await settle(el);
    expect((el.shadowRoot!.activeElement as HTMLElement | null)?.textContent?.trim()).toContain("Nested");
  });

  it("jumps between roots and panel items with typeahead", async () => {
    const el = await mount(rootItems());
    const plain = button(el, "Plain");
    plain.focus();
    plain.dispatchEvent(new KeyboardEvent("keydown", { key: "s", bubbles: true }));
    await settle(el);
    expect(el.shadowRoot!.activeElement).toBe(button(el, "Settings"));

    button(el, "Settings").click();
    await settle(el);
    const profile = button(el, "Profile");
    profile.focus();
    profile.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true }));
    await settle(el);
    expect(el.shadowRoot!.activeElement).toBe(button(el, "Nested"));
  });

  it("makes panel items a single tab stop and closes on Tab", async () => {
    const el = await mount(rootItems());
    button(el, "Settings").click();
    await settle(el);
    const items = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>(".item[data-path]")];
    expect(items.every((item) => item.getAttribute("tabindex") === "-1")).toBe(true);

    const profile = button(el, "Profile");
    profile.focus();
    profile.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    await settle(el);
    expect(el.shadowRoot!.querySelector(".panel")).toBeNull();
  });

  it("collapses to one compact accordion trigger", async () => {
    const el = document.createElement("app-menu") as AppMenu;
    el.compact = true;
    el.compactLabel = "Menu";
    el.items = [
      { id: "library", label: "Universes" },
      {
        id: "settings",
        label: "Settings",
        children: [
          { id: "profile", label: "Profile" },
          {
            id: "generation",
            label: "Generation",
            children: [{ id: "connections", label: "Connections" }],
          },
        ],
      },
    ];
    document.body.appendChild(el);
    await settle(el);

    const roots = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>(".menubar button[data-path]")];
    expect(roots).toHaveLength(1);
    expect(roots[0].textContent?.trim()).toContain("Menu");

    button(el, "Menu").click();
    await settle(el);
    expect(el.shadowRoot!.querySelector(".panel.compact")).toBeTruthy();
    // Sections start collapsed and expand inline, not as side flyouts.
    expect(el.shadowRoot!.querySelector('[data-panel-path="__compact|settings"]')).toBeNull();

    button(el, "Settings").click();
    await settle(el);
    expect(el.shadowRoot!.querySelector('[data-panel-path="__compact|settings"]')).toBeTruthy();
    // The parent stays open and the nested section expands in place.
    expect(el.shadowRoot!.querySelector(".panel.compact")).toBeTruthy();
    button(el, "Generation").click();
    await settle(el);
    expect(el.shadowRoot!.querySelector('[data-panel-path="__compact|settings|generation"]')).toBeTruthy();

    const events: string[] = [];
    el.addEventListener("menu-select", (e) => events.push((e as CustomEvent).detail.id));
    button(el, "Connections").click();
    await settle(el);
    expect(events).toEqual(["connections"]);
    expect(el.shadowRoot!.querySelector(".panel")).toBeNull();
  });

  it("closes the compact accordion on outside click", async () => {
    const el = document.createElement("app-menu") as AppMenu;
    el.compact = true;
    el.items = [{ id: "library", label: "Universes" }];
    document.body.appendChild(el);
    await settle(el);
    button(el, "Menu").click();
    await settle(el);
    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await settle(el);
    expect(el.shadowRoot!.querySelector(".panel")).toBeNull();
  });
});
