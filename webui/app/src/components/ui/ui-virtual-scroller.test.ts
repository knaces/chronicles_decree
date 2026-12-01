// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { html } from "lit";
import "./ui-virtual-scroller";
import type { VirtualScroller } from "./ui-virtual-scroller";

const items = Array.from({ length: 20 }, (_, index) => `Row ${index}`);

function create(attrs: Partial<VirtualScroller<string>> = {}): VirtualScroller<string> {
  const el = document.createElement("virtual-scroller") as VirtualScroller<string>;
  el.items = items;
  el.itemSize = 50;
  el.numToleratedItems = 2;
  el.renderItem = (item, index) => html`<div class="test-row">${index}: ${item}</div>`;
  Object.assign(el, attrs);
  return el;
}

async function mount(attrs: Partial<VirtualScroller<string>> = {}): Promise<VirtualScroller<string>> {
  const el = create(attrs);
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("virtual-scroller", () => {
  it("renders only the visible window and reports its range", async () => {
    const el = create();
    const ranges: Array<{ first: number; last: number }> = [];
    el.addEventListener("scroll-index-change", (event) => {
      ranges.push((event as CustomEvent<{ first: number; last: number }>).detail);
    });
    document.body.appendChild(el);
    await el.updateComplete;

    const rows = [...el.shadowRoot!.querySelectorAll(".row")];
    expect(rows).toHaveLength(11);
    expect(rows[0].getAttribute("data-vindex")).toBe("0");
    expect(rows[rows.length - 1].getAttribute("data-vindex")).toBe("10");
    expect(ranges[ranges.length - 1]).toEqual({ first: 0, last: 11 });
  });

  it("windows the rows after a scroll", async () => {
    const el = await mount();
    const viewport = el.shadowRoot!.querySelector(".viewport") as HTMLElement;
    viewport.scrollTop = 250;
    viewport.dispatchEvent(new Event("scroll"));
    await el.updateComplete;

    const rows = [...el.shadowRoot!.querySelectorAll(".row")];
    expect(rows[0].getAttribute("data-vindex")).toBe("3");
    expect(rows[rows.length - 1].getAttribute("data-vindex")).toBe("15");
  });

  it("clamps scrollToIndex to the available rows", async () => {
    const el = await mount();
    const viewport = el.shadowRoot!.querySelector(".viewport") as HTMLElement;

    el.scrollToIndex(5);
    expect(viewport.scrollTop).toBe(250);
    el.scrollToIndex(999);
    expect(viewport.scrollTop).toBe(950);
    el.scrollToIndex(-4);
    expect(viewport.scrollTop).toBe(0);
  });

  it("renders the loader at the requested edge", async () => {
    const el = await mount({ loading: true, loaderPosition: "start" });
    const loader = el.shadowRoot!.querySelector(".loader")!;
    expect(loader.textContent).toContain("loading");
    expect(loader.getAttribute("style")).toContain("top:0");
  });
});
