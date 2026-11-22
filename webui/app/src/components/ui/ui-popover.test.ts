// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import "./ui-popover";
import type { UiPopover } from "./ui-popover";

function mount(open = true): UiPopover {
  const anchor = document.createElement("button");
  anchor.textContent = "anchor";
  document.body.appendChild(anchor);
  const el = document.createElement("ui-popover") as UiPopover;
  el.anchor = anchor;
  el.label = "Turn text";
  el.innerHTML = `<p>Full party turn</p>`;
  el.open = open;
  document.body.appendChild(el);
  return el;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("ui popover", () => {
  it("renders an anchored dialog with slotted content when open", async () => {
    const el = mount();
    await el.updateComplete;
    const panel = el.shadowRoot!.querySelector<HTMLElement>(".panel")!;
    expect(panel.getAttribute("role")).toBe("dialog");
    expect(panel.getAttribute("aria-label")).toBe("Turn text");
    expect(panel.querySelector("slot")).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(panel.style.top).toMatch(/px$/);
  });

  it("renders nothing while closed", async () => {
    const el = mount(false);
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector(".panel")).toBeNull();
  });

  it("asks the owner to close on Escape and leaves open to the owner", async () => {
    const el = mount();
    await el.updateComplete;
    const closes: number[] = [];
    el.addEventListener("popover-close", () => closes.push(1));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(closes).toHaveLength(1);
    expect(el.open).toBe(true);

    el.open = false;
    await el.updateComplete;
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(closes).toHaveLength(1);
  });

  it("closes on an outside pointerdown but not one inside the anchor", async () => {
    const el = mount();
    await el.updateComplete;
    const closes: number[] = [];
    el.addEventListener("popover-close", () => closes.push(1));

    el.anchor!.dispatchEvent(new Event("pointerdown", { bubbles: true, composed: true }));
    expect(closes).toHaveLength(0);

    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true, composed: true }));
    expect(closes).toHaveLength(1);
  });

  it("focuses the panel so keyboard dismissal works without a tab stop", async () => {
    const el = mount();
    await el.updateComplete;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(el.shadowRoot!.activeElement?.classList.contains("panel")).toBe(true);
  });
});
