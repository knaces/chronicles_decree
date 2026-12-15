// @vitest-environment happy-dom
// The General tab (ui-remaining-surfaces.md 13 P5.5 contract row 10, D-5a-5): the
// legacy contract over a real `useDraft` + `generalChannel` -- the label, the
// scenario picker, the connection picker, toggles grouped instructions then
// post-instructions with `required` rendering no control, the promptbook section
// with its profile/chat membership and mute toggles, and "Reset toggles" as three
// empty draft maps. Every interaction is a draft edit, so no request is issued.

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
import { GeneralTab } from "./general-tab";
import { generalChannel } from "./channels/general";
import type { GeneralValue } from "./channels/general";

vi.setConfig({ testTimeout: 20_000 });

const SURFACE = "chat-settings@chat:12";
const CHAT = 12;

const CARD = {
  name: "vessel",
  instructions: [
    { name: "tone", instructions: "Keep it wry.", default_toggle: true },
    { name: "strict", instructions: "Never break character.", required: true },
    { name: "offscreen", instructions: "Skip the quiet parts." },
  ],
  post_instructions: [{ name: "avoid", instructions: "No summaries.", default_toggle: false }],
  scenarios: [
    { name: "storm", note: "A tempest at sea." },
    { name: "calm", note: "A quiet harbor." },
  ],
};

const PROMPTBOOK = {
  entries: [
    { name: "style", text: "Write tersely.", note: "Terse prose.", placement: "instruction" },
    { name: "voice", text: "First person.", note: "Narrator voice.", placement: "post" },
    { name: "extra", text: "Extra flavour." },
  ],
};

const CONNECTIONS = {
  connections: [
    { id: 4, name: "Storm API", type: "chat", config: { model: "storm-1" } },
    { id: 9, name: "Pictures only", type: "image" },
  ],
};

const SESSION = {
  id: CHAT,
  universe: "vessel",
  name: "Harbor",
  scenario: "storm",
  greeting_index: 1,
  connection_id: 4,
  instructions: {},
  post_instructions: {},
  promptbook: {},
  promptbook_refs: ["style"],
  created_at: 1,
  last_activity: 2,
  turns: 3,
};

/** The real draft seam: the tab never sees a stub controller. */
function Harness({ chatId }: { chatId: number }): ReactElement {
  const channels = useMemo(() => [generalChannel(chatId)], [chatId]);
  const draft = useDraft(SURFACE, channels, { title: "Chat settings" });
  const value = draft.values.general as GeneralValue | undefined;
  return (
    <div>
      <span data-marker="value">{value === undefined ? "" : JSON.stringify(value)}</span>
      <span data-marker="dirty">{String(draft.isDirty)}</span>
      {value === undefined ? null : <GeneralTab chatId={chatId} draft={draft} />}
    </div>
  );
}

let server: FakeChatServer;
let client = getChatQueryClient();

function general(container: ParentNode): GeneralValue {
  const raw = container.querySelector('[data-marker="value"]')?.textContent ?? "";
  if (raw === "") throw new Error("the general channel has not loaded");
  return JSON.parse(raw) as GeneralValue;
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

async function type(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value",
    )?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
}

/** The control carrying one `data-*` hook, whether it is the root or the input. */
function control(container: ParentNode, scope: string): HTMLElement {
  const found = container.querySelector<HTMLElement>(`[${scope}]`);
  if (!found) throw new Error(`${scope} is missing`);
  return found;
}

/** The input inside one control (a Mantine wrapper renders one input). */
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

/** Click one control's checkbox/switch, wherever the hook landed. */
async function toggle(container: ParentNode, scope: string): Promise<void> {
  await click(inputOf(container, scope));
}

function button(container: ParentNode, label: string): HTMLElement | null {
  const matches = Array.from(container.querySelectorAll<HTMLElement>("button")).filter(
    (node) => (node.textContent ?? "").trim() === label,
  );
  return matches.length > 0 ? matches[matches.length - 1] : null;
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
  server.route("/universes/vessel", () => ({ body: CARD }));
  server.route("/user", () => ({ body: { name: "Ann", config: { promptbook: ["voice"] } } }));
  server.route("/promptbook", () => ({ body: PROMPTBOOK }));
  server.route("/connections", () => ({ body: CONNECTIONS }));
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

describe("General tab", () => {
  it("renders the chat identity, the card's toggles, and the promptbook membership", async () => {
    const view = await mount();
    try {
      await waitUntil(() => general(view.container).name === "Harbor");

      const name = inputOf(view.container, 'data-ui-general-name="true"');
      expect(name.value).toBe("Harbor");

      // Defaults come from the card: `tone` is on by default, `strict` is required
      // (a badge, no control), `offscreen` has no default (off), `avoid (post)`
      // carries the legacy suffix.
      expect(inputOf(view.container, 'data-ui-general-toggle="instructions:tone"').checked).toBe(
        true,
      );
      expect(
        inputOf(view.container, 'data-ui-general-toggle="instructions:offscreen"').checked,
      ).toBe(false);
      expect(
        inputOf(view.container, 'data-ui-general-toggle="post_instructions:avoid"').checked,
      ).toBe(false);
      expect(
        view.container.querySelector('[data-ui-general-required="strict"]')?.textContent,
      ).toContain("required");
      expect(
        view.container.querySelector('[data-ui-general-toggle="instructions:strict"]'),
      ).toBeNull();
      expect(view.container.textContent).toContain("avoid (post)");
      expect(view.container.textContent).toContain("A tempest at sea.");

      // Promptbook: the profile ref is attached without a remove action, the chat
      // ref is removable, and the unattached list holds the rest.
      expect(
        view.container.querySelector('[data-ui-general-promptbook-ref="voice"]')?.textContent,
      ).toContain("profile");
      expect(
        view.container.querySelector('[data-ui-general-promptbook-ref="style"]')?.textContent,
      ).toContain("chat");
      expect(view.container.querySelector('[data-ui-general-detach="style"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-general-detach="voice"]')).toBeNull();

      // Read-only on mount: one session read, no write.
      expect(patches()).toEqual([]);
      expect(dirty(view.container)).toBe(false);
    } finally {
      await view.unmount();
    }
  });

  it("edits the name, scenario, and connection as draft values only", async () => {
    const view = await mount();
    try {
      await waitUntil(() => general(view.container).name === "Harbor");

      await type(inputOf(view.container, 'data-ui-general-name="true"'), "Harbor II");
      expect(general(view.container).name).toBe("Harbor II");
      expect(dirty(view.container)).toBe(true);

      await choose(view.container, 'data-ui-general-scenario="true"', "calm");
      expect(general(view.container).scenario).toBe("calm");

      await choose(view.container, 'data-ui-general-connection="true"', "None");
      expect(general(view.container).connection_id).toBe(0);

      // A picker never writes: the whole save is the footer's one Save.
      expect(patches()).toEqual([]);
    } finally {
      await view.unmount();
    }
  });

  it("toggles instructions, mutes attached entries, and detaches only chat refs", async () => {
    const view = await mount();
    try {
      await waitUntil(() => general(view.container).name === "Harbor");

      await toggle(view.container, 'data-ui-general-toggle="instructions:tone"');
      expect(general(view.container).instructions).toEqual({ tone: false });

      await toggle(view.container, 'data-ui-general-mute="style"');
      expect(general(view.container).promptbook).toEqual({ style: false });

      await click(control(view.container, 'data-ui-general-detach="style"'));
      expect(general(view.container).promptbook_refs).toEqual([]);

      await choose(view.container, 'data-ui-general-attach="true"', "extra");
      expect(general(view.container).promptbook_refs).toEqual(["extra"]);
      expect(patches()).toEqual([]);
    } finally {
      await view.unmount();
    }
  });

  it("resets every toggle to three empty maps", async () => {
    const view = await mount();
    try {
      await waitUntil(() => general(view.container).name === "Harbor");
      await toggle(view.container, 'data-ui-general-toggle="instructions:tone"');
      expect(general(view.container).instructions).toEqual({ tone: false });

      await click(button(view.container, "Reset toggles"));

      const value = general(view.container);
      expect(value.instructions).toEqual({});
      expect(value.post_instructions).toEqual({});
      expect(value.promptbook).toEqual({});
      // The reset keeps the identity fields untouched and writes nothing itself.
      expect(value.name).toBe("Harbor");
      expect(patches()).toEqual([]);
    } finally {
      await view.unmount();
    }
  });
});
