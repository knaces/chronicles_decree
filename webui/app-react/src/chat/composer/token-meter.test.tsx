// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { createFakeChatServer } from "../../test/chat-server";
import { clearTokenCache, TokenMeter } from "./token-meter";

const originalFetch = globalThis.fetch;

function server(): ReturnType<typeof createFakeChatServer> {
  const fake = createFakeChatServer();
  fake.route("/tokens", () => ({ body: { tokens: 7, encoding: "cl100k_base" } }));
  return fake;
}

interface Mounted {
  container: HTMLDivElement;
  render(text: string, connectionId: number | null): Promise<void>;
  unmount(): Promise<void>;
}

async function mount(text: string, connectionId: number | null): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const draw = async (nextText: string, nextConnection: number | null) => {
    await act(async () => {
      root.render(
        <MantineProvider>
          <TokenMeter text={nextText} connectionId={nextConnection} />
        </MantineProvider>,
      );
    });
  };
  await draw(text, connectionId);
  return {
    container,
    render: draw,
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe("TokenMeter", () => {
  beforeEach(() => {
    clearTokenCache();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
  });

  it("issues one request per 300 ms burst", async () => {
    const fake = server();
    globalThis.fetch = fake.fetch;
    const view = await mount("hello world", 1);
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(299);
      });
      expect(fake.requests.filter((request) => request.path === "/tokens")).toHaveLength(0);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(fake.requests.filter((request) => request.path === "/tokens")).toHaveLength(1);

      await view.render("hello world!", 1);
      await view.render("hello world!!", 1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(299);
      });
      expect(fake.requests.filter((request) => request.path === "/tokens")).toHaveLength(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      const calls = fake.requests.filter((request) => request.path === "/tokens");
      expect(calls).toHaveLength(2);
      expect(calls[1]?.body).toMatchObject({ text: "hello world!!", connection_id: 1 });
    } finally {
      await view.unmount();
    }
  });

  it("renders the count and the draft-only tooltip", async () => {
    const fake = server();
    globalThis.fetch = fake.fetch;
    const view = await mount("hello", 1);
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      const count = view.container.querySelector("[data-token-count]");
      expect(count?.textContent).toBe("~7");
      expect(view.container.querySelector("[data-composer-control='token-meter']")).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("renders a dash on failure and never blocks the composer", async () => {
    const fake = createFakeChatServer();
    fake.route("/tokens", () => ({ status: 500, body: { error: "boom" } }));
    globalThis.fetch = fake.fetch;
    const view = await mount("hello", 1);
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(view.container.querySelector("[data-token-status]")?.getAttribute("data-token-status")).toBe(
        "unavailable",
      );
      expect(view.container.querySelector("[data-token-count]")?.textContent).toBe("-");
    } finally {
      await view.unmount();
    }
  });

  it("is disabled without a connection and sends nothing", async () => {
    const fake = server();
    globalThis.fetch = fake.fetch;
    const view = await mount("hello", null);
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(fake.requests).toHaveLength(0);
      expect(view.container.querySelector("[data-token-status]")?.getAttribute("data-token-status")).toBe(
        "disabled",
      );
      expect(
        view.container.querySelector("[data-composer-control='token-meter']")?.getAttribute("aria-label"),
      ).toBe("Choose a connection");
    } finally {
      await view.unmount();
    }
  });
});
