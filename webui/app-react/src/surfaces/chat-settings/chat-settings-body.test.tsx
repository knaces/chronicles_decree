// @vitest-environment happy-dom
// The chat-settings body (ui-remaining-surfaces.md 13 P5.5 contract rows 9-10,
// D-5a-2/D-5a-3): one `EditorShell` with the fixed six-row tab map, one channel per
// tab, `activeSection` from the instance tab store, the one action region, and the
// state-kit blocks. An unknown tab id falls back to General without a prompt and
// without a write; Save is the single `PATCH`.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { ChatQueryProvider, getChatQueryClient } from "../../chat/data/query-client";
import { clearDraft } from "../../editor/draft-store";
import { clearDraftRuntime } from "../../editor/draft-controller";
import { clearTabGuards } from "../../shell/tabs/dirty-guard";
import { createFakeChatServer } from "../../test/chat-server";
import type { FakeChatServer } from "../../test/chat-server";
import { flush, waitUntil } from "../../test/wait-for";
import ChatSettingsBody from "./chat-settings-body";
import { CHAT_TAB_MAP, chatTabFor, renderedChatTabs } from "./chat-tab-map";
import { clearTab, peekTab, setTab } from "../instance-tab";
import "../index";

vi.setConfig({ testTimeout: 20_000 });

const KEY = "chat-settings@chat:12";
const CHAT = 12;

const CARD = {
  name: "vessel",
  instructions: [{ name: "tone", instructions: "Keep it wry." }],
  post_instructions: [],
  scenarios: [{ name: "storm", note: "A tempest." }],
};

const SESSION = {
  id: CHAT,
  universe: "vessel",
  name: "Harbor",
  scenario: "storm",
  connection_id: 0,
  instructions: {},
  post_instructions: {},
  promptbook: {},
  promptbook_refs: [],
  created_at: 1,
  last_activity: 2,
  turns: 3,
  party: {
    enabled: true,
    trigger_mode: "normal",
    party_response: "grouped",
    universe_response: "user",
    sort: "position",
    group_connection: "party",
    chain_limit: 4,
    party_response_connection: 0,
    party_generation_connection: 0,
    display: "both",
    party_generation: {},
    universe_generation: {
      user: {},
      party: { pacing: { select: [], index: 0 } },
    },
  },
  image: { image_style: "ink wash", focus: "env", max_tokens: 4000 },
  image_inherited: { image_style: "ink wash", focus: "env", max_tokens: 4000 },
  image_overrides: {},
  history: { main_turns: 200, older_turns: 100, main_images: 50, older_images: 25 },
  history_inherited: { main_turns: 200, older_turns: 100, main_images: 50, older_images: 25 },
  history_overrides: {},
};

let server: FakeChatServer;
let client = getChatQueryClient();

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function mount(windowKey: string): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <MantineProvider>
        <ChatQueryProvider>
          <ChatSettingsBody windowKey={windowKey} kind="chat-settings" />
        </ChatQueryProvider>
      </MantineProvider>,
    );
  });
  await flush();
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

function patches(): unknown[] {
  return server.requests
    .filter((request) => request.method === "PATCH")
    .map((request) => request.body);
}

function saveButton(container: ParentNode): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>("[data-ui-save]");
  if (!button) throw new Error("the action region has no Save");
  return button;
}

beforeEach(() => {
  client.clear();
  server = createFakeChatServer();
  server.route(`/chats/${CHAT}`, (request) => {
    if (request.method === "PATCH") {
      return { body: { ...SESSION, ...(request.body as Record<string, unknown>) } };
    }
    return { body: SESSION };
  });
  server.route(`/chats/${CHAT}/party`, () => ({ body: { party: [] } }));
  server.route("/universes/vessel", () => ({ body: CARD }));
  server.route("/user", () => ({ body: { name: "Ann", config: { promptbook: [] } } }));
  server.route("/promptbook", () => ({ body: { entries: [] } }));
  server.route("/connections", () => ({ body: { connections: [] } }));
  vi.stubGlobal("fetch", server.fetch);
  window.history.replaceState(null, "", "/react/chat/12");
});

afterEach(() => {
  client.clear();
  vi.unstubAllGlobals();
  clearTab(KEY);
  clearDraft(KEY);
  clearDraftRuntime(KEY);
  clearTabGuards(KEY);
  document.body.innerHTML = "";
});

describe("chat settings tab map", () => {
  it("declares exactly six tabs in IA order and renders every one", () => {
    expect(CHAT_TAB_MAP.map((row) => row.id)).toEqual([
      "general",
      "party",
      "images",
      "history",
      "regex",
      "compression",
    ]);
    expect(renderedChatTabs().map((row) => row.id)).toEqual([
      "general",
      "party",
      "images",
      "history",
      "regex",
      "compression",
    ]);
    // Every row renders; only junk falls back to the one default tab.
    expect(chatTabFor("regex").id).toBe("regex");
    expect(chatTabFor("compression").id).toBe("compression");
    expect(chatTabFor("general").id).toBe("general");
    expect(chatTabFor("images").id).toBe("images");
    expect(chatTabFor("nope").id).toBe("general");
  });
});

describe("chat settings body", () => {
  it("renders one shell, the General section, and the one action region", async () => {
    const view = await mount(KEY);
    try {
      await waitUntil(
        () => view.container.querySelector('[data-ui-ready="surface"]') !== null,
      );
      const root = view.container.querySelector('[data-ui-surface="chat-settings"]');
      expect(root).not.toBeNull();
      expect(view.container.querySelectorAll("[data-ui-editor-root]")).toHaveLength(1);
      expect(view.container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
      expect(root?.getAttribute("data-ui-chat-id")).toBe(String(CHAT));

      // The master document is the window host: no shell header, the window chrome
      // owns the title and the transfers.
      const shell = view.container.querySelector("[data-ui-editor-root]");
      expect(shell?.getAttribute("data-ui-editor-host")).toBe("window");
      expect(view.container.querySelector("[data-ui-editor-header]")).toBeNull();

      // The six-tab set is fixed: every row renders in IA order.
      const tabs = Array.from(view.container.querySelectorAll("[data-ui-editor-tabs] [role='tab']"));
      expect(tabs).toHaveLength(6);
      expect(tabs.map((tab) => tab.textContent)).toEqual([
        "General",
        "Party",
        "Images",
        "History",
        "Regex",
        "Compression",
      ]);

      // Clean surface: Save is disabled and no write happened.
      expect(saveButton(view.container).disabled).toBe(true);
      expect(patches()).toEqual([]);
      expect(peekTab(KEY)).toBeUndefined();
    } finally {
      await view.unmount();
    }
  });

  it("falls back to General for an unknown tab id, without prompting", async () => {
    setTab(KEY, "nope");
    const view = await mount(KEY);
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-ready="surface"]') !== null);
      const tabs = Array.from(view.container.querySelectorAll("[data-ui-editor-tabs] [role='tab']"));
      expect(tabs).toHaveLength(6);
      expect(tabs[0]?.textContent).toContain("General");
      const field = view.container.querySelector<HTMLElement>("[data-ui-general-name]");
      const name = field instanceof HTMLInputElement ? field : field?.querySelector("input");
      expect(name).not.toBeNull();
      expect((name as HTMLInputElement).value).toBe("Harbor");
      // The strip handled the unknown id; the store still holds what was asked for
      // and nothing was written to the chat.
      expect(peekTab(KEY)).toBe("nope");
      expect(patches()).toEqual([]);
    } finally {
      await view.unmount();
    }
  });

  it("switches across all six tabs without prompting or writing", async () => {
    const view = await mount(KEY);
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-ready="surface"]') !== null);
      const tab = (label: string): HTMLElement | undefined =>
        Array.from(
          view.container.querySelectorAll<HTMLElement>("[data-ui-editor-tabs] [role='tab']"),
        ).find((node) => (node.textContent ?? "").trim() === label);

      await act(async () => {
        tab("Party")?.click();
      });
      await waitUntil(
        () => view.container.querySelector('[data-ui-chat-tab="party"]') !== null,
      );
      expect(peekTab(KEY)).toBe("party");

      await act(async () => {
        tab("Images")?.click();
      });
      await waitUntil(
        () => view.container.querySelector('[data-ui-chat-tab="images"]') !== null,
      );

      await act(async () => {
        tab("History")?.click();
      });
      await waitUntil(
        () => view.container.querySelector('[data-ui-chat-tab="history"]') !== null,
      );

      await act(async () => {
        tab("Regex")?.click();
      });
      await waitUntil(
        () => view.container.querySelector('[data-ui-chat-tab="regex"]') !== null,
      );

      await act(async () => {
        tab("Compression")?.click();
      });
      await waitUntil(
        () => view.container.querySelector('[data-ui-chat-tab="compression"]') !== null,
      );

      // A tab switch is session state: no guard prompt, no request.
      expect(patches()).toEqual([]);
      expect(saveButton(view.container).disabled).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it("saves an Images edit as one image block through the shell's Save", async () => {
    setTab(KEY, "images");
    const view = await mount(KEY);
    try {
      await waitUntil(
        () => view.container.querySelector('[data-ui-chat-tab="images"]') !== null,
      );
      const field = view.container.querySelector<HTMLElement>(
        '[data-ui-chat-field="image_style"] textarea',
      );
      if (!field) throw new Error("the image style field is missing");

      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(
          window.HTMLTextAreaElement.prototype,
          "value",
        )?.set;
        setter?.call(field, "oil paint");
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await flush();
      expect(saveButton(view.container).disabled).toBe(false);
      // No per-tab Save and no write before the one Save.
      expect(view.container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
      expect(view.container.querySelectorAll("[data-ui-save]")).toHaveLength(1);
      expect(patches()).toEqual([]);

      const invalidate = vi.spyOn(client, "invalidateQueries");
      await act(async () => {
        saveButton(view.container).click();
      });
      await flush();

      expect(patches()).toEqual([{ image: { image_style: "oil paint" } }]);
      const keys = invalidate.mock.calls.map(([arg]) => arg?.queryKey);
      expect(keys).toEqual([["chat", CHAT, "session"]]);
      invalidate.mockRestore();
    } finally {
      await view.unmount();
    }
  });

  it("saves the draft's diff as the one PATCH and refreshes the session", async () => {
    const view = await mount(KEY);
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-ready="surface"]') !== null);
      const field = view.container.querySelector<HTMLElement>("[data-ui-general-name]");
      const input = field instanceof HTMLInputElement ? field : field?.querySelector("input");
      if (!input) throw new Error("the name input is missing");

      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype,
          "value",
        )?.set;
        setter?.call(input, "Harbor II");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await flush();
      expect(saveButton(view.container).disabled).toBe(false);

      const invalidate = vi.spyOn(client, "invalidateQueries");
      await act(async () => {
        saveButton(view.container).click();
      });
      await flush();

      // One write, only the changed key, and the session row is re-read.
      expect(patches()).toEqual([{ name: "Harbor II" }]);
      const keys = invalidate.mock.calls.map(([arg]) => arg?.queryKey);
      expect(keys).toEqual([["chat", CHAT, "session"]]);
      invalidate.mockRestore();
    } finally {
      await view.unmount();
    }
  });

  it("renders the popout host header with its guarded Close", async () => {
    window.history.replaceState(null, "", "/react/window/chat-settings?chat=12&tab=general");
    const view = await mount(KEY);
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-ready="surface"]') !== null);
      const shell = view.container.querySelector("[data-ui-editor-root]");
      expect(shell?.getAttribute("data-ui-editor-host")).toBe("popout");
      expect(view.container.querySelector("[data-ui-editor-header]")).not.toBeNull();
      expect(view.container.querySelector('[data-ui-transfer="close"]')).not.toBeNull();
      expect(view.container.querySelector("[data-ui-editor-title]")?.textContent).toBe(
        "Chat settings",
      );
    } finally {
      await view.unmount();
      window.history.replaceState(null, "", "/react/chat/12");
    }
  });

  it("renders the no-chat empty state for a key without a numeric chat", async () => {
    const view = await mount("chat-settings@global");
    try {
      expect(view.container.textContent).toContain("No chat selected.");
      expect(view.container.querySelector('[data-ui-state="empty"]')).not.toBeNull();
      expect(view.container.querySelector("[data-ui-editor-root]")).toBeNull();
      expect(server.requests).toHaveLength(0);
    } finally {
      await view.unmount();
    }
  });
});
