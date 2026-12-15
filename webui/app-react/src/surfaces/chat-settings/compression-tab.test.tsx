// @vitest-environment happy-dom
// The Compression tab (ui-remaining-surfaces.md 13 P5.5 contract row 15, D-5a-9):
// the real `useDraft` + `compressionChannel` seam, ten fields in two blocks, the
// Advanced disclosure collapsed by default, inherited hints from the profile
// compressor, per-field and reset-all clears for both blocks, one
// `{context, compressor}` PATCH, and no profile write.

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
import { CompressionTab } from "./compression-tab";
import {
  COMPRESSION_FIELDS,
  COMPRESSOR_KEYS,
  CONTEXT_KEYS,
  compressionChannel,
} from "./channels/compression";
import type { CompressionValue } from "./channels/compression";

vi.setConfig({ testTimeout: 20_000 });

const SURFACE = "chat-settings@chat:12";
const CHAT = 12;

const SESSION = {
  id: CHAT,
  universe: "vessel",
  created_at: 1,
  last_activity: 2,
  turns: 3,
  context: {},
  compressor: {},
};

const USER = {
  config: {
    compressor: {
      enabled: true,
      rate: 0.65,
      keepTurns: 4,
      minChars: 80,
      chunkSize: 256,
      chunkOverlap: 10,
      model: "Xenova/distilroberta-base",
      quantize: "q8",
    },
  },
};

function Harness({ chatId }: { chatId: number }): ReactElement {
  const channels = useMemo(() => [compressionChannel(chatId)], [chatId]);
  const draft = useDraft(SURFACE, channels, { title: "Chat settings" });
  const value = draft.values.compression as CompressionValue | undefined;
  return (
    <div>
      <span data-marker="value">{value === undefined ? "" : JSON.stringify(value)}</span>
      <span data-marker="dirty">{String(draft.isDirty)}</span>
      <button data-marker="save" onClick={() => void draft.save()}>
        save
      </button>
      {value === undefined ? null : <CompressionTab chatId={chatId} draft={draft} />}
    </div>
  );
}

let server: FakeChatServer;
let client = getChatQueryClient();

function value(container: ParentNode): CompressionValue {
  const raw = container.querySelector('[data-marker="value"]')?.textContent ?? "";
  if (raw === "") throw new Error("the compression channel has not loaded");
  return JSON.parse(raw) as CompressionValue;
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

async function typeInto(element: HTMLInputElement, next: string): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value",
    )?.set;
    setter?.call(element, next);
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

/** Opens one Mantine Select inside `scope` and picks the option with this label. */
async function choose(container: ParentNode, scope: string, label: string): Promise<void> {
  const input = inputOf(container, scope);
  await click(input);
  const controls = input.getAttribute("aria-controls");
  const dropdown = controls === null ? null : document.getElementById(controls);
  const option = Array.from(dropdown?.querySelectorAll('[role="option"]') ?? []).find(
    (candidate) => (candidate.textContent ?? "").trim() === label,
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
  server.route(`/chats/${CHAT}`, (request) => {
    if (request.method === "PATCH") {
      return { body: { ...SESSION, ...(request.body as Record<string, unknown>) } };
    }
    return { body: SESSION };
  });
  server.route(`/chats/${CHAT}/party`, () => ({ body: { party: [] } }));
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

describe("Compression tab", () => {
  it("renders the five visible fields and keeps Advanced collapsed by default", async () => {
    const view = await mount();
    try {
      await waitUntil(
        () => view.container.querySelector('[data-ui-chat-tab="compression"]') !== null,
      );
      expect(view.container.querySelector('[data-ui-compression-group="window"]')).not.toBeNull();
      expect(
        view.container.querySelector('[data-ui-compression-group="compressor"]'),
      ).not.toBeNull();
      expect(view.container.querySelector('[data-ui-chat-advanced]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-compression-advanced]')).toBeNull();
      for (const key of ["max_tokens", "rebuild_turns", "enabled", "rate", "keep_turns"]) {
        expect(view.container.querySelector(`[data-ui-chat-field="${key}"]`), key).not.toBeNull();
      }
      for (const key of ["min_chars", "chunk_size", "chunk_overlap", "model", "quantize"]) {
        expect(view.container.querySelector(`[data-ui-chat-field="${key}"]`), key).toBeNull();
      }
      expect(patches()).toEqual([]);
      expect(dirty(view.container)).toBe(false);
    } finally {
      await view.unmount();
    }
  });

  it("renders all ten fields once Advanced opens", async () => {
    const view = await mount();
    try {
      await waitUntil(
        () => view.container.querySelector('[data-ui-chat-tab="compression"]') !== null,
      );
      await click(view.container.querySelector("[data-ui-chat-advanced]"));
      expect(view.container.querySelector('[data-ui-compression-advanced]')).not.toBeNull();
      for (const field of COMPRESSION_FIELDS) {
        expect(
          view.container.querySelector(`[data-ui-chat-field="${field.key}"]`),
          field.key,
        ).not.toBeNull();
      }
      expect(view.container.querySelectorAll("[data-ui-chat-field]")).toHaveLength(10);
      expect(patches()).toEqual([]);
    } finally {
      await view.unmount();
    }
  });

  it("names the inherited value each field falls back to", async () => {
    const view = await mount();
    try {
      await waitUntil(
        () =>
          (view.container.querySelector('[data-ui-chat-inherited="rate"]')?.textContent ?? "")
            .length > 0,
      );
      const hint = (key: string): string =>
        view.container.querySelector(`[data-ui-chat-inherited="${key}"]`)?.textContent ?? "";
      // The two budget fields have no inherited layer on the wire.
      expect(hint("max_tokens")).toBe("Default: inherit");
      expect(hint("rebuild_turns")).toBe("Default: inherit");
      expect(hint("enabled")).toContain("on");
      expect(hint("rate")).toContain("0.65");
      expect(hint("keep_turns")).toContain("4");
      await click(view.container.querySelector("[data-ui-chat-advanced]"));
      expect(hint("min_chars")).toContain("80");
      expect(hint("chunk_size")).toContain("256");
      expect(hint("chunk_overlap")).toContain("10");
      expect(hint("model")).toContain("Xenova/distilroberta-base");
      expect(hint("quantize")).toContain("q8");
    } finally {
      await view.unmount();
    }
  });

  it("resets one field and then both blocks, all as draft edits", async () => {
    const view = await mount();
    try {
      await waitUntil(
        () => view.container.querySelector('[data-ui-chat-tab="compression"]') !== null,
      );
      await typeInto(inputOf(view.container, 'data-ui-chat-field="max_tokens"'), "9000");
      await typeInto(inputOf(view.container, 'data-ui-chat-field="rate"'), "0.5");
      expect(value(view.container).context.values).toEqual({ max_tokens: 9000 });
      expect(value(view.container).compressor.values).toEqual({ rate: 0.5 });
      expect(dirty(view.container)).toBe(true);

      await click(control(view.container, 'data-ui-chat-reset="max_tokens"'));
      expect(value(view.container).context).toEqual({ values: {}, clear: ["max_tokens"] });
      expect(value(view.container).compressor.values).toEqual({ rate: 0.5 });

      await click(control(view.container, 'data-ui-chat-reset-all="true"'));
      expect(value(view.container)).toEqual({
        context: { values: {}, clear: [...CONTEXT_KEYS] },
        compressor: { values: {}, clear: [...COMPRESSOR_KEYS] },
      });
      // Still nothing sent: the shell's one Save owns the write.
      expect(patches()).toEqual([]);
    } finally {
      await view.unmount();
    }
  });

  it("saves both blocks in one PATCH and never writes the profile", async () => {
    const view = await mount();
    try {
      await waitUntil(
        () => view.container.querySelector('[data-ui-chat-tab="compression"]') !== null,
      );
      await typeInto(inputOf(view.container, 'data-ui-chat-field="max_tokens"'), "9000");
      await choose(view.container, 'data-ui-chat-field="enabled"', "off");
      await typeInto(inputOf(view.container, 'data-ui-chat-field="keep_turns"'), "2");
      expect(value(view.container).context.values).toEqual({ max_tokens: 9000 });
      expect(value(view.container).compressor.values).toEqual({ enabled: false, keep_turns: 2 });

      const invalidate = vi.spyOn(client, "invalidateQueries");
      await click(view.container.querySelector("[data-marker='save']"));
      await flush();

      expect(patches()).toEqual([
        { context: { max_tokens: 9000 }, compressor: { enabled: false, keep_turns: 2 } },
      ]);
      const keys = invalidate.mock.calls.map(([arg]) => arg?.queryKey);
      expect(keys).toContainEqual(["chat", CHAT, "session"]);
      // Only the chat route was written; the profile row is read-only here.
      for (const request of server.requests) {
        if (request.method === "GET") continue;
        expect(request.path).toBe(`/chats/${CHAT}`);
      }
      invalidate.mockRestore();
    } finally {
      await view.unmount();
    }
  });
});
