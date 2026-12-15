// @vitest-environment happy-dom
import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ComposerRow2 } from "./composer-row-2";
import type { ComposerRow2Props } from "./composer-row-2";

const CONNECTIONS = [{ id: 1, name: "Local", type: "chat" as const, model: "local-1" }];

function props(overrides: Partial<ComposerRow2Props> = {}): ComposerRow2Props {
  return {
    chatId: 1,
    mode: "chat",
    command: null,
    connections: CONNECTIONS,
    selectedConnectionId: 1,
    onModeChange: () => {},
    quickReplies: [
      { name: "Greet", text: "Hello.", shortcut: "/hi", position: 1 },
      { name: "Bow", text: "She bows.", shortcut: "/bow", position: 2 },
    ],
    sendImmediately: [],
    confirmCancel: true,
    onConfirmCancelChange: () => {},
    onInsertQuickReply: () => {},
    onSendQuickReply: () => {},
    onInsertCommand: () => {},
    ...overrides,
  };
}

// The row is layout only: no profile read, so no fake server. The connection
// picker still resolves its chat patch through a Query client, hence the bare
// provider here.
async function mount(element: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <MantineProvider>
        <QueryClientProvider client={client}>{element}</QueryClientProvider>
      </MantineProvider>,
    );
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

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("ComposerRow2", () => {
  it("declares the five row-2 controls", async () => {
    const view = await mount(<ComposerRow2 {...props()} />);
    try {
      const row = view.container.querySelector('[data-composer-row="2"]');
      expect(row).not.toBeNull();
      for (const control of ["mode", "connection", "quick-actions", "starred", "overflow"]) {
        expect(
          view.container.querySelector(`[data-composer-control="${control}"]`),
          control,
        ).not.toBeNull();
      }
    } finally {
      await view.unmount();
    }
  });

  it("disables Starred when the window layer is unavailable", async () => {
    const view = await mount(<ComposerRow2 {...props()} />);
    try {
      const starred = view.container.querySelector<HTMLButtonElement>(
        '[data-composer-control="starred"]',
      );
      expect(starred?.disabled).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it("opens the starred window when a handler is provided", async () => {
    const onOpenStarred = vi.fn();
    const view = await mount(<ComposerRow2 {...props({ onOpenStarred })} />);
    try {
      const starred = view.container.querySelector<HTMLButtonElement>(
        '[data-composer-control="starred"]',
      );
      expect(starred?.disabled).toBe(false);
      await act(async () => {
        starred?.click();
      });
      expect(onOpenStarred).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });

  it("renders the confirm preference from props and reports a toggle", async () => {
    const onConfirmCancelChange = vi.fn();
    const view = await mount(
      <ComposerRow2 {...props({ confirmCancel: true, onConfirmCancelChange })} />,
    );
    try {
      const overflow = view.container.querySelector<HTMLElement>(
        '[data-composer-control="overflow"]',
      );
      await act(async () => {
        overflow?.click();
      });
      await settle();
      const text = document.body.textContent ?? "";
      expect(text).toContain("Manage quick replies");
      expect(text).toContain("Commands and macros");
      expect(text).toContain("Confirm before stopping");
      const toggle = document.body.querySelector<HTMLElement>("[data-confirm-cancel]");
      expect(toggle?.getAttribute("data-confirm-cancel")).toBe("true");
      await act(async () => {
        toggle?.click();
      });
      expect(onConfirmCancelChange).toHaveBeenCalledTimes(1);
      expect(onConfirmCancelChange).toHaveBeenCalledWith(false);
    } finally {
      await view.unmount();
    }
  });

  it("mirrors the off state of the confirm preference", async () => {
    const view = await mount(<ComposerRow2 {...props({ confirmCancel: false })} />);
    try {
      const overflow = view.container.querySelector<HTMLElement>(
        '[data-composer-control="overflow"]',
      );
      await act(async () => {
        overflow?.click();
      });
      await settle();
      const toggle = document.body.querySelector<HTMLElement>("[data-confirm-cancel]");
      expect(toggle?.getAttribute("data-confirm-cancel")).toBe("false");
      expect(toggle?.getAttribute("aria-checked")).toBe("false");
    } finally {
      await view.unmount();
    }
  });

  it("inserts quick replies and sends immediate ones", async () => {
    const onInsertQuickReply = vi.fn();
    const onSendQuickReply = vi.fn();
    const view = await mount(
      <ComposerRow2
        {...props({
          onInsertQuickReply,
          onSendQuickReply,
          sendImmediately: ["Bow"],
        })}
      />,
    );
    const clickChip = async (label: string) => {
      const direct = view.container.querySelector<HTMLElement>(`[aria-label="${label}"]`);
      if (direct) {
        await act(async () => {
          direct.click();
        });
        return;
      }
      const more = view.container.querySelector<HTMLElement>('[aria-label="More actions"]');
      await act(async () => {
        more?.click();
      });
      await settle();
      const item = Array.from(
        document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'),
      ).find((node) => node.textContent === label);
      await act(async () => {
        item?.click();
      });
    };
    try {
      await clickChip("Greet");
      await clickChip("Bow");
      expect(onInsertQuickReply).toHaveBeenCalledTimes(1);
      expect(onSendQuickReply).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });
});
