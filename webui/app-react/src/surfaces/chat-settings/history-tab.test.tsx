// @vitest-environment happy-dom
// The History tab (ui-remaining-surfaces.md 13 P5.5 contract row 13, D-5a-6): the
// real `useDraft` + `historyChannel` seam, the five bounded fields with their
// inherited hints, the filter's inherit entry (a `clear`, never an empty value),
// per-field and reset-all clears, and no request before the shell's Save.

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
import { HistoryTab } from "./history-tab";
import { HISTORY_KEYS, historyChannel } from "./channels/history";
import type { SparseValue } from "./channels/sparse";

vi.setConfig({ testTimeout: 20_000 });

const SURFACE = "chat-settings@chat:12";
const CHAT = 12;

const INHERITED = {
  main_turns: 200,
  older_turns: 100,
  main_images: 50,
  older_images: 25,
  default_filter: "all",
};

const SESSION = {
  id: CHAT,
  universe: "vessel",
  name: "Harbor",
  created_at: 1,
  last_activity: 2,
  turns: 3,
  history: INHERITED,
  history_inherited: INHERITED,
  history_overrides: { main_turns: 300 },
};

function Harness({ chatId }: { chatId: number }): ReactElement {
  const channels = useMemo(() => [historyChannel(chatId)], [chatId]);
  const draft = useDraft(SURFACE, channels, { title: "Chat settings" });
  const value = draft.values.history as SparseValue | undefined;
  return (
    <div>
      <span data-marker="value">{value === undefined ? "" : JSON.stringify(value)}</span>
      <span data-marker="dirty">{String(draft.isDirty)}</span>
      {value === undefined ? null : <HistoryTab chatId={chatId} draft={draft} />}
    </div>
  );
}

let server: FakeChatServer;
let client = getChatQueryClient();

function value(container: ParentNode): SparseValue {
  const raw = container.querySelector('[data-marker="value"]')?.textContent ?? "";
  if (raw === "") throw new Error("the history channel has not loaded");
  return JSON.parse(raw) as SparseValue;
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

describe("History tab", () => {
  it("renders the five fields with their inherited values", async () => {
    const view = await mount();
    try {
      await waitUntil(() => view.container.querySelector('[data-marker="value"]')?.textContent !== "");
      expect(view.container.querySelector('[data-ui-chat-tab="history"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-history-section="main"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-history-section="browser"]')).not.toBeNull();
      for (const key of HISTORY_KEYS) {
        expect(view.container.querySelector(`[data-ui-chat-field="${key}"]`), key).not.toBeNull();
        expect(
          view.container.querySelector(`[data-ui-chat-inherited="${key}"]`),
          key,
        ).not.toBeNull();
      }
      // The stored override is the input's value; the profile value is the hint.
      expect(inputOf(view.container, 'data-ui-chat-field="main_turns"').value).toBe("300");
      expect(
        view.container.querySelector('[data-ui-chat-inherited="main_turns"]')?.textContent,
      ).toContain("200");
      // An inherited-only field is blank and shows the profile value.
      expect(inputOf(view.container, 'data-ui-chat-field="older_turns"').value).toBe("");
      expect(
        view.container.querySelector('[data-ui-chat-inherited="older_turns"]')?.textContent,
      ).toContain("100");
      expect(patches()).toEqual([]);
      expect(dirty(view.container)).toBe(false);
    } finally {
      await view.unmount();
    }
  });

  it("returns the filter to the inherited value through clear, not a blank", async () => {
    const view = await mount();
    try {
      await waitUntil(() => view.container.querySelector('[data-marker="value"]')?.textContent !== "");
      await choose(view.container, 'data-ui-chat-field="default_filter"', "user turns");
      expect(value(view.container).values).toEqual({ main_turns: 300, default_filter: "user" });
      expect(dirty(view.container)).toBe(true);

      await click(control(view.container, 'data-ui-chat-reset="default_filter"'));
      expect(value(view.container).values).toEqual({ main_turns: 300 });
      expect(value(view.container).clear).toEqual(["default_filter"]);
      expect(patches()).toEqual([]);
    } finally {
      await view.unmount();
    }
  });

  it("names every key on reset-all", async () => {
    const view = await mount();
    try {
      await waitUntil(() => view.container.querySelector('[data-marker="value"]')?.textContent !== "");
      await choose(view.container, 'data-ui-chat-field="default_filter"', "party origin");
      await click(control(view.container, 'data-ui-chat-reset-all="true"'));
      expect(value(view.container)).toEqual({ values: {}, clear: [...HISTORY_KEYS] });
      expect(patches()).toEqual([]);
    } finally {
      await view.unmount();
    }
  });
});
