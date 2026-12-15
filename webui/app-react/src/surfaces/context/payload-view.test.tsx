// @vitest-environment happy-dom
// Context payload list (ui-remaining-surfaces.md 13 P5.4b row 8): blocks in
// prompt order, `main` after them under its own label, per-row expand/collapse,
// stable keys, and the locked 50-row plain/virtual switch through the one
// shared virtualizer.

import { useRef } from "react";
import type { ReactElement, RefObject } from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import type { PayloadBlock } from "../../chat/data/wire";
import { waitUntil } from "../../test/wait-for";
import { PayloadView } from "./payload-view";

function block(overrides: Partial<PayloadBlock> & { text: string }): PayloadBlock {
  return { section: "scroll", source: "chat-turn", tokens: 10, ...overrides };
}

/** The frame body stand-in: the virtualizer measures this element. */
function Host({
  children,
}: {
  children: (ref: RefObject<HTMLDivElement | null>) => ReactElement;
}): ReactElement {
  const ref = useRef<HTMLDivElement | null>(null);
  return (
    <div ref={ref} data-testid="scroller">
      {children(ref)}
    </div>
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
    root.render(<MantineProvider>{element}</MantineProvider>);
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

async function click(node: Element | null | undefined): Promise<void> {
  if (!node) throw new Error("click target missing");
  await act(async () => {
    (node as HTMLElement).click();
  });
}

/** Document order of section markers and block rows. */
function markers(container: ParentNode): string[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      "[data-ui-context-section], [data-ui-context-block]",
    ),
  ).map((node) =>
    node.hasAttribute("data-ui-context-block")
      ? (node.getAttribute("data-ui-context-block-key") ?? "")
      : `section:${node.getAttribute("data-ui-context-section") ?? ""}`,
  );
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("payload view order", () => {
  it("renders blocks in prompt order and main after them with its own label", async () => {
    const view = await mount(
      <Host>
        {(ref) => (
          <PayloadView
            scrollRef={ref}
            blocks={[
              block({ text: "instruction", name: "style" }),
              block({ text: "history", section: "volatile" }),
            ]}
            main={[block({ text: "newest message", section: "volatile", turn_id: 9 })]}
          />
        )}
      </Host>,
    );
    try {
      expect(markers(view.container)).toEqual([
        "section:blocks",
        "scroll:style:0:0",
        "volatile::0:1",
        "section:main",
        "volatile::9:2",
      ]);
      expect(view.container.querySelector("[data-ui-context-list]")?.getAttribute(
        "data-ui-context-list",
      )).toBe("plain");
    } finally {
      await view.unmount();
    }
  });

  it("shows the empty copy and no main label for an empty payload", async () => {
    const view = await mount(
      <Host>{(ref) => <PayloadView scrollRef={ref} blocks={[]} />}</Host>,
    );
    try {
      const empty = view.container.querySelector('[data-ui-state="empty"]');
      expect(empty).not.toBeNull();
      expect(empty?.textContent).toContain(
        "No payload yet. Send a message or generate a reply.",
      );
      expect(view.container.querySelector('[data-ui-context-section="main"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});

describe("payload block rows", () => {
  it("collapses long text to a preview and expands it in place", async () => {
    const text = `${"line ".repeat(60)}end`;
    const view = await mount(
      <Host>
        {(ref) => <PayloadView scrollRef={ref} blocks={[block({ text, name: "style" })]} />}
      </Host>,
    );
    try {
      const row = view.container.querySelector("[data-ui-context-block]");
      const body = (): Element | null =>
        row?.querySelector("[data-ui-context-block-text]") ?? null;
      expect(body()?.getAttribute("data-ui-context-block-text")).toBe("preview");
      expect(body()?.textContent?.length).toBeLessThan(text.length);

      await click(row?.querySelector("[data-ui-context-block-expand]"));
      expect(body()?.getAttribute("data-ui-context-block-text")).toBe("full");
      expect(body()?.textContent).toBe(text);

      await click(row?.querySelector("[data-ui-context-block-expand]"));
      expect(body()?.getAttribute("data-ui-context-block-text")).toBe("preview");

      // The payload text is untouched: expanding again shows the same string.
      await click(row?.querySelector("[data-ui-context-block-expand]"));
      expect(body()?.textContent).toBe(text);
    } finally {
      await view.unmount();
    }
  });

  it("renders every metadata field including an explicit and an absent scope", async () => {
    const view = await mount(
      <Host>
        {(ref) => (
          <PayloadView
            scrollRef={ref}
            blocks={[
              block({
                text: "a",
                name: "style",
                role: "system",
                member: 2,
                turn_id: 7,
                compressed: true,
                scope: ["user", "party"],
              }),
              block({ text: "b", section: "volatile", turn_id: 8 }),
            ]}
          />
        )}
      </Host>,
    );
    try {
      const first = view.container.querySelector('[data-ui-context-block-key="scroll:style:7:0"]');
      expect(first).not.toBeNull();
      const chip = (name: string): string =>
        first?.querySelector(`[data-ui-context-block-chip="${name}"]`)?.textContent ?? "";
      expect(chip("section")).toBe("scroll");
      expect(chip("source")).toBe("chat-turn");
      expect(chip("name")).toBe("style");
      expect(chip("role")).toBe("system");
      expect(chip("member")).toBe("member 2");
      expect(chip("turn")).toBe("turn 7");
      expect(chip("compressed")).toBe("compressed");
      expect(chip("scope")).toBe("scope user, party");

      // An omitted scope set means every surface; the row says so.
      const second = view.container.querySelector('[data-ui-context-block-key="volatile::8:1"]');
      expect(
        second?.querySelector('[data-ui-context-block-chip="scope"]')?.textContent,
      ).toBe("scope all");
    } finally {
      await view.unmount();
    }
  });

  it("keeps keys unique for blocks that share section, name, and turn", async () => {
    const view = await mount(
      <Host>
        {(ref) => (
          <PayloadView
            scrollRef={ref}
            blocks={[
              block({ text: "one", name: "style" }),
              block({ text: "two", name: "style" }),
            ]}
          />
        )}
      </Host>,
    );
    try {
      const keys = Array.from(
        view.container.querySelectorAll("[data-ui-context-block-key]"),
      ).map((node) => node.getAttribute("data-ui-context-block-key"));
      expect(keys).toEqual(["scroll:style:0:0", "scroll:style:0:1"]);
    } finally {
      await view.unmount();
    }
  });
});

describe("payload view virtualization", () => {
  function many(count: number): PayloadBlock[] {
    return Array.from({ length: count }, (_, index) =>
      block({ text: `block ${index}`, name: `entry-${index}` }),
    );
  }

  it("stays a plain list at 50 blocks", async () => {
    const view = await mount(
      <Host>{(ref) => <PayloadView scrollRef={ref} blocks={many(50)} />}</Host>,
    );
    try {
      expect(
        view.container.querySelector("[data-ui-context-list]")?.getAttribute(
          "data-ui-context-list",
        ),
      ).toBe("plain");
      expect(view.container.querySelectorAll("[data-ui-context-block]")).toHaveLength(50);
      expect(view.container.querySelector("[aria-setsize]")).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("virtualizes above 50 blocks with aria setsize/posinset", async () => {
    // happy-dom has no layout: stub the scroller viewport, the row height, and
    // the scroll offset the virtualizer reads (the history test precedent).
    const height = vi
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockReturnValue(600);
    const offset = vi
      .spyOn(HTMLElement.prototype, "scrollTop", "get")
      .mockReturnValue(0);
    vi.spyOn(HTMLElement.prototype, "scrollTop", "set").mockImplementation(() => {});
    const rowHeight = vi
      .spyOn(HTMLElement.prototype, "offsetHeight", "get")
      .mockReturnValue(88);

    const view = await mount(
      <Host>{(ref) => <PayloadView scrollRef={ref} blocks={many(51)} />}</Host>,
    );
    try {
      await waitUntil(
        () => view.container.querySelector('[data-ui-context-list="virtual"]') !== null,
      );
      await waitUntil(() => view.container.querySelector("[aria-posinset]") !== null);
      const list = view.container.querySelector("[data-ui-context-list]");
      expect(list?.getAttribute("data-ui-context-list")).toBe("virtual");
      const positioned = Array.from(
        view.container.querySelectorAll<HTMLElement>("[aria-posinset]"),
      );
      expect(positioned.length).toBeGreaterThan(0);
      expect(positioned.length).toBeLessThan(51);
      expect(positioned.map((node) => Number(node.getAttribute("aria-posinset")))).toEqual(
        positioned.map((_, index) => index + 1),
      );
      expect(
        view.container.querySelectorAll("[data-ui-context-block]").length,
      ).toBeLessThan(51);
    } finally {
      await view.unmount();
      rowHeight.mockRestore();
      offset.mockRestore();
      height.mockRestore();
      vi.restoreAllMocks();
    }
  });
});
