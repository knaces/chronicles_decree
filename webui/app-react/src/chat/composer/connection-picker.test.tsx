// @vitest-environment happy-dom
import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createFakeChatServer } from "../../test/chat-server";
import { ConnectionPicker } from "./connection-picker";
import type { ConnectionOption } from "./use-composer-data";

const CONNECTIONS: ConnectionOption[] = [
  { id: 1, name: "Local", type: "chat", model: "local-1", contextSize: 8192 },
  { id: 2, name: "Remote", type: "multimodal", model: "remote-2" },
];

const originalFetch = globalThis.fetch;
let client: QueryClient;

function draw(element: ReactElement): {
  container: HTMLDivElement;
  unmount(): Promise<void>;
} {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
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

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  document.body.innerHTML = "";
});

describe("ConnectionPicker", () => {
  it("PATCHes the chat settings body when a connection is chosen", async () => {
    const server = createFakeChatServer();
    server.route("/chats/1", () => ({ status: 204 }));
    globalThis.fetch = server.fetch;

    const view = draw(
      <ConnectionPicker chatId={1} connections={CONNECTIONS} selectedId={1} />,
    );
    try {
      const trigger = view.container.querySelector<HTMLElement>(
        '[data-composer-control="connection"]',
      );
      expect(trigger?.getAttribute("data-connection-state")).toBe("ok");
      await act(async () => {
        trigger?.click();
      });
      await settle();
      const option = document.body.querySelector<HTMLElement>('[data-connection-option="2"]');
      expect(option).not.toBeNull();
      await act(async () => {
        option?.click();
      });
      await settle();
      const patch = server.requests.find(
        (request) => request.method === "PATCH" && request.path === "/chats/1",
      );
      expect(patch?.body).toEqual({ connection_id: 2 });
    } finally {
      await view.unmount();
    }
  });

  it("is disabled while a text job is live", () => {
    const view = draw(
      <ConnectionPicker
        chatId={1}
        connections={CONNECTIONS}
        selectedId={1}
        disabled
        disabledReason="Stop generation to change connection"
      />,
    );
    const trigger = view.container.querySelector<HTMLButtonElement>(
      '[data-composer-control="connection"]',
    );
    expect(trigger?.disabled).toBe(true);
    expect(trigger?.getAttribute("title")).toBe("Stop generation to change connection");
    void view.unmount();
  });

  it("shows a warning and the Settings link for a missing connection", () => {
    const view = draw(<ConnectionPicker chatId={1} connections={CONNECTIONS} selectedId={null} />);
    const trigger = view.container.querySelector(
      '[data-composer-control="connection"]',
    );
    expect(trigger?.getAttribute("data-connection-state")).toBe("missing");
    expect(trigger?.getAttribute("aria-label")).toBe("Choose connection");
    const link = view.container.querySelector<HTMLAnchorElement>("[data-connection-settings-link]");
    expect(link?.getAttribute("href")).toBe("/settings/connections");
    void view.unmount();
  });
});
