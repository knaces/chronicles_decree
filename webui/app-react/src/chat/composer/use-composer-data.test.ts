// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createFakeChatServer } from "../../test/chat-server";
import {
  COMPOSER_PREFS_DEFAULTS,
  SEND_IMMEDIATELY_PREFS_KEY,
  patchChatConnection,
  patchConfirmCancel,
  projectConnection,
  projectConnections,
  projectQuickReply,
  projectQuickReplies,
  readConfirmCancel,
  useComposerPrefs,
  useConfirmCancel,
  useConfirmCancelWriter,
} from "./use-composer-data";

const CHAT_CONNECTION = {
  id: 4,
  name: "Local",
  type: "chat",
  api_id: 1,
  config: { model: "gpt-x", params: { chat: { context_size: 8192 } } },
};

describe("connection projection", () => {
  it("accepts chat and multimodal and projects model and context size", () => {
    expect(projectConnection(CHAT_CONNECTION)).toEqual({
      id: 4,
      name: "Local",
      type: "chat",
      model: "gpt-x",
      contextSize: 8192,
    });
    const multimodal = projectConnection({
      ...CHAT_CONNECTION,
      id: 5,
      type: "multimodal",
      config: { model: "vision" },
    });
    expect(multimodal).toMatchObject({ id: 5, type: "multimodal", model: "vision" });
    expect(multimodal?.contextSize).toBeUndefined();
  });

  it("rejects non-chat-capable and malformed rows", () => {
    expect(projectConnection({ ...CHAT_CONNECTION, type: "image" })).toBeNull();
    expect(projectConnection({ ...CHAT_CONNECTION, type: "image_textgen" })).toBeNull();
    expect(projectConnection({ ...CHAT_CONNECTION, id: 0 })).toBeNull();
    expect(projectConnection({ ...CHAT_CONNECTION, id: "4" })).toBeNull();
    expect(projectConnection(null)).toBeNull();
  });

  it("omits a non-positive context size and defaults the name", () => {
    const option = projectConnection({
      id: 6,
      type: "chat",
      config: { params: { chat: { context_size: 0 } } },
    });
    expect(option).toEqual({ id: 6, name: "Connection 6", type: "chat", model: "" });
    expect(option?.contextSize).toBeUndefined();
  });

  it("projects the envelope and drops rejected rows", () => {
    expect(
      projectConnections({
        connections: [CHAT_CONNECTION, { ...CHAT_CONNECTION, id: 7, type: "image" }],
      }),
    ).toHaveLength(1);
    expect(projectConnections(null)).toEqual([]);
  });
});

describe("quick reply projection", () => {
  it("sorts by position and guards the fields", () => {
    const rows = projectQuickReplies({
      quick_replies: [
        { name: "B", text: "second", position: 2 },
        { name: "A", text: "first", shortcut: "/a", position: 1 },
        { name: "", text: "invalid", position: 3 },
        { name: "C", text: 42, position: 0 },
      ],
    });
    expect(rows.map((row) => row.name)).toEqual(["A", "B"]);
    expect(rows[0]?.shortcut).toBe("/a");
    expect(projectQuickReply({ name: "X", text: "y" })).toEqual({
      name: "X",
      text: "y",
      position: 0,
    });
  });
});

describe("patchChatConnection", () => {
  it("PATCHes the settings body and refreshes the session row", async () => {
    const server = createFakeChatServer();
    server.route("/chats/4", () => ({ status: 204 }));
    const originalFetch = globalThis.fetch;
    globalThis.fetch = server.fetch;
    try {
      const client = new QueryClient();
      const invalidate = vi.spyOn(client, "invalidateQueries");
      await patchChatConnection(4, 9, client);
      expect(server.requests[0]).toMatchObject({
        method: "PATCH",
        path: "/chats/4",
        body: { connection_id: 9 },
      });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ["chat", 4, "session"] });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("composer preferences", () => {
  beforeEach(() => {
    useComposerPrefs.setState({ ...COMPOSER_PREFS_DEFAULTS });
  });

  it("keeps only the send-immediately set browser-local (A-5)", () => {
    expect(SEND_IMMEDIATELY_PREFS_KEY).toBe("chronicles.composer.send-immediately");
    expect(Object.keys(useComposerPrefs.getState()).sort()).toEqual([
      "sendImmediately",
      "toggleSendImmediately",
    ]);
    expect(useComposerPrefs.getState().sendImmediately).toEqual([]);
  });

  it("toggles the send-immediately set", () => {
    useComposerPrefs.getState().toggleSendImmediately("Hi");
    useComposerPrefs.getState().toggleSendImmediately("Bye");
    expect(useComposerPrefs.getState().sendImmediately).toEqual(["Hi", "Bye"]);
    useComposerPrefs.getState().toggleSendImmediately("Hi");
    expect(useComposerPrefs.getState().sendImmediately).toEqual(["Bye"]);
    useComposerPrefs.getState().toggleSendImmediately("");
    expect(useComposerPrefs.getState().sendImmediately).toEqual(["Bye"]);
  });
});

function ConfirmCancelProbe() {
  const value = useConfirmCancel();
  const write = useConfirmCancelWriter();
  return createElement("button", { onClick: () => write(!value) }, value ? "on" : "off");
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function mountProbe(): Promise<{
  value(): string | null;
  click(): Promise<void>;
  unmount(): Promise<void>;
}> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      createElement(QueryClientProvider, { client }, createElement(ConfirmCancelProbe)),
    );
  });
  return {
    value: () => container.querySelector("button")?.textContent ?? null,
    async click() {
      await act(async () => {
        container.querySelector<HTMLButtonElement>("button")?.click();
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

describe("confirm-cancel preference (C-7)", () => {
  it("falls back to true at every guarded level", () => {
    expect(readConfirmCancel(undefined)).toBe(true);
    expect(readConfirmCancel(null)).toBe(true);
    expect(readConfirmCancel({ name: "Ann" })).toBe(true);
    expect(readConfirmCancel({ config: {} })).toBe(true);
    expect(readConfirmCancel({ config: { composer: {} } })).toBe(true);
    expect(readConfirmCancel({ config: { composer: { confirm_cancel: "no" } } })).toBe(true);
    expect(readConfirmCancel({ config: { composer: { confirm_cancel: false } } })).toBe(false);
    expect(readConfirmCancel({ config: { composer: { confirm_cancel: true } } })).toBe(true);
  });

  it("PATCHes the sparse composer body", async () => {
    const server = createFakeChatServer();
    server.route("/user", () => ({ body: { name: "Ann" } }));
    const originalFetch = globalThis.fetch;
    globalThis.fetch = server.fetch;
    try {
      await patchConfirmCancel(false);
      expect(server.requests[0]).toMatchObject({
        method: "PATCH",
        path: "/user",
        body: { config: { composer: { confirm_cancel: false } } },
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("reads true when the profile read fails", async () => {
    const server = createFakeChatServer();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = server.fetch;
    const probe = await mountProbe();
    try {
      await settle();
      expect(probe.value()).toBe("on");
    } finally {
      await probe.unmount();
      globalThis.fetch = originalFetch;
    }
  });

  it("flips optimistically and rolls back through the same cache entry", async () => {
    const server = createFakeChatServer();
    let failPatch: (() => void) | undefined;
    server.route("/user", (request) => {
      if (request.method === "PATCH") {
        return new Promise((resolve) => {
          failPatch = () => resolve({ status: 500, body: { error: "boom", code: "internal" } });
        });
      }
      return { body: { name: "Ann", config: { composer: { confirm_cancel: true } } } };
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = server.fetch;
    const probe = await mountProbe();
    try {
      await settle();
      expect(probe.value()).toBe("on");

      await probe.click();
      await settle();
      expect(probe.value()).toBe("off");
      expect(server.requests.at(-1)).toMatchObject({
        method: "PATCH",
        path: "/user",
        body: { config: { composer: { confirm_cancel: false } } },
      });

      expect(failPatch).toBeTypeOf("function");
      await act(async () => {
        failPatch?.();
      });
      await settle();
      expect(probe.value()).toBe("on");
    } finally {
      await probe.unmount();
      globalThis.fetch = originalFetch;
    }
  });
});
