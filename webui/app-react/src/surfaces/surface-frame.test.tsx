// @vitest-environment happy-dom
// Shared reader chrome (ui-remaining-surfaces.md 13 P5.4a row 1). The frame is a
// single wrapping header row, the body that owns scrolling and hands its element
// to `bodyRef`, and an optional footer. It owns no ready flag (the body sets
// `data-ui-ready` after its first content frame) and no Suspense/error boundary
// (`surfaces/open.ts` `SurfaceBody` owns both, C-2).

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { SurfaceFrame } from "./surface-frame";

let container: HTMLDivElement | null = null;
let root: Root | null = null;

async function mount(element: ReactElement): Promise<HTMLDivElement> {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(element);
  });
  return container;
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
});

function node(scope: ParentNode, selector: string): HTMLElement | null {
  return scope.querySelector<HTMLElement>(selector);
}

describe("SurfaceFrame", () => {
  it("writes the surface anchor and every supplied header slot", async () => {
    const view = await mount(
      <SurfaceFrame
        surface="history"
        icon={<span>icon</span>}
        title="History"
        meta="3 of 120 turns"
        search={<input aria-label="Search turns" />}
        actions={<button type="button">Refresh</button>}
      >
        <p>turns</p>
      </SurfaceFrame>,
    );

    const surface = node(view, '[data-ui-surface="history"]');
    expect(surface).not.toBeNull();
    // One root only: the children do not repeat the anchor.
    expect(view.querySelectorAll("[data-ui-surface]")).toHaveLength(1);

    const header = node(view, "[data-ui-surface-header]");
    expect(header).not.toBeNull();
    expect(node(view, "[data-ui-surface-icon]")?.textContent).toBe("icon");
    expect(node(view, "[data-ui-surface-title]")?.textContent).toBe("History");
    expect(node(view, "[data-ui-surface-meta]")?.textContent).toBe("3 of 120 turns");
    // Search and actions share the one right-aligned slot group inside the header.
    const slots = node(view, "[data-ui-surface-slots]");
    expect(slots?.parentElement).toBe(header);
    expect(slots?.textContent).toContain("Refresh");
    expect(node(view, "input[aria-label='Search turns']")).not.toBeNull();
  });

  it("renders no title, icon, meta, or footer when they are not supplied", async () => {
    const view = await mount(
      <SurfaceFrame surface="turn-detail">
        <p>one turn</p>
      </SurfaceFrame>,
    );

    expect(node(view, "[data-ui-surface-header]")).not.toBeNull();
    expect(node(view, "[data-ui-surface-title]")).toBeNull();
    expect(node(view, "[data-ui-surface-icon]")).toBeNull();
    expect(node(view, "[data-ui-surface-meta]")).toBeNull();
    expect(node(view, "[data-ui-surface-footer]")).toBeNull();
    expect(node(view, "[data-ui-surface-body]")?.textContent).toBe("one turn");
  });

  it("makes the body the only scroller and hands its element to bodyRef", async () => {
    const bodyRef: { current: HTMLDivElement | null } = { current: null };
    const view = await mount(
      <SurfaceFrame surface="history" bodyRef={bodyRef}>
        <p>turns</p>
      </SurfaceFrame>,
    );

    const body = node(view, "[data-ui-surface-body]");
    expect(body).not.toBeNull();
    expect(bodyRef.current).toBe(body);
    // The body stacks its content and is the one element that scrolls.
    expect(body?.style.overflow).toBe("auto");
    expect(body?.style.flexDirection).toBe("column");
    expect(["0", "0px"]).toContain(body?.style.minHeight);
    expect(
      Array.from(view.querySelectorAll<HTMLElement>("[data-ui-surface] [style]")).filter(
        (element) => element.style.overflow === "auto",
      ),
    ).toEqual([body]);
  });

  it("renders the footer outside the scroll body", async () => {
    const view = await mount(
      <SurfaceFrame surface="history" footer={<button type="button">Load older</button>}>
        <p>turns</p>
      </SurfaceFrame>,
    );

    const footer = node(view, "[data-ui-surface-footer]");
    const body = node(view, "[data-ui-surface-body]");
    expect(footer?.textContent).toBe("Load older");
    expect(footer?.parentElement).toBe(node(view, '[data-ui-surface="history"]'));
    expect(body?.contains(footer)).toBe(false);
  });

  it("never sets data-ui-ready: the body owns the first content frame", async () => {
    const view = await mount(
      <SurfaceFrame surface="turn-detail" meta="1 row">
        <p>one turn</p>
      </SurfaceFrame>,
    );

    expect(node(view, "[data-ui-ready]")).toBeNull();
  });
});
