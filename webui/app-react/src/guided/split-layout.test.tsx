// @vitest-environment happy-dom
// Guided split body (ui-collections-guided.md 9.1, 9.6): the pure width matrix,
// the two-pane templates, the stacked single column, and the `View requests (N)`
// jump. happy-dom cannot compute layout, so the window body takes `initialWidth`
// and the assertions read the inline template instead of a measured box.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { AppProviders } from "../design/mantine-provider";
import { GuidedSplit, guidedLayoutFor } from "./split-layout";
import { GuidedWindow } from "./window";
import type { GuidedOpenRequest } from "./open";

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status < 400,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

/** Only the reads the inputs pane makes on mount; no guided request runs. */
function stubReads(): void {
  vi.stubGlobal("fetch", async (url: string) => {
    const path = String(url);
    if (path === "/connections") {
      return jsonResponse({
        connections: [
          {
            id: 7,
            name: "A locally hosted chat connection whose display name is deliberately long enough to overflow a fixed minimum width",
            type: "chat",
            api_id: 1,
          },
        ],
      });
    }
    if (path === "/guided") return jsonResponse({ scopes: [] });
    return jsonResponse({ error: `unexpected ${path}` }, 404);
  });
}

async function flush(): Promise<void> {
  for (let pass = 0; pass < 3; pass += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

function mount(element: ReactElement): Mounted {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(<AppProviders>{element}</AppProviders>);
  });
  return {
    container,
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

const REQUEST: GuidedOpenRequest = {
  hostSurfaceId: "library:universes",
  hostEntityKey: "Ashfall",
  kind: "universe",
};

function windowAt(initialWidth: number): ReactElement {
  return <GuidedWindow request={REQUEST} onClose={() => {}} initialWidth={initialWidth} />;
}

let view: Mounted | null = null;

afterEach(async () => {
  if (view) {
    await view.unmount();
    view = null;
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("guidedLayoutFor", () => {
  it("switches at 760 and 1100, never between them", () => {
    expect(guidedLayoutFor(0)).toBe("stacked");
    expect(guidedLayoutFor(759)).toBe("stacked");
    expect(guidedLayoutFor(760)).toBe("narrow");
    expect(guidedLayoutFor(900)).toBe("narrow");
    expect(guidedLayoutFor(1099)).toBe("narrow");
    expect(guidedLayoutFor(1100)).toBe("wide");
    expect(guidedLayoutFor(1600)).toBe("wide");
  });
});

describe("guided window body", () => {
  it("shows two panes with the wide template at 1100", async () => {
    stubReads();
    view = mount(windowAt(1100));
    await flush();

    expect(view.container.querySelector('[data-guided-layout="wide"]')).not.toBeNull();
    expect(view.container.querySelectorAll("[data-guided-pane]")).toHaveLength(2);
    const body = view.container.querySelector<HTMLElement>('[data-guided-layout="wide"]');
    expect(body?.style.gridTemplateColumns).toContain("minmax(320px, 34%)");
    expect(view.container.querySelector("[data-guided-jump]")).toBeNull();
  });

  it("shows two panes with the narrow template at 900", async () => {
    stubReads();
    view = mount(windowAt(900));
    await flush();

    expect(view.container.querySelector('[data-guided-layout="narrow"]')).not.toBeNull();
    expect(view.container.querySelectorAll("[data-guided-pane]")).toHaveLength(2);
    const body = view.container.querySelector<HTMLElement>('[data-guided-layout="narrow"]');
    expect(body?.style.gridTemplateColumns).toContain("minmax(300px, min(420px, 36%))");
  });

  it("stacks one column below 760 and keeps one scroll owner", async () => {
    stubReads();
    view = mount(windowAt(759));
    await flush();

    const body = view.container.querySelector<HTMLElement>('[data-guided-layout="stacked"]');
    expect(body).not.toBeNull();
    expect(body?.style.gridTemplateColumns).toBe("minmax(0, 1fr)");
    expect(body?.style.overflowY).toBe("auto");
    expect(view.container.querySelectorAll("[data-guided-pane]")).toHaveLength(2);
  });

  it("adds no fixed minimum width for a long connection name at 760", async () => {
    stubReads();
    view = mount(windowAt(760));
    await flush();

    const picker = view.container.querySelector<HTMLElement>("[data-guided-connection]");
    expect(picker).not.toBeNull();
    // `0` is the only min-width the picker may carry; a fixed px floor is the bug.
    expect(["", "0", "0px"]).toContain(picker?.style.minWidth ?? "");
    expect(view.container.textContent ?? "").not.toContain("520");
  });
});

describe("GuidedSplit", () => {
  it("offers the View requests jump in the stacked branch", async () => {
    const jump = vi.fn();
    const proto = window.Element.prototype as unknown as {
      scrollIntoView?: (options?: unknown) => void;
    };
    const original = proto.scrollIntoView;
    proto.scrollIntoView = jump;
    try {
      view = mount(
        <GuidedSplit
          layout="stacked"
          requestCount={2}
          inputs={<span>inputs</span>}
          requests={<span>requests</span>}
        />,
      );
      await flush();

      const button = view.container.querySelector<HTMLButtonElement>("[data-guided-jump]");
      expect(button?.textContent).toBe("View requests (2)");
      await act(async () => {
        button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      expect(jump).toHaveBeenCalledTimes(1);
    } finally {
      proto.scrollIntoView = original;
    }
  });

  it("keeps the two-pane branch free of the jump", async () => {
    view = mount(
      <GuidedSplit layout="wide" requestCount={3} inputs={<span>i</span>} requests={<span>r</span>} />,
    );
    await flush();
    expect(view.container.querySelector("[data-guided-jump]")).toBeNull();
  });
});
