// @vitest-environment happy-dom
// The Images tab (ui-remaining-surfaces.md 13 P5.5 contract row 12, D-5a-6): the
// real `useDraft` + `imagesChannel` seam, all sixteen fields with their inherited
// hints, per-field and reset-all clears, blank never becoming an override, the
// target-filtered connection pickers, and no request before the shell's Save.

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
import { ImagesTab } from "./images-tab";
import { IMAGE_KEYS, imagesChannel } from "./channels/images";
import type { SparseValue } from "./channels/sparse";

vi.setConfig({ testTimeout: 20_000 });

const SURFACE = "chat-settings@chat:12";
const CHAT = 12;

const INHERITED = {
  image_connection: 3,
  image_text_connection: 4,
  image_style: "ink wash",
  focus: "env",
  focus_text: "",
  max_tokens: 4000,
  max_turns: 8,
  image_textgen_pre: "write the scene",
  image_textgen_post: "then crop",
  image_width: 1024,
  image_height: 768,
  image_steps: 28,
  image_cfg: 6.5,
  image_prompt: "{{prompt}}",
  image_negativeprompt: "blurry",
  trust_proxy: false,
};

const SESSION = {
  id: CHAT,
  universe: "vessel",
  name: "Harbor",
  created_at: 1,
  last_activity: 2,
  turns: 3,
  image: INHERITED,
  image_inherited: INHERITED,
  image_overrides: { image_style: "chat style" },
};

const CONNECTIONS = {
  connections: [
    { id: 3, name: "Pictures", type: "image" },
    { id: 4, name: "Textgen", type: "image_textgen" },
    { id: 5, name: "Chat", type: "chat" },
  ],
};

function Harness({ chatId }: { chatId: number }): ReactElement {
  const channels = useMemo(() => [imagesChannel(chatId)], [chatId]);
  const draft = useDraft(SURFACE, channels, { title: "Chat settings" });
  const value = draft.values.images as SparseValue | undefined;
  return (
    <div>
      <span data-marker="value">{value === undefined ? "" : JSON.stringify(value)}</span>
      <span data-marker="dirty">{String(draft.isDirty)}</span>
      {value === undefined ? null : <ImagesTab chatId={chatId} draft={draft} />}
    </div>
  );
}

let server: FakeChatServer;
let client = getChatQueryClient();

function value(container: ParentNode): SparseValue {
  const raw = container.querySelector('[data-marker="value"]')?.textContent ?? "";
  if (raw === "") throw new Error("the images channel has not loaded");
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

async function typeInto(
  element: HTMLInputElement | HTMLTextAreaElement,
  next: string,
): Promise<void> {
  await act(async () => {
    const proto =
      element instanceof HTMLTextAreaElement
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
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

function textareaOf(container: ParentNode, key: string): HTMLTextAreaElement {
  const textarea = container.querySelector<HTMLTextAreaElement>(
    `[data-ui-chat-field="${key}"] textarea`,
  );
  if (!textarea) throw new Error(`the ${key} textarea is missing`);
  return textarea;
}

function optionLabels(container: Element, scope: string): string[] {
  const input = inputOf(container, scope);
  const controls = input.getAttribute("aria-controls");
  const dropdown = controls === null ? null : document.getElementById(controls);
  return Array.from(dropdown?.querySelectorAll('[role="option"]') ?? []).map((option) =>
    (option.textContent ?? "").trim(),
  );
}

/** Picks one option out of the dropdown the caller already opened. */
async function pickOpen(container: Element, scope: string, label: string): Promise<void> {
  const input = inputOf(container, scope);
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

describe("Images tab", () => {
  it("renders every field with the inherited value it falls back to", async () => {
    const view = await mount();
    try {
      await waitUntil(() => view.container.querySelector('[data-marker="value"]')?.textContent !== "");
      expect(view.container.querySelector('[data-ui-chat-tab="images"]')).not.toBeNull();
      for (const key of IMAGE_KEYS) {
        const hint = view.container.querySelector(`[data-ui-chat-inherited="${key}"]`);
        expect(hint, key).not.toBeNull();
        expect(view.container.querySelector(`[data-ui-chat-field="${key}"]`), key).not.toBeNull();
      }
      expect(
        view.container.querySelector('[data-ui-chat-inherited="image_style"]')?.textContent,
      ).toContain("ink wash");
      expect(
        view.container.querySelector('[data-ui-chat-inherited="max_tokens"]')?.textContent,
      ).toContain("4000");
      expect(
        view.container.querySelector('[data-ui-chat-inherited="trust_proxy"]')?.textContent,
      ).toContain("off");
      // Connection hints resolve the inherited id through the list.
      expect(
        view.container.querySelector('[data-ui-chat-inherited="image_connection"]')?.textContent,
      ).toContain("Pictures");
      expect(
        view.container.querySelector('[data-ui-chat-inherited="image_text_connection"]')
          ?.textContent,
      ).toContain("Textgen");

      // The seeded override is a real value, the rest are blank inputs.
      expect(textareaOf(view.container, "image_style").value).toBe("chat style");
      expect(inputOf(view.container, 'data-ui-chat-field="focus_text"').value).toBe("");
      expect(patches()).toEqual([]);
      expect(dirty(view.container)).toBe(false);
    } finally {
      await view.unmount();
    }
  });

  it("writes one touched key into the draft and resets exactly that key", async () => {
    const view = await mount();
    try {
      await waitUntil(() => view.container.querySelector('[data-marker="value"]')?.textContent !== "");
      await typeInto(textareaOf(view.container, "image_style"), "oil paint");
      expect(value(view.container).values).toEqual({ image_style: "oil paint" });
      expect(dirty(view.container)).toBe(true);

      await click(control(view.container, 'data-ui-chat-reset="image_style"'));
      expect(value(view.container).values).toEqual({});
      expect(value(view.container).clear).toEqual(["image_style"]);

      // Still nothing sent: the footer's one Save owns the write.
      expect(patches()).toEqual([]);
    } finally {
      await view.unmount();
    }
  });

  it("never records a blank value as an override", async () => {
    const view = await mount();
    try {
      await waitUntil(() => view.container.querySelector('[data-marker="value"]')?.textContent !== "");
      await typeInto(inputOf(view.container, 'data-ui-chat-field="focus_text"'), "faces only");
      expect(value(view.container).values.focus_text).toBe("faces only");
      await typeInto(inputOf(view.container, 'data-ui-chat-field="focus_text"'), "");
      // The seeded override stays; the blanked field is a clear, not a "" value.
      expect(value(view.container).values).toEqual({ image_style: "chat style" });
      expect(value(view.container).clear).toEqual(["focus_text"]);
      expect(patches()).toEqual([]);
    } finally {
      await view.unmount();
    }
  });

  it("names every key when the whole override layer is reset", async () => {
    const view = await mount();
    try {
      await waitUntil(() => view.container.querySelector('[data-marker="value"]')?.textContent !== "");
      await typeInto(inputOf(view.container, 'data-ui-chat-field="focus_text"'), "faces only");
      await click(control(view.container, 'data-ui-chat-reset-all="true"'));
      expect(value(view.container)).toEqual({ values: {}, clear: [...IMAGE_KEYS] });
      expect(patches()).toEqual([]);
    } finally {
      await view.unmount();
    }
  });

  it("filters each connection picker by its target", async () => {
    const view = await mount();
    try {
      await waitUntil(() => view.container.querySelector('[data-marker="value"]')?.textContent !== "");
      await click(inputOf(view.container, 'data-ui-chat-field="image_connection"'));
      expect(optionLabels(view.container, 'data-ui-chat-field="image_connection"')).toEqual([
        "inherit - Pictures",
        "none (disabled)",
        "Pictures",
      ]);
      // The image-only list is what a pick writes.
      await pickOpen(view.container, 'data-ui-chat-field="image_connection"', "Pictures");
      expect(value(view.container).values.image_connection).toBe(3);

      await click(inputOf(view.container, 'data-ui-chat-field="image_text_connection"'));
      expect(
        optionLabels(view.container, 'data-ui-chat-field="image_text_connection"'),
      ).toEqual(["inherit - Textgen", "chat/universe connection", "Textgen", "Chat"]);
      expect(patches()).toEqual([]);
    } finally {
      await view.unmount();
    }
  });
});
