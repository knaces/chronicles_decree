// @vitest-environment happy-dom
// The Regex tab (ui-remaining-surfaces.md 13 P5.5 contract row 14, D-5a-8): the
// real `useDraft` + `regexChannel` seam, card rules before profile rules per side,
// enabled from the chat's disable list, an id-less rule rendered disabled with the
// badge, one whole-array draft edit per toggle, and no rule editing on this tab.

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
import { RegexTab } from "./regex-tab";
import { regexChannel } from "./channels/regex";
import type { RegexValue } from "./channels/regex";

vi.setConfig({ testTimeout: 20_000 });

const SURFACE = "chat-settings@chat:12";
const CHAT = 12;

const SESSION = {
  id: CHAT,
  universe: "vessel",
  created_at: 1,
  last_activity: 2,
  turns: 3,
  regex_disabled: ["profile-from"],
};

const CARD = {
  name: "vessel",
  regex: {
    from_provider: [
      { id: "card-from", name: "Card response", note: "rewrites the saved turn" },
      { name: "Card draft" },
    ],
    to_provider: [{ id: "card-to", name: "Card request" }],
  },
};

const USER = {
  config: {
    regex: {
      from_provider: [{ id: "profile-from", name: "Profile response" }],
      to_provider: [{ id: "profile-to", name: "Profile request" }],
    },
  },
};

function Harness({ chatId }: { chatId: number }): ReactElement {
  const channels = useMemo(() => [regexChannel(chatId)], [chatId]);
  const draft = useDraft(SURFACE, channels, { title: "Chat settings" });
  const value = draft.values.regex as RegexValue | undefined;
  return (
    <div>
      <span data-marker="value">{value === undefined ? "" : JSON.stringify(value)}</span>
      <span data-marker="dirty">{String(draft.isDirty)}</span>
      {value === undefined ? null : <RegexTab chatId={chatId} draft={draft} />}
    </div>
  );
}

let server: FakeChatServer;
let client = getChatQueryClient();

function value(container: ParentNode): RegexValue {
  const raw = container.querySelector('[data-marker="value"]')?.textContent ?? "";
  if (raw === "") throw new Error("the regex channel has not loaded");
  return JSON.parse(raw) as RegexValue;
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

/** The native input inside one hook, whether the hook landed on it or its root. */
function inputOf(container: ParentNode, scope: string): HTMLInputElement {
  const found = container.querySelector<HTMLElement>(`[${scope}]`);
  if (!found) throw new Error(`${scope} is missing`);
  if (found instanceof HTMLInputElement) return found;
  const input = found.querySelector<HTMLInputElement>("input");
  if (!input) throw new Error(`${scope} has no input`);
  return input;
}

function toggles(container: ParentNode): string[] {
  return Array.from(container.querySelectorAll("[data-ui-regex-toggle]")).map(
    (node) => node.getAttribute("data-ui-regex-toggle") ?? "",
  );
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
  server.route(`/chats/${CHAT}`, () => ({ body: SESSION }));
  server.route(`/chats/${CHAT}/party`, () => ({ body: { party: [] } }));
  server.route("/universes/vessel", () => ({ body: CARD }));
  server.route("/user", () => ({ body: USER }));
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

describe("Regex tab", () => {
  it("renders card rules before profile rules, grouped by side", async () => {
    const view = await mount();
    try {
      await waitUntil(() => toggles(view.container).length === 5);
      expect(view.container.querySelector('[data-ui-chat-tab="regex"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-regex-side="from_provider"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-regex-side="to_provider"]')).not.toBeNull();
      expect(toggles(view.container)).toEqual([
        "card-from",
        "none",
        "profile-from",
        "card-to",
        "profile-to",
      ]);
      const text = view.container.querySelector('[data-ui-chat-tab="regex"]')?.textContent ?? "";
      expect(text).toContain("rewrites the saved message");
      expect(text).toContain("request patching");
      expect(text).toContain("card");
      expect(text).toContain("profile");
      expect(patches()).toEqual([]);
      expect(dirty(view.container)).toBe(false);
    } finally {
      await view.unmount();
    }
  });

  it("derives enabled from regex_disabled and disables a rule with no id", async () => {
    const view = await mount();
    try {
      await waitUntil(() => toggles(view.container).length === 5);
      expect(inputOf(view.container, 'data-ui-regex-toggle="card-from"').checked).toBe(true);
      expect(inputOf(view.container, 'data-ui-regex-toggle="profile-from"').checked).toBe(false);
      // An id-less rule cannot toggle: no id means no key in the disable list.
      const unassigned = inputOf(view.container, 'data-ui-regex-toggle="none"');
      expect(unassigned.disabled).toBe(true);
      expect(unassigned.checked).toBe(true);
      expect(
        view.container.querySelector('[data-ui-chat-tab="regex"]')?.textContent,
      ).toContain("save the rule to assign an id");
    } finally {
      await view.unmount();
    }
  });

  it("writes the whole disable array as one draft edit and issues no request", async () => {
    const view = await mount();
    try {
      await waitUntil(() => toggles(view.container).length === 5);
      await click(inputOf(view.container, 'data-ui-regex-toggle="card-to"'));
      expect(value(view.container)).toEqual({ disabled: ["profile-from", "card-to"] });
      expect(dirty(view.container)).toBe(true);

      await click(inputOf(view.container, 'data-ui-regex-toggle="profile-from"'));
      expect(value(view.container)).toEqual({ disabled: ["card-to"] });
      // One draft, one Save: the tab has no writer of its own.
      expect(patches()).toEqual([]);
    } finally {
      await view.unmount();
    }
  });

  it("offers no rule editing: only toggles, and the editor locations are named", async () => {
    const view = await mount();
    try {
      await waitUntil(() => toggles(view.container).length === 5);
      const tab = view.container.querySelector('[data-ui-chat-tab="regex"]');
      expect(tab?.querySelectorAll("textarea")).toHaveLength(0);
      expect(tab?.querySelectorAll('input:not([type="checkbox"])')).toHaveLength(0);
      expect(tab?.textContent).toContain("Settings - Regex");
      expect(tab?.textContent).toContain("universe editor");
    } finally {
      await view.unmount();
    }
  });
});
