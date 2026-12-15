// @vitest-environment happy-dom
// Party dialogs (ui-remaining-surfaces.md 9.1, Phase 2 P5.2a): the member config
// dialog writes one control per PUT, keeps the server-owned `state` and every
// unknown config key, and reports a failed write inline; the add dialog is one
// Combobox over the profile characters that POSTs the character id as `persona`
// (never a row id, never a config).

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { ModalsProvider, modals } from "@mantine/modals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PartyMemberRow } from "../../chat/data/wire";
import { overlayStack } from "../../shell/overlay-stack";
import { createFakeChatServer } from "../../test/chat-server";
import type { FakeChatServer } from "../../test/chat-server";
import { flush, waitUntil } from "../../test/wait-for";
import { openMemberDialog } from "./party-member-dialog";
import { openAddMemberDialog } from "./member-picker";

vi.setConfig({ testTimeout: 20_000 });

const CHARACTERS = {
  characters: [
    { id: 7, name: "7L7_Mira" },
    { id: 8, name: "7L7_Asha" },
    { id: 9, name: "7L7_Kesh" },
  ],
};

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function mount(element: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(element);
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

function tree(client: QueryClient, child: ReactElement): ReactElement {
  return (
    <MantineProvider>
      <ModalsProvider>
        <QueryClientProvider client={client}>{child}</QueryClientProvider>
      </ModalsProvider>
    </MantineProvider>
  );
}

function dialogRoot(name: "member" | "add"): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-ui-party-dialog="${name}"]`);
}

function fieldInput(field: string): HTMLInputElement | null {
  return document.querySelector<HTMLInputElement>(
    `[data-ui-party-field="${field}"] input, input[data-ui-party-field="${field}"]`,
  );
}

async function type(input: HTMLInputElement | null, value: string): Promise<void> {
  if (!input) throw new Error("input missing");
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  if (!setter) throw new Error("value setter missing");
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function blur(input: HTMLInputElement | null): Promise<void> {
  if (!input) throw new Error("input missing");
  await act(async () => {
    input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    input.blur();
  });
  await flush();
}

async function click(node: Element | null): Promise<void> {
  if (!node) throw new Error("click target missing");
  await act(async () => {
    (node as HTMLElement).click();
  });
  await flush();
}

let server: FakeChatServer;
let client: QueryClient;

function configWithTriggers(): Record<string, unknown> {
  return {
    triggers: {
      turn: { every: 2, basis: "round" },
      toggle: { keywords: ["ash"], active: true },
    },
    state: { present: true, last_spoke_turn: 9 },
    custom: { keep: "me" },
  };
}

beforeEach(() => {
  server = createFakeChatServer();
  server.route("/characters", () => ({ body: CHARACTERS }));
  server.route("/chats/1/party/7", () => ({ status: 204 }));
  server.route("/chats/1/party", () => ({ status: 201, body: { id: 12, persona: 8 } }));
  vi.stubGlobal("fetch", server.fetch);
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
});

afterEach(async () => {
  await act(async () => {
    modals.closeAll();
  });
  client.clear();
  vi.unstubAllGlobals();
  overlayStack.clear();
  document.body.innerHTML = "";
});

describe("member config dialog", () => {
  it("writes one field per PUT and preserves state and unknown keys", async () => {
    const row: PartyMemberRow = { id: 7, persona: 8, config: configWithTriggers() };
    const write = vi.fn(async () => {});
    const host = {
      memberId: 7,
      name: "7L7_Asha",
      read: () => ({ persona: row.persona, config: row.config }),
      write,
    };
    const view = await mount(
      tree(
        client,
        <button type="button" data-open onClick={() => openMemberDialog(host)}>
          open
        </button>,
      ),
    );
    try {
      await click(view.container.querySelector("[data-open]"));
      await waitUntil(() => dialogRoot("member") !== null);
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain("7L7_Asha");

      // A keyword edit commits through one PUT and spreads the stored triggers,
      // the server-owned state, and the unknown `custom` key back unchanged.
      const keywords = fieldInput("keywords");
      await type(keywords, "harbor, tide");
      await blur(keywords);
      await waitUntil(() => write.mock.calls.length === 1);
      const config = (write.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
      expect(config).toEqual({
        triggers: {
          turn: { every: 2, basis: "round" },
          toggle: { keywords: ["ash"], active: true },
          keywords: { keywords: ["harbor", "tide"] },
        },
        state: { present: true, last_spoke_turn: 9 },
        custom: { keep: "me" },
      });
    } finally {
      await view.unmount();
    }
  });

  it("reports a failed write inline and drops the local flip", async () => {
    const row: PartyMemberRow = {
      id: 7,
      persona: 8,
      config: { enabled: true, state: { present: false } },
    };
    const host = {
      memberId: 7,
      name: "7L7_Asha",
      read: () => ({ persona: row.persona, config: row.config }),
      write: vi.fn(async () => {
        throw new Error("nope");
      }),
    };
    const view = await mount(
      tree(
        client,
        <button type="button" data-open onClick={() => openMemberDialog(host)}>
          open
        </button>,
      ),
    );
    try {
      await click(view.container.querySelector("[data-open]"));
      await waitUntil(() => dialogRoot("member") !== null);
      const enabled = fieldInput("enabled");
      expect(enabled?.checked).toBe(true);
      await click(enabled);
      await waitUntil(() => dialogRoot("member")?.querySelector("[data-ui-party-dialog-error]") !== null);
      expect(dialogRoot("member")?.querySelector("[data-ui-party-dialog-error]")?.textContent).toContain(
        "Request failed",
      );
      // The server never moved, so the control returns to the stored value.
      expect(fieldInput("enabled")?.checked).toBe(true);
    } finally {
      await view.unmount();
    }
  });
});

describe("add member dialog", () => {
  it("posts the picked character id as persona and sends no row id or config", async () => {
    const add = vi.fn(async () => {});
    const view = await mount(
      tree(
        client,
        <button
          type="button"
          data-open
          onClick={() => openAddMemberDialog({ existing: [7], add })}
        >
          add
        </button>,
      ),
    );
    try {
      await click(view.container.querySelector("[data-open]"));
      await waitUntil(() => dialogRoot("add") !== null);
      await waitUntil(() => dialogRoot("add")?.querySelector('[data-ui-party-option="8"]') != null);
      // A character already on the roster is not offered again.
      expect(dialogRoot("add")?.querySelector('[data-ui-party-option="7"]')).toBeNull();
      expect(dialogRoot("add")?.querySelector("[data-ui-party-library-link]")).not.toBeNull();

      await click(dialogRoot("add")?.querySelector('[data-ui-party-option="8"]') ?? null);
      await waitUntil(() => add.mock.calls.length === 1);
      expect(add.mock.calls[0]).toEqual([8]);
      expect(server.requests.some((request) => request.path === "/chats/1/party")).toBe(false);
    } finally {
      await view.unmount();
    }
  });

  it("filters the Combobox by the profile character name", async () => {
    const add = vi.fn(async () => {});
    const view = await mount(
      tree(
        client,
        <button
          type="button"
          data-open
          onClick={() => openAddMemberDialog({ existing: [], add })}
        >
          add
        </button>,
      ),
    );
    try {
      await click(view.container.querySelector("[data-open]"));
      await waitUntil(() => dialogRoot("add")?.querySelector('[data-ui-party-option="9"]') != null);
      await type(fieldInput("persona"), "kesh");
      await flush();
      expect(dialogRoot("add")?.querySelector('[data-ui-party-option="9"]')).not.toBeNull();
      expect(dialogRoot("add")?.querySelector('[data-ui-party-option="7"]')).toBeNull();
      expect(dialogRoot("add")?.querySelector('[data-ui-party-option="8"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});
