// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import "./ui-tabs";
import type { UITabs } from "./ui-tabs";

function mount(active = "a"): UITabs {
  const el = document.createElement("ui-tabs") as UITabs;
  el.tabs = [
    { id: "a", label: "A" },
    { id: "b", label: "B" },
    { id: "c", label: "C" },
  ];
  el.active = active;
  el.panelPrefix = "panel-";
  document.body.appendChild(el);
  return el;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("ui-tabs", () => {
  it("exposes tab semantics and roving tabindex", async () => {
    const el = mount("b");
    await el.updateComplete;
    const buttons = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('button[role="tab"]')];
    expect(buttons.map((b) => b.getAttribute("aria-selected"))).toEqual(["false", "true", "false"]);
    expect(buttons.map((b) => b.getAttribute("tabindex"))).toEqual(["-1", "0", "-1"]);
    expect(buttons[1].getAttribute("aria-controls")).toBe("panel-b");
    // Tab strips are embedded in forms (universe/character editors); a tab
    // click must never submit the form.
    expect(buttons.every((b) => b.type === "button")).toBe(true);
  });

  it("moves with arrows, Home, and End", async () => {
    const el = mount("a");
    await el.updateComplete;
    const changes: string[] = [];
    el.addEventListener("tab-change", (e) => {
      const id = (e as CustomEvent<string>).detail;
      changes.push(id);
      el.active = id; // parents drive the active tab
    });
    const tablist = el.shadowRoot!.querySelector('[role="tablist"]')!;
    tablist.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    tablist.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    tablist.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    expect(changes).toEqual(["b", "c", "b"]);
  });

  it("reflects the scrollable option for narrow headers", async () => {
    const el = mount("a");
    el.scrollable = true;
    await el.updateComplete;
    expect(el.hasAttribute("scrollable")).toBe(true);
  });
});
