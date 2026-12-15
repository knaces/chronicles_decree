// @vitest-environment happy-dom
// The Party tab (ui-remaining-surfaces.md 13 P5.5 contract row 11, D-5a-7): the
// real `useDraft` + `partyChannel` seam, the three sections, the effective
// choices with the appends from the raw layer, the two collapsed instruction
// sets, one connection picker for both stored keys, and no request before the
// shell's Save.

import { act, useMemo } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { QueryClientProvider } from "@tanstack/react-query";
import { getChatQueryClient } from "../../chat/data/query-client";
import { clearDraft } from "../../editor/draft-store";
import { clearDraftRuntime, useDraft } from "../../editor/draft-controller";
import { clearTabGuards } from "../../shell/tabs/dirty-guard";
import { createFakeChatServer } from "../../test/chat-server";
import type { FakeChatServer } from "../../test/chat-server";
import { flush, waitUntil } from "../../test/wait-for";
import { PartyTab } from "./party-tab";
import { partyChannel } from "./channels/party";
import type { PartyValue } from "./channels/party";

vi.setConfig({ testTimeout: 20_000 });

const SURFACE = "chat-settings@chat:12";
const CHAT = 12;

const PARTY = {
  enabled: true,
  trigger_mode: "normal",
  party_response: "grouped",
  universe_response: "user",
  sort: "position",
  group_connection: "party",
  chain_limit: 8,
  party_response_connection: 5,
  party_generation_connection: 5,
  display: "both",
  party_generation: {
    single: "base single",
    single_sticky: "",
    group: "",
    group_sticky: "",
    post_instruct: "",
    post_instruct_piggyback: "",
  },
  universe_generation: {
    user: { header: "", footer: "", final_instruct: "" },
    party: {
      pacing: { select: ["slow", "fast"], index: 1 },
      header: "",
      footer: "",
      post_instruct: "",
      final_instruct: "",
      connection_id: 0,
    },
  },
};

const SESSION = {
  id: CHAT,
  universe: "vessel",
  name: "Harbor",
  created_at: 1,
  last_activity: 2,
  turns: 3,
  party: PARTY,
  party_overrides: { party_generation: { single: "chat single" } },
};

const CONNECTIONS = {
  connections: [
    { id: 5, name: "Storm API", type: "chat", config: { model: "storm-1" } },
    { id: 9, name: "Pictures only", type: "image" },
  ],
};

function Harness({ chatId }: { chatId: number }): ReactElement {
  const channels = useMemo(() => [partyChannel(chatId)], [chatId]);
  const draft = useDraft(SURFACE, channels, { title: "Chat settings" });
  const value = draft.values.party as PartyValue | undefined;
  return (
    <div>
      <span data-marker="value">{value === undefined ? "" : JSON.stringify(value)}</span>
      <span data-marker="dirty">{String(draft.isDirty)}</span>
      {value === undefined ? null : <PartyTab chatId={chatId} draft={draft} />}
    </div>
  );
}

let server: FakeChatServer;
let client = getChatQueryClient();

function party(container: ParentNode): PartyValue {
  const raw = container.querySelector('[data-marker="value"]')?.textContent ?? "";
  if (raw === "") throw new Error("the party channel has not loaded");
  return JSON.parse(raw) as PartyValue;
}

function dirty(container: ParentNode): boolean {
  return container.querySelector('[data-marker="dirty"]')?.textContent === "true";
}

async function click(element: Element | null | undefined): Promise<void> {
  if (!element) throw new Error("click target is missing");
  await act(async () => {
    (element as HTMLElement).click();
  });
  await flush();
}

async function typeInto(element: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  await act(async () => {
    const proto =
      element instanceof HTMLTextAreaElement
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    setter?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
}

function control(container: ParentNode, scope: string): HTMLElement {
  const found = container.querySelector<HTMLElement>(`[${scope}]`);
  if (!found) throw new Error(`${scope} is missing`);
  return found;
}

function inputOf(container: ParentNode, scope: string): HTMLInputElement {
  const found = control(container, scope);
  if (found instanceof HTMLInputElement) return found;
  const input = found.querySelector<HTMLInputElement>("input");
  if (!input) throw new Error(`${scope} has no input`);
  return input;
}

function textareaOf(container: ParentNode, key: string): HTMLTextAreaElement {
  const textarea = container.querySelector<HTMLTextAreaElement>(
    `[data-ui-chat-field="${key}"] textarea`,
  );
  if (!textarea) throw new Error(`the ${key} textarea is missing`);
  return textarea;
}

/** Opens one Mantine Select inside `scope` and picks the option with this label. */
async function choose(container: Element, scope: string, label: string): Promise<void> {
  const input = inputOf(container, scope);
  await click(input);
  const controls = input.getAttribute("aria-controls");
  const dropdown = controls === null ? null : document.getElementById(controls);
  const option = Array.from(dropdown?.querySelectorAll('[role="option"]') ?? []).find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (!option) throw new Error(`option "${label}" is missing for ${scope}`);
  await click(option);
}

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function mount(): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <MantineProvider>
        <QueryClientProvider client={client}>
          <Harness chatId={CHAT} />
        </QueryClientProvider>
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
      clearDraft(SURFACE);
      clearDraftRuntime(SURFACE);
      clearTabGuards(SURFACE);
      container.remove();
    },
  };
}

beforeEach(() => {
  client.clear();
  server = createFakeChatServer();
  server.route(`/chats/${CHAT}`, (request) =>
    request.method === "PATCH" ? { body: SESSION } : { body: SESSION },
  );
  server.route(`/chats/${CHAT}/party`, () => ({ body: { party: [] } }));
  server.route("/connections", () => ({ body: CONNECTIONS }));
  server.route("/user", () => ({ body: { name: "Ann", config: {} } }));
  vi.stubGlobal("fetch", server.fetch);
  window.history.replaceState(null, "", "/react/chat/12");
});

afterEach(() => {
  client.clear();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

function patches(): unknown[] {
  return server.requests
    .filter((request) => request.method === "PATCH")
    .map((request) => request.body);
}

describe("Party tab", () => {
  it("renders the effective choices, the raw appends, and both instruction sets", async () => {
    const view = await mount();
    try {
      await waitUntil(() => view.container.querySelector('[data-marker="value"]')?.textContent !== "");
      expect(view.container.querySelector('[data-ui-chat-tab="party"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-party-section="general"]')).not.toBeNull();
      expect(
        view.container.querySelector('[data-ui-party-section="party_generation"]'),
      ).not.toBeNull();
      expect(
        view.container.querySelector('[data-ui-party-section="universe_generation"]'),
      ).not.toBeNull();

      expect(inputOf(view.container, 'data-ui-chat-field="enabled"').checked).toBe(true);
      expect(inputOf(view.container, 'data-ui-chat-field="chain_limit"').value).toBe("8");
      // The appends come from the raw chat layer, not the effective text.
      expect(textareaOf(view.container, "single").value).toBe("chat single");
      expect(textareaOf(view.container, "group").value).toBe("");
      // Six party-generation boxes and seven universe boxes.
      expect(view.container.querySelectorAll("[data-ui-party-section='party_generation'] textarea"))
        .toHaveLength(6);
      expect(view.container.querySelectorAll("[data-ui-party-section='universe_generation'] textarea"))
        .toHaveLength(7);
      // The pacing picker shows the resolved index's label.
      expect(inputOf(view.container, 'data-ui-chat-field="pacing_index"').value).toBe("fast");

      expect(patches()).toEqual([]);
      expect(dirty(view.container)).toBe(false);
    } finally {
      await view.unmount();
    }
  });

  it("edits one picker for both connection keys and the append text as draft values", async () => {
    const view = await mount();
    try {
      await waitUntil(() => view.container.querySelector('[data-marker="value"]')?.textContent !== "");

      await choose(view.container, 'data-ui-chat-field="generation_connection"', "chat connection");
      expect(party(view.container).generation_connection).toBe(0);
      await choose(view.container, 'data-ui-chat-field="generation_connection"', "inherit profile");
      expect(party(view.container).generation_connection).toBe(-1);

      await typeInto(textareaOf(view.container, "single"), "chat only");
      expect(party(view.container).single).toBe("chat only");
      expect(dirty(view.container)).toBe(true);

      // Draft edits only: the shell's Save is the one write.
      expect(patches()).toEqual([]);
    } finally {
      await view.unmount();
    }
  });

  it("keeps the universe reaction connection and filter as draft values", async () => {
    const view = await mount();
    try {
      await waitUntil(() => view.container.querySelector('[data-marker="value"]')?.textContent !== "");
      await choose(view.container, 'data-ui-chat-field="universe_party_connection"', "Storm API");
      expect(party(view.container).universe_party_connection).toBe(5);
      await choose(view.container, 'data-ui-chat-field="universe_response"', "grouped (one call)");
      expect(party(view.container).universe_response).toBe("grouped");
      expect(patches()).toEqual([]);
    } finally {
      await view.unmount();
    }
  });
});
