// @vitest-environment happy-dom
// Rail semantics (ui-foundation.md 7.5, P5 Phase 6): the root is a named nav,
// the panel body is a named region, the tab list carries the rail name, the wide
// header's chevron declares the nav it collapses, and the close chip is a
// pointer-only affordance that is hidden from assistive tech and the tab order.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../design/mantine-provider";
import { Rail } from "./rail";
import type { TabDef, TabRegistry, TabRegistrySnapshot } from "./tabs/registry";

const EMPTY_RAILS: TabRegistrySnapshot["rails"] = {
  left: { order: [], active: null, pinned: [] },
  right: { order: [], active: null, pinned: [] },
};

function def(id: string, title: string): TabDef {
  return {
    id,
    kind: "test",
    title,
    render: () => <span data-tab-body={id} />,
    defaultHost: "left",
  };
}

function registry(defs: TabDef[], rails: TabRegistrySnapshot["rails"] = EMPTY_RAILS): TabRegistry {
  const snapshot: TabRegistrySnapshot = { rails, hosts: {}, visited: [] };
  return {
    register: () => () => {},
    defs: () => defs,
    def: (id: string) => defs.find((entry) => entry.id === id),
    snapshot: () => snapshot,
    subscribe: () => () => {},
    open: () => {},
    activate: () => {},
    close: async () => {},
    move: async () => {},
    rekeyRailTabs: () => {},
    isOpen: (id: string) =>
      snapshot.rails.left.order.includes(id) || snapshot.rails.right.order.includes(id),
    hasVisited: () => true,
  } as unknown as TabRegistry;
}

interface RailOptions {
  defs?: TabDef[];
  rails?: TabRegistrySnapshot["rails"];
  width?: number;
  collapsed?: boolean;
  title?: string;
}

function railElement(options: RailOptions = {}): ReactElement {
  const defs = options.defs ?? [];
  return (
    <Rail
      side="left"
      width={options.width ?? 320}
      collapsed={options.collapsed ?? false}
      snapshot={{ rails: options.rails ?? EMPTY_RAILS, hosts: {}, visited: [] }}
      registry={registry(defs, options.rails)}
      onToggleCollapse={vi.fn()}
      onActivate={() => {}}
      onClose={() => {}}
      onOpenTab={() => {}}
      title={options.title}
    />
  );
}

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function mount(element: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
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

afterEach(() => {
  document.body.innerHTML = "";
});

const ONE_TAB: TabRegistrySnapshot["rails"] = {
  left: { order: ["party"], active: "party", pinned: [] },
  right: { order: [], active: null, pinned: [] },
};

describe("Rail landmarks", () => {
  it("names the rail nav and keeps its styling hooks", async () => {
    const view = await mount(railElement());
    try {
      const nav = view.container.querySelector<HTMLElement>("nav#rail-left");
      expect(nav).not.toBeNull();
      expect(nav?.getAttribute("aria-label")).toBe("Left rail");
      expect(nav?.getAttribute("data-ui-surface")).toBe("rail-left");
      expect(nav?.getAttribute("data-rail-side")).toBe("left");
    } finally {
      await view.unmount();
    }
  });

  it("names the panel body after the active surface, else the rail", async () => {
    const defs = [def("party", "Party")];

    const idle = await mount(railElement({ defs }));
    try {
      const body = idle.container.querySelector<HTMLElement>("[data-rail-body]");
      expect(body?.getAttribute("role")).toBe("region");
      expect(body?.getAttribute("aria-label")).toBe("Left rail");
    } finally {
      await idle.unmount();
    }

    const active = await mount(railElement({ defs, rails: ONE_TAB }));
    try {
      const body = active.container.querySelector<HTMLElement>("[data-rail-body]");
      expect(body?.getAttribute("aria-label")).toBe("Party");
    } finally {
      await active.unmount();
    }
  });

  it("names the tab list with the rail title", async () => {
    const view = await mount(
      railElement({ defs: [def("party", "Party")], rails: ONE_TAB, title: "Cast" }),
    );
    try {
      const list = view.container.querySelector<HTMLElement>('[data-rail-strip="left"]');
      expect(list?.getAttribute("role")).toBe("tablist");
      expect(list?.getAttribute("aria-label")).toBe("Cast");
      expect(view.container.querySelector("nav#rail-left")?.getAttribute("aria-label")).toBe("Cast");
    } finally {
      await view.unmount();
    }
  });
});

describe("Rail header and tab strip", () => {
  it("collapses from the header chevron that declares the rail it controls", async () => {
    const onToggle = vi.fn();
    const defs = [def("party", "Party")];
    const view = await mount(
      <Rail
        side="left"
        width={320}
        collapsed={false}
        snapshot={{ rails: ONE_TAB, hosts: {}, visited: [] }}
        registry={registry(defs, ONE_TAB)}
        onToggleCollapse={onToggle}
        onActivate={() => {}}
        onClose={() => {}}
        onOpenTab={() => {}}
      />,
    );
    try {
      const chevron = view.container.querySelector<HTMLButtonElement>(
        '[aria-label="Collapse Left rail"]',
      );
      expect(chevron).not.toBeNull();
      expect(chevron?.getAttribute("aria-expanded")).toBe("true");
      expect(chevron?.getAttribute("aria-controls")).toBe("rail-left");
      await act(async () => {
        chevron?.click();
      });
      expect(onToggle).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });

  it("renders no header chevron in the collapsed icon rail", async () => {
    const view = await mount(
      railElement({ defs: [def("party", "Party")], rails: ONE_TAB, collapsed: true }),
    );
    try {
      expect(view.container.querySelector('[aria-label="Collapse Left rail"]')).toBeNull();
      expect(view.container.querySelector("[data-rail-stack]")).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("keeps the close chip pointer-only and out of the tab order", async () => {
    const defs = [def("party", "Party")];
    const view = await mount(railElement({ defs, rails: ONE_TAB }));
    try {
      const close = view.container.querySelector<HTMLElement>('[data-rail-close="party"]');
      expect(close).not.toBeNull();
      expect(close?.getAttribute("aria-hidden")).toBe("true");
      expect(close?.hasAttribute("role")).toBe(false);
      expect(close?.hasAttribute("tabindex")).toBe(false);
      expect(close?.getAttribute("aria-label")).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});
