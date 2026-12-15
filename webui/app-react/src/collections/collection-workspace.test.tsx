// @vitest-environment happy-dom
// The workspace base (ui-editor-shell.md 6): one container-query block, idempotent
// by id; the 760px switch, not a viewport media query; the split `Splitter` and
// its fixed list pane; the compact pane; Back through the guard seam; bulk
// replacing the detail footer; the rail.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { IconDatabase, IconInbox } from "@tabler/icons-react";
import { CollectionDetail } from "./collection-detail";
import {
  COLLECTION_CSS,
  COLLECTION_CSS_ID,
  COLLECTION_CONTAINER_BREAKPOINT,
  COLLECTION_DETAIL_MIN,
  COLLECTION_LIST_MAX,
  COLLECTION_LIST_MIN,
  CollectionRail,
  CollectionWorkspace,
  ensureCollectionCss,
  resolveListWidth,
} from "./collection-workspace";
import type { CollectionWorkspaceProps } from "./collection-workspace";

// happy-dom rewrites `import.meta.url`; resolve the directory from the process.
const HERE = [
  join(process.cwd(), "src", "collections"),
  join(process.cwd(), "app-react", "src", "collections"),
].find((candidate) => existsSync(candidate)) as string;

/** The stubbed workspace width; 22% of it is the documented list default. */
const CONTAINER_WIDTH = 1400;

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

function workspaceProps(overrides: Partial<CollectionWorkspaceProps> = {}): CollectionWorkspaceProps {
  return {
    list: <div data-slot="list">list</div>,
    detail: <div data-slot="detail">detail</div>,
    selection: null,
    ...overrides,
  };
}

function rootOf(container: HTMLElement): HTMLElement {
  const root = container.querySelector<HTMLElement>("[data-ui-collection-workspace]");
  if (!root) throw new Error("workspace root missing");
  return root;
}

/** happy-dom has no layout: report a width for the workspace root only. */
function stubContainerWidth(width: number): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      if (this.hasAttribute("data-ui-collection-workspace")) return width;
      return descriptor?.get ? (descriptor.get.call(this) as number) : 0;
    },
  });
  return () => {
    if (descriptor) Object.defineProperty(HTMLElement.prototype, "clientWidth", descriptor);
    else Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
  };
}

/** Collects the source files owned by this directory (tests excluded). */
function sourceFiles(): Array<{ name: string; text: string }> {
  return readdirSync(HERE)
    .filter((name) => /\.tsx?$/.test(name) && !name.includes(".test."))
    .map((name) => ({ name, text: readFileSync(join(HERE, name), "utf8") }));
}

function styleOf(element: Element | null): string {
  return element?.getAttribute("style") ?? "";
}

describe("CollectionWorkspace", () => {
  it("injects one container-query block with the 760px switch", async () => {
    const view = await mount(<CollectionWorkspace {...workspaceProps()} />);
    try {
      const style = document.getElementById(COLLECTION_CSS_ID);
      expect(style).not.toBeNull();
      expect(style?.tagName).toBe("STYLE");
      const css = style?.textContent ?? "";
      expect(css).toContain("container-type: inline-size");
      expect(css).toContain("@container ui-collection (width < 760px)");
      expect(css).toContain(`${COLLECTION_CONTAINER_BREAKPOINT}px`);
      expect(COLLECTION_CONTAINER_BREAKPOINT).toBe(760);
      // The hide rules key on the workspace's own attributes.
      expect(css).toContain('[data-collection-view="detail"]');
      expect(css).not.toMatch(/@media/);

      await view.render(<CollectionWorkspace {...workspaceProps()} />);
      expect(document.querySelectorAll(`#${COLLECTION_CSS_ID}`)).toHaveLength(1);
      ensureCollectionCss(document);
      expect(document.querySelectorAll(`#${COLLECTION_CSS_ID}`)).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });

  it("never reads a viewport media query and imports no data layer", () => {
    const files = sourceFiles();
    expect(files.length).toBeGreaterThanOrEqual(4);
    for (const file of files) {
      expect(file.text, file.name).not.toMatch(/matchMedia\s*\(/);
      expect(file.text, file.name).not.toMatch(/@media\b/);
      expect(file.text, file.name).not.toMatch(/from\s+"\.\.\/(host|state|api)\//);
    }
  });

  it("does not render an action region from any collection file", () => {
    for (const file of sourceFiles()) {
      expect(file.text, file.name).not.toContain("data-ui-action-region");
    }
  });

  it("mounts one Splitter whose list pane is the fixed 200-380 pane", async () => {
    const restore = stubContainerWidth(CONTAINER_WIDTH);
    const view = await mount(
      <CollectionWorkspace {...workspaceProps({ selection: "connection:a", onBack: () => {} })} />,
    );
    try {
      const root = rootOf(view.container);
      expect(root.getAttribute("data-collection-split")).toBe("true");

      const handles = view.container.querySelectorAll<HTMLElement>('[role="separator"]');
      expect(handles).toHaveLength(1);
      const handle = handles[0];
      expect(handle.getAttribute("data-ui-collection-handle")).toBe("");
      expect(handle.getAttribute("aria-label")).toBe("Resize list pane");
      // The handle reports the pane's own min/max, in px.
      expect(handle.getAttribute("aria-valuemin")).toBe(`${COLLECTION_LIST_MIN}`);
      expect(handle.getAttribute("aria-valuemax")).toBe(`${COLLECTION_LIST_MAX}`);

      // Both panes live inside the one Splitter, not in the root grid.
      expect(root.children).toHaveLength(2);
      const splitter = root.children[1];
      const list = splitter.querySelector<HTMLElement>('[data-ui-collection-pane="list"]');
      const detail = splitter.querySelector<HTMLElement>('[data-ui-collection-pane="detail"]');
      expect(list).not.toBeNull();
      expect(detail).not.toBeNull();
      expect(list?.parentElement).toBe(splitter);
      expect(detail?.parentElement).toBe(splitter);

      // The default is 22% of the measured workspace, resolved to px.
      expect(styleOf(list)).toMatch(/flex-basis:\s*308px/);
      // The detail keeps the rest of the row.
      expect(styleOf(detail)).toMatch(/flex-grow:\s*100/);

      expect(COLLECTION_CSS).toContain(
        `[data-collection-split="true"] [data-ui-collection-pane="list"] { min-width: ${COLLECTION_LIST_MIN}px; max-width: ${COLLECTION_LIST_MAX}px; }`,
      );
      expect(COLLECTION_CSS).toContain(
        `[data-collection-split="true"] [data-ui-collection-pane="detail"] { min-width: ${COLLECTION_DETAIL_MIN}px; }`,
      );
    } finally {
      restore();
      await view.unmount();
    }
  });

  it("shows one compact pane driven by data-collection-view and no splitter handle", async () => {
    const view = await mount(
      <CollectionWorkspace
        {...workspaceProps({
          compact: true,
          selection: "connection:a",
          onBack: () => {},
        })}
      />,
    );
    try {
      const root = rootOf(view.container);
      expect(root.getAttribute("data-collection-view")).toBe("detail");
      expect(root.getAttribute("data-collection-compact")).toBe("true");
      expect(root.getAttribute("data-collection-mode")).toBe("auto");
      expect(root.getAttribute("data-collection-split")).toBeNull();
      // Compact is one pane with no handle at all.
      expect(view.container.querySelector('[role="separator"]')).toBeNull();
      expect(view.container.querySelector("[data-ui-collection-handle]")).toBeNull();
      // Both panes stay mounted (state is preserved); the query hides one.
      expect(view.container.querySelector('[data-ui-collection-pane="list"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-collection-pane="detail"]')).not.toBeNull();
      expect(COLLECTION_CSS).toContain(
        '[data-ui-collection-workspace][data-collection-compact="true"][data-collection-view="list"] [data-ui-collection-pane="detail"] { display: none; }',
      );
      expect(view.container.querySelector("[data-ui-collection-back-button]")).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("renders the list pane first when nothing is selected", async () => {
    const view = await mount(<CollectionWorkspace {...workspaceProps({ compact: true })} />);
    try {
      expect(rootOf(view.container).getAttribute("data-collection-view")).toBe("list");
    } finally {
      await view.unmount();
    }
  });

  it("keeps the detail when onBack cancels and switches back when it does not", async () => {
    const onModeChange = vi.fn();
    const cancel = vi.fn(() => false as const);
    const view = await mount(
      <CollectionWorkspace
        {...workspaceProps({ selection: "connection:a", onBack: cancel, onModeChange })}
      />,
    );
    try {
      await act(async () => {
        view.container.querySelector<HTMLElement>("[data-ui-collection-back-button]")?.click();
      });
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(rootOf(view.container).getAttribute("data-collection-view")).toBe("detail");
      expect(onModeChange).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }

    const allow = vi.fn(() => true as const);
    const next = await mount(
      <CollectionWorkspace
        {...workspaceProps({ selection: "connection:a", onBack: allow, onModeChange })}
      />,
    );
    try {
      await act(async () => {
        next.container.querySelector<HTMLElement>("[data-ui-collection-back-button]")?.click();
      });
      expect(rootOf(next.container).getAttribute("data-collection-view")).toBe("list");
      expect(onModeChange).toHaveBeenCalledWith("list");
    } finally {
      await next.unmount();
    }
  });

  it("opens the detail when the selection arrives", async () => {
    const onModeChange = vi.fn();
    const view = await mount(
      <CollectionWorkspace {...workspaceProps({ compact: true, onModeChange })} />,
    );
    try {
      expect(rootOf(view.container).getAttribute("data-collection-view")).toBe("list");
      await view.render(
        <CollectionWorkspace
          {...workspaceProps({ compact: true, selection: "connection:a", onModeChange })}
        />,
      );
      expect(rootOf(view.container).getAttribute("data-collection-view")).toBe("detail");
      expect(onModeChange).toHaveBeenCalledWith("detail");
    } finally {
      await view.unmount();
    }
  });

  it("lets the host force a single pane and mounts no splitter for it", async () => {
    const view = await mount(
      <CollectionWorkspace
        {...workspaceProps({ mode: "detail", selection: "connection:a" })}
      />,
    );
    try {
      const root = rootOf(view.container);
      expect(root.getAttribute("data-collection-mode")).toBe("detail");
      expect(root.getAttribute("data-collection-split")).toBeNull();
      expect(view.container.querySelector('[role="separator"]')).toBeNull();
      expect(COLLECTION_CSS).toContain(
        '[data-ui-collection-workspace][data-collection-mode="detail"] [data-ui-collection-pane="list"] { display: none; }',
      );
    } finally {
      await view.unmount();
    }
  });

  it("replaces the detail footer with the bulk bar while a selection exists", async () => {
    const view = await mount(
      <CollectionWorkspace
        {...workspaceProps({
          selection: "connection:a",
          bulk: <div data-bulk>3 selected</div>,
          detail: (
            <CollectionDetail
              title="Primary connection"
              compact={false}
              selectionKey="connection:a"
              footer={<div data-footer>Save</div>}
            >
              <span data-detail-body>Editor</span>
            </CollectionDetail>
          ),
        })}
      />,
    );
    try {
      const bars = view.container.querySelectorAll(
        "[data-ui-collection-bulk], [data-collection-detail-footer]",
      );
      expect(bars).toHaveLength(1);
      expect(view.container.querySelector("[data-ui-collection-bulk]")).not.toBeNull();
      expect(view.container.querySelector("[data-footer]")).toBeNull();
      expect(view.container.querySelector("[data-ui-action-region]")).toBeNull();
    } finally {
      await view.unmount();
    }

    const noSelection = await mount(
      <CollectionWorkspace
        {...workspaceProps({
          bulk: <div data-bulk>3 selected</div>,
          detail: (
            <CollectionDetail
              title="Primary connection"
              compact={false}
              selectionKey="connection:a"
              footer={<div data-footer>Save</div>}
            >
              <span data-detail-body>Editor</span>
            </CollectionDetail>
          ),
        })}
      />,
    );
    try {
      expect(noSelection.container.querySelector("[data-ui-collection-bulk]")).toBeNull();
      expect(noSelection.container.querySelector("[data-collection-detail-footer]")).not.toBeNull();
    } finally {
      await noSelection.unmount();
    }
  });

  it("hides the rail for a single-section collection", async () => {
    const single = (
      <CollectionRail
        sections={[{ id: "one", label: "Only", icon: <IconInbox size={18} /> }]}
        activeId="one"
        onSelect={() => {}}
      />
    );
    const view = await mount(
      <CollectionWorkspace {...workspaceProps({ rail: single, compact: true })} />,
    );
    try {
      const slot = view.container.querySelector("[data-ui-collection-rail-slot]");
      expect(slot).not.toBeNull();
      expect(slot?.childElementCount).toBe(0);
      expect(COLLECTION_CSS).toContain("[data-ui-collection-rail-slot]:empty { display: none; }");
    } finally {
      await view.unmount();
    }

    const multi = await mount(
      <CollectionWorkspace
        {...workspaceProps({
          rail: (
            <CollectionRail
              sections={[
                { id: "a", label: "Open", icon: <IconInbox size={18} />, count: 4 },
                { id: "b", label: "Closed", icon: <IconDatabase size={18} /> },
              ]}
              activeId="a"
              onSelect={() => {}}
            />
          ),
        })}
      />,
    );
    try {
      expect(multi.container.querySelectorAll("[data-ui-collection-rail-item]")).toHaveLength(2);
      expect(
        multi.container.querySelector('[data-ui-collection-rail-item="a"]')?.getAttribute(
          "data-ui-rail-active",
        ),
      ).toBe("true");
      expect(multi.container.querySelector("[data-ui-rail-count]")?.textContent).toBe("4");
    } finally {
      await multi.unmount();
    }
  });

  it("clamps a host-supplied list width and falls back to the documented default", () => {
    // Host width wins and is clamped to 200..380.
    expect(resolveListWidth(120, CONTAINER_WIDTH)).toBe(COLLECTION_LIST_MIN);
    expect(resolveListWidth(900, CONTAINER_WIDTH)).toBe(COLLECTION_LIST_MAX);
    expect(resolveListWidth(280.4, 0)).toBe(280);
    // No host width: clamp(220, 22% of the workspace, 320).
    expect(resolveListWidth(undefined, 0)).toBe(220);
    expect(resolveListWidth(undefined, 800)).toBe(220);
    expect(resolveListWidth(undefined, CONTAINER_WIDTH)).toBe(308);
    expect(resolveListWidth(undefined, 4000)).toBe(320);
  });
});
