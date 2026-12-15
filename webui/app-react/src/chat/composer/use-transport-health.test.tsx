// @vitest-environment happy-dom
// useTransportUp: the two offline inputs of ui-composer-jobs.md 5.9.1.
// The hook is chat-scoped on purpose: a health value observed for chat A must
// never disable chat B.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query";
import { createFakeChatServer, fakeSnapshot } from "../../test/chat-server";
import { peekChatOverlay, useChatOverlay } from "../data/use-chat-queries";
import { useTransportUp } from "./use-transport-health";

const originalFetch = globalThis.fetch;

function Overlay({ chatId }: { chatId: number }) {
  useChatOverlay(chatId);
  return null;
}

function Probe({ chatId }: { chatId: number }) {
  const up = useTransportUp(chatId);
  return <span data-chat={chatId} data-up={up ? "up" : "down"} />;
}

/** `navigator.onLine` is a read-only accessor; an own override is testable. */
function setOnline(value: boolean): void {
  Object.defineProperty(navigator, "onLine", { configurable: true, get: () => value });
}

async function mount(chatIds: readonly number[]) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        {chatIds.map((chatId) => (
          <div key={chatId}>
            <Overlay chatId={chatId} />
            <Probe chatId={chatId} />
          </div>
        ))}
      </QueryClientProvider>,
    );
  });
  return {
    container,
    state(chatId: number): string | null | undefined {
      return container.querySelector(`[data-chat="${chatId}"]`)?.getAttribute("data-up");
    },
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

beforeEach(() => {
  setOnline(true);
  const server = createFakeChatServer();
  for (const chatId of [1, 2]) {
    server.route(`/chats/${chatId}/sync`, () => ({ body: fakeSnapshot() }));
    // Keep the sync stream open: a dropped stream is what marks the overlay
    // offline, and this file asserts the explicit override instead.
    server.sse(`/chats/${chatId}/sync/events`);
  }
  globalThis.fetch = server.fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  setOnline(true);
  onlineManager.setOnline(true);
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

/** The overlay turns `live` only after the first sync snapshot lands. */
async function waitForHealth(chatId: number, health: string): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (peekChatOverlay(chatId)?.getState().health === health) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
  throw new Error(`overlay ${chatId} never reached ${health}`);
}

describe("useTransportUp", { timeout: 10_000 }, () => {
  it("follows navigator.onLine across the offline and online events", async () => {
    const view = await mount([1]);
    try {
      expect(view.state(1)).toBe("up");

      setOnline(false);
      await act(async () => {
        window.dispatchEvent(new Event("offline"));
      });
      expect(view.state(1)).toBe("down");

      setOnline(true);
      await act(async () => {
        window.dispatchEvent(new Event("online"));
      });
      expect(view.state(1)).toBe("up");
    } finally {
      await view.unmount();
    }
  });

  it("reads the chat sync overlay's offline health", async () => {
    const view = await mount([1]);
    try {
      await waitForHealth(1, "live");
      expect(view.state(1)).toBe("up");

      await act(async () => {
        peekChatOverlay(1)?.markOffline();
      });
      expect(view.state(1)).toBe("down");

      await act(async () => {
        peekChatOverlay(1)?.resumeLive();
      });
      expect(view.state(1)).toBe("up");
    } finally {
      await view.unmount();
    }
  });

  it("keeps one chat's override scoped to that chat", async () => {
    const view = await mount([1, 2]);
    try {
      await waitForHealth(1, "live");
      await waitForHealth(2, "live");
      expect(peekChatOverlay(1)).toBeDefined();
      expect(peekChatOverlay(2)).toBeDefined();
      await act(async () => {
        peekChatOverlay(1)?.markOffline();
      });
      expect(peekChatOverlay(1)?.getState().health).toBe("offline");
      expect(view.state(1)).toBe("down");
      expect(view.state(2)).toBe("up");
    } finally {
      await view.unmount();
    }
  });

  it("removes every window listener on unmount", async () => {
    const view = await mount([1]);
    const removed = vi.spyOn(window, "removeEventListener");
    await view.unmount();
    const names = removed.mock.calls.map((call) => String(call[0]));
    expect(names).toEqual(expect.arrayContaining(["online", "offline", "visibilitychange"]));
  });
});
