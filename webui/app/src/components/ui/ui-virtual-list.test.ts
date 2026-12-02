// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { html } from "lit";
import { visibleRange } from "../../state/virtual";
import "./ui-virtual-list";
import type { VirtualList } from "./ui-virtual-list";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("visibleRange", () => {
  it("returns the visible window with overscan", () => {
    expect(visibleRange(0, 400, 50, 1000, 2)).toEqual({ start: 0, end: 12 });
  });

  it("windows mid-list and clamps the end", () => {
    expect(visibleRange(500, 300, 50, 1000, 2)).toEqual({ start: 8, end: 18 });
    expect(visibleRange(49_000, 300, 50, 100, 2)).toEqual({ start: 90, end: 100 });
  });

  it("handles empty lists and zero row heights", () => {
    expect(visibleRange(0, 400, 50, 0)).toEqual({ start: 0, end: 0 });
    expect(visibleRange(0, 400, 0, 10)).toEqual({ start: 0, end: 0 });
  });
});

describe("virtual-list list-scroll", () => {
  it("dispatches list-scroll from the viewport scroll", async () => {
    const el = document.createElement("virtual-list") as VirtualList<{ id: number }>;
    el.items = Array.from({ length: 40 }, (_, id) => ({ id }));
    el.rowHeight = 50;
    el.renderItem = (item) => html`<div class="row">row ${item.id}</div>`;
    document.body.appendChild(el);
    await el.updateComplete;

    const viewport = el.shadowRoot!.querySelector(".viewport") as HTMLElement;
    const seen = vi.fn();
    el.addEventListener("list-scroll", seen);

    viewport.scrollTop = 120;
    viewport.dispatchEvent(new Event("scroll"));

    expect(seen).toHaveBeenCalledTimes(1);
    const event = seen.mock.calls[0][0] as CustomEvent<{ scrollTop: number }>;
    expect(event.detail.scrollTop).toBe(120);
  });
});
