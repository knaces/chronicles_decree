// @vitest-environment happy-dom
// The detail pane (ui-editor-shell.md 6): body scroll resets on the selection key
// only, the footer renders exactly the passed node (no action region of its own),
// and Back exists only in compact.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { CollectionDetail } from "./collection-detail";
import type { CollectionDetailProps } from "./collection-detail";

interface Mounted {
  container: HTMLDivElement;
  render(next: ReactElement): Promise<void>;
  unmount(): Promise<void>;
}

async function mount(node: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<MantineProvider>{node}</MantineProvider>);
  });
  return {
    container,
    async render(next) {
      await act(async () => {
        root.render(<MantineProvider>{next}</MantineProvider>);
      });
    },
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function detailProps(overrides: Partial<CollectionDetailProps> = {}): CollectionDetailProps {
  return {
    title: "Primary connection",
    compact: false,
    selectionKey: "connection:a",
    children: <span data-detail-body>Editor</span>,
    ...overrides,
  };
}

function bodyOf(container: HTMLElement): HTMLElement {
  const body = container.querySelector<HTMLElement>("[data-collection-detail-body]");
  if (!body) throw new Error("detail body missing");
  return body;
}

describe("CollectionDetail", () => {
  it("resets the body scroll on a selection change and not on an unrelated re-render", async () => {
    const view = await mount(<CollectionDetail {...detailProps()} />);
    try {
      const body = bodyOf(view.container);
      body.scrollTop = 120;
      expect(body.scrollTop).toBe(120);

      // Same key, new children: a keystroke or a save must not move the reader.
      await view.render(
        <CollectionDetail {...detailProps({ children: <span data-detail-body>Edited</span> })} />,
      );
      expect(bodyOf(view.container).scrollTop).toBe(120);

      await view.render(
        <CollectionDetail {...detailProps({ selectionKey: "connection:b" })} />,
      );
      expect(bodyOf(view.container).scrollTop).toBe(0);
    } finally {
      await view.unmount();
    }
  });

  it("renders exactly the passed footer node and no action region of its own", async () => {
    const view = await mount(
      <CollectionDetail
        {...detailProps({ footer: <span data-footer-node>One action region</span> })}
      />,
    );
    try {
      const footer = view.container.querySelector("[data-collection-detail-footer]");
      expect(footer).not.toBeNull();
      expect(footer?.children).toHaveLength(1);
      expect(footer?.textContent).toBe("One action region");
      expect(view.container.querySelector("[data-ui-action-region]")).toBeNull();

      const source = readFileSync(
        [
          join(process.cwd(), "src", "collections", "collection-detail.tsx"),
          join(process.cwd(), "app-react", "src", "collections", "collection-detail.tsx"),
        ].find((candidate) => existsSync(candidate)) as string,
        "utf8",
      );
      expect(source.includes("data-ui-action-region")).toBe(false);
    } finally {
      await view.unmount();
    }
  });

  it("renders no footer without a footer slot", async () => {
    const view = await mount(<CollectionDetail {...detailProps()} />);
    try {
      expect(view.container.querySelector("[data-collection-detail-footer]")).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("renders Back only when compact and calls the handler", async () => {
    const onBack = vi.fn();
    const wide = await mount(<CollectionDetail {...detailProps({ onBack })} />);
    try {
      expect(wide.container.querySelector("[data-collection-detail-back]")).toBeNull();
    } finally {
      await wide.unmount();
    }

    const narrow = await mount(
      <CollectionDetail {...detailProps({ compact: true, onBack })} />,
    );
    try {
      const back = narrow.container.querySelector<HTMLElement>("[data-collection-detail-back]");
      expect(back).not.toBeNull();
      await act(async () => {
        back?.click();
      });
      expect(onBack).toHaveBeenCalledTimes(1);
    } finally {
      await narrow.unmount();
    }
  });

  it("shows badges and the row action menu", async () => {
    const view = await mount(
      <CollectionDetail
        {...detailProps({
          badges: ["Open", "Default"],
          rowActions: [{ label: "Duplicate", onClick: () => {} }],
        })}
      />,
    );
    try {
      expect(view.container.querySelectorAll("[data-collection-detail-badge]")).toHaveLength(2);
      expect(view.container.querySelector("[data-collection-detail-actions]")).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });
});
