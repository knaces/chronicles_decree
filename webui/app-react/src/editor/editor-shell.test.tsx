// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { AppProviders } from "../design/mantine-provider";
import { overlayStack } from "../shell/overlay-stack";
import {
  clearTabGuards,
  registerDirtyPredicate,
  setLeaveGuard,
} from "../shell/tabs/dirty-guard";
import { EditorShell, TransferActions } from "./editor-shell";
import type { EditorShellProps } from "./editor-shell";
import type { ActionRegionProps } from "./action-region";

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function mount(node: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<AppProviders>{node}</AppProviders>);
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

const ACTIONS: ActionRegionProps = {
  surfaceTitle: "Defaults",
  state: "dirty",
  dirty: true,
  saving: false,
  canSave: true,
  onSave: () => {},
};

function shell(overrides: Partial<EditorShellProps> = {}): EditorShellProps {
  return {
    host: "page",
    title: "Defaults",
    scope: "profile",
    bounds: "page",
    actions: ACTIONS,
    transfer: { onClose: () => {}, onOpenInWindow: () => {} },
    children: <div data-ui-test-body>Body</div>,
    ...overrides,
  };
}

function buttonLabels(root: ParentNode): string[] {
  return Array.from(root.querySelectorAll("button")).map(
    (button) => button.textContent ?? "",
  );
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function clickClose(container: HTMLElement): Promise<void> {
  const close = container.querySelector<HTMLElement>('[data-ui-transfer="close"]');
  expect(close).not.toBeNull();
  await act(async () => {
    close?.click();
  });
  await flush();
}

async function pressEscape(init: KeyboardEventInit = {}): Promise<void> {
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, ...init }));
  });
  await flush();
}

describe("EditorShell", () => {
  it("renders exactly one action region and no second footer bar", async () => {
    const view = await mount(<EditorShell {...shell()} />);
    try {
      const surfaces = view.container.querySelectorAll('[data-ui-surface="editor"]');
      expect(surfaces).toHaveLength(1);
      expect(view.container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
      expect(view.container.querySelector("[data-ui-editor-footer]")).toBeNull();
      expect(view.container.querySelectorAll("[data-ui-save]")).toHaveLength(1);
      expect(
        view.container.querySelector("[data-ui-save]")?.closest("[data-ui-action-region]"),
      ).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("omits the footer track for a command surface with no destructive action", async () => {
    const view = await mount(
      <EditorShell
        {...shell({ actions: { ...ACTIONS, mode: "command", dirty: false, state: "clean" } })}
      />,
    );
    try {
      expect(view.container.querySelector("[data-ui-action-region]")).toBeNull();
      expect(view.container.querySelectorAll("[data-ui-save]")).toHaveLength(0);
    } finally {
      await view.unmount();
    }
  });

  it("keeps the footer track for a command surface that declares a destructive action", async () => {
    const view = await mount(
      <EditorShell
        {...shell({
          actions: {
            ...ACTIONS,
            mode: "command",
            dirty: false,
            state: "clean",
            destructive: { label: "Delete", onClick: () => {} },
          },
        })}
      />,
    );
    try {
      expect(view.container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
      expect(view.container.querySelectorAll("[data-ui-save]")).toHaveLength(0);
    } finally {
      await view.unmount();
    }
  });

  it("never renders a Save button in the header", async () => {
    const view = await mount(<EditorShell {...shell()} />);
    try {
      const header = view.container.querySelector("[data-ui-editor-header]");
      expect(header).not.toBeNull();
      expect(header?.querySelector("[data-ui-editor-title]")?.textContent).toBe(
        "Defaults",
      );
      expect(header?.querySelector("[data-ui-editor-scope]")?.textContent).toBe(
        "Profile",
      );
      expect(header?.querySelector("[data-ui-save]")).toBeNull();
      expect(buttonLabels(header as HTMLElement)).not.toContain("Save");
      expect(buttonLabels(header as HTMLElement)).toContain("Open in window");
      expect(header?.querySelector('[data-ui-transfer="close"]')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("applies the declared content bound in the body", async () => {
    const view = await mount(<EditorShell {...shell({ bounds: "form" })} />);
    try {
      const content = view.container.querySelector<HTMLElement>(
        "[data-ui-editor-content]",
      );
      expect(content?.getAttribute("data-ui-bound")).toBe("form");
      expect(content?.style.maxWidth).toBe("760px");
      expect(content?.querySelector("[data-ui-test-body]")).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("renders no header for the window host (the P2 title bar substitutes)", async () => {
    const view = await mount(
      <EditorShell
        {...shell({
          host: "window",
          transfer: { onClose: () => {}, onExpand: () => {}, onPopOut: () => {} },
        })}
      />,
    );
    try {
      expect(view.container.querySelector("[data-ui-editor-header]")).toBeNull();
      expect(view.container.querySelector("[data-ui-editor-title]")).toBeNull();
      expect(view.container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
      expect(view.container.querySelector("[data-ui-test-body]")).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("renders no header and no transfer for the dialog host", async () => {
    const view = await mount(
      <EditorShell {...shell({ host: "dialog", transfer: undefined })} />,
    );
    try {
      expect(view.container.querySelector("[data-ui-editor-header]")).toBeNull();
      expect(view.container.querySelector("[data-ui-transfer]")).toBeNull();
      expect(view.container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });

  it("disables Pop out with the dirty reason in the window control set", async () => {
    const reason = "Save or discard changes before popping out";
    const view = await mount(
      <TransferActions
        host="window"
        transfer={{
          onClose: () => {},
          onExpand: () => {},
          onPopOut: () => {},
          popOutDisabledReason: reason,
        }}
      />,
    );
    try {
      const popOut = view.container.querySelector<HTMLButtonElement>(
        '[data-ui-transfer="popout"]',
      );
      expect(popOut).not.toBeNull();
      expect(popOut?.disabled).toBe(true);
      expect(popOut?.getAttribute("title")).toBe(reason);
      expect(
        view.container.querySelector('[data-ui-transfer="close"]'),
      ).not.toBeNull();
      expect(view.container.querySelector('[data-ui-transfer="dock"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("keeps Pop out enabled for a clean window surface", async () => {
    const view = await mount(
      <TransferActions
        host="window"
        transfer={{ onClose: () => {}, onExpand: () => {}, onPopOut: () => {} }}
      />,
    );
    try {
      const popOut = view.container.querySelector<HTMLButtonElement>(
        '[data-ui-transfer="popout"]',
      );
      expect(popOut?.disabled).toBe(false);
      expect(popOut?.hasAttribute("title")).toBe(false);
    } finally {
      await view.unmount();
    }
  });

  it("refuses to render a section strip next to a nav column", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const view = await mount(
      <EditorShell
        {...shell({
          sections: [{ id: "general", label: "General" }],
          activeSection: "general",
          nav: <div data-ui-test-nav>Nav</div>,
        })}
      />,
    );
    try {
      expect(warn).toHaveBeenCalled();
      expect(view.container.querySelector("[data-ui-editor-tabs]")).toBeNull();
      expect(view.container.querySelector("[data-ui-editor-nav]")).not.toBeNull();
    } finally {
      warn.mockRestore();
      await view.unmount();
    }
  });

  it("renders one section strip when no nav is passed", async () => {
    const view = await mount(
      <EditorShell
        {...shell({
          sections: [
            { id: "general", label: "General" },
            { id: "advanced", label: "Advanced" },
          ],
          activeSection: "general",
        })}
      />,
    );
    try {
      const tabs = view.container.querySelector("[data-ui-editor-tabs]");
      expect(tabs).not.toBeNull();
      expect(tabs?.textContent).toContain("General");
      expect(view.container.querySelector("[data-ui-editor-nav]")).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("renders a nav column with no strip when only nav is passed", async () => {
    const view = await mount(
      <EditorShell {...shell({ nav: <div data-ui-test-nav>Nav</div> })} />,
    );
    try {
      expect(view.container.querySelector("[data-ui-editor-tabs]")).toBeNull();
      const nav = view.container.querySelector("[data-ui-editor-nav]");
      expect(nav).not.toBeNull();
      expect(nav?.querySelector("[data-ui-test-nav]")).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("moves the destructive action into a header overflow menu in compact mode", async () => {
    const view = await mount(
      <EditorShell
        {...shell({
          actions: {
            ...ACTIONS,
            destructive: { label: "Delete", onClick: () => {} },
          },
        })}
      />,
    );
    try {
      const root = view.container.querySelector<HTMLElement>("[data-ui-editor-root]");
      expect(root?.getAttribute("data-ui-editor-compact-actions")).toBe("true");
      expect(
        view.container.querySelector("[data-ui-editor-compact-destructive]"),
      ).not.toBeNull();
      expect(
        view.container.querySelector("[data-ui-action-region] [data-ui-action-destructive]"),
      ).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });
});

describe("EditorShell close paths (4.7 rows 1-2)", () => {
  it("performs the caller close directly when no surface id is present", async () => {
    const onClose = vi.fn();
    const view = await mount(<EditorShell {...shell({ transfer: { onClose } })} />);
    try {
      await clickClose(view.container);
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });

  it("runs the header Close through the guard and stays when it says stay", async () => {
    const onClose = vi.fn();
    const surfaceId = "settings:guard-close";
    const clear = registerDirtyPredicate(surfaceId, () => true);
    const restore = setLeaveGuard(async () => "stay");
    const view = await mount(
      <EditorShell {...shell({ surfaceId, transfer: { onClose } })} />,
    );
    try {
      await clickClose(view.container);
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      restore();
      clear();
      clearTabGuards(surfaceId);
      await view.unmount();
    }
  });

  it("performs a clean close exactly once", async () => {
    const onClose = vi.fn();
    const view = await mount(
      <EditorShell {...shell({ surfaceId: "settings:guard-clean", transfer: { onClose } })} />,
    );
    try {
      await clickClose(view.container);
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      clearTabGuards("settings:guard-clean");
      await view.unmount();
    }
  });

  it("runs an overflow entry marked closes through the same guard", async () => {
    const onClose = vi.fn();
    const surfaceId = "settings:guard-overflow";
    const clear = registerDirtyPredicate(surfaceId, () => true);
    const restore = setLeaveGuard(async () => "stay");
    const view = await mount(
      <EditorShell
        {...shell({
          surfaceId,
          transfer: { onClose },
          overflow: [{ label: "Close", closes: true, onClick: onClose }],
        })}
      />,
    );
    try {
      const target = view.container.querySelector<HTMLElement>('[aria-label="More actions"]');
      expect(target).not.toBeNull();
      await act(async () => {
        target?.click();
      });
      await flush();
      const item = document.querySelector<HTMLElement>("[data-ui-overflow-item]");
      expect(item).not.toBeNull();
      await act(async () => {
        item?.click();
      });
      await flush();
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      restore();
      clear();
      clearTabGuards(surfaceId);
      await view.unmount();
    }
  });

  it("closes on Escape when no overlay layer is open and unbinds on unmount", async () => {
    const onClose = vi.fn();
    overlayStack.clear();
    const view = await mount(
      <EditorShell {...shell({ surfaceId: "settings:guard-escape", transfer: { onClose } })} />,
    );
    let mounted = true;
    try {
      expect(overlayStack.size()).toBe(0);
      await pressEscape();
      expect(onClose).toHaveBeenCalledTimes(1);

      await view.unmount();
      mounted = false;
      await pressEscape();
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      clearTabGuards("settings:guard-escape");
      if (mounted) await view.unmount();
    }
  });

  it("ignores Escape while an overlay layer owns the key", async () => {
    const onClose = vi.fn();
    overlayStack.clear();
    const view = await mount(
      <EditorShell {...shell({ surfaceId: "settings:guard-escape-layer", transfer: { onClose } })} />,
    );
    const entry = overlayStack.push({ kind: "dialog" });
    try {
      await pressEscape();
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      overlayStack.remove(entry);
      clearTabGuards("settings:guard-escape-layer");
      await view.unmount();
    }
  });

  it("ignores Escape with a modifier", async () => {
    const onClose = vi.fn();
    overlayStack.clear();
    const view = await mount(
      <EditorShell {...shell({ surfaceId: "settings:guard-escape-mod", transfer: { onClose } })} />,
    );
    try {
      await pressEscape({ shiftKey: true });
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      clearTabGuards("settings:guard-escape-mod");
      await view.unmount();
    }
  });

  it("adds no Escape listener without a surface id or for the window host", async () => {
    const pageClose = vi.fn();
    const windowClose = vi.fn();
    overlayStack.clear();
    const page = await mount(<EditorShell {...shell({ transfer: { onClose: pageClose } })} />);
    const windowed = await mount(
      <EditorShell
        {...shell({
          host: "window",
          surfaceId: "settings:guard-escape-window",
          transfer: { onClose: windowClose },
        })}
      />,
    );
    try {
      await pressEscape();
      expect(pageClose).not.toHaveBeenCalled();
      expect(windowClose).not.toHaveBeenCalled();
    } finally {
      clearTabGuards("settings:guard-escape-window");
      await page.unmount();
      await windowed.unmount();
    }
  });
});
