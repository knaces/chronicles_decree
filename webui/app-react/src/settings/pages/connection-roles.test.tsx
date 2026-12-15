// @vitest-environment happy-dom
// Connection roles page (ui-editor-shell.md 9.2.5, A-18). One surface, one
// action region, one leaf-scoped `PATCH /user`; the party picker owns two
// leaves, and "no default" clears a role instead of storing a zero.

import { act, useEffect, useMemo } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ActionRegion } from "../../editor/action-region";
import { clearDraftRuntime, useDraft } from "../../editor/draft-controller";
import type { DraftController } from "../../editor/draft-controller";
import { clearDraft } from "../../editor/draft-store";
import { surfaceIdFor } from "../../editor/editor-surface";
import { clearTabGuards } from "../../shell/tabs/dirty-guard";
import { actionRegionProps } from "../page-kit";
import type { SettingsPageContext } from "../page-kit";
import { settingsTabEntry } from "../tab-map";
import { flush, waitUntil } from "../../test/wait-for";
import { ROLE_PATHS, page } from "./connection-roles";

// A full-suite run shares the CPU, and the shared `waitUntil` budget is 10 s;
// the per-file budget keeps a genuine hang reportable at 20 s, not 5 s.
vi.setConfig({ testTimeout: 20_000 });

const SURFACE = surfaceIdFor("settings", "connection-roles");

interface Call {
  url: string;
  method: string;
  body: unknown;
}

interface Server {
  calls: Call[];
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function merge(target: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...target };
  for (const [key, value] of Object.entries(patch)) {
    out[key] = isRecord(value) && isRecord(target[key]) ? merge(target[key], value) : value;
  }
  return out;
}

const FIXTURE_CONFIG: Record<string, unknown> = {
  connections: {
    chat_connection: 1,
    party_response_connection: 1,
    party_generation_connection: 1,
  },
  universe_generation: { party: { connection_id: 2 } },
  image: { image_connection: 2, image_text_connection: 3 },
  // Sibling domain: must never appear in this page's PATCH.
  compressor: { profile: "balanced" },
};

const CONNECTIONS = {
  connections: [
    { id: 1, name: "Chat One", type: "chat" },
    { id: 2, name: "Image One", type: "image" },
    { id: 3, name: "Text One", type: "image_textgen" },
    { id: 4, name: "Multi", type: "multimodal", config: { multimodal: { image: true } } },
  ],
};

function makeServer(): Server {
  let config = clone(FIXTURE_CONFIG);
  let token = 0;
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    const body = init?.body === undefined ? undefined : JSON.parse(init.body);
    calls.push({ url, method, body });
    const respond = (payload: unknown): unknown => ({
      ok: true,
      status: 200,
      json: async () => payload,
      text: async () => JSON.stringify(payload),
    });
    if (url === "/user" && method === "GET") {
      return respond({ name: "Ann", config, updated_at: `tok-${token}` });
    }
    if (url === "/user" && method === "PATCH") {
      if (isRecord(body) && isRecord(body.config)) config = merge(config, body.config);
      const clear = isRecord(body) && Array.isArray(body.clear) ? body.clear : [];
      for (const path of clear) {
        if (typeof path !== "string") continue;
        const segments = path.split(".");
        let cursor: Record<string, unknown> = config;
        for (const segment of segments.slice(0, -1)) {
          const next = cursor[segment];
          if (!isRecord(next)) {
            cursor = {};
            break;
          }
          cursor = next;
        }
        delete cursor[segments[segments.length - 1]];
      }
      token += 1;
      return respond({ name: "Ann", config, updated_at: `tok-${token}` });
    }
    if (url === "/connections") return respond(CONNECTIONS);
    return respond({ error: `unexpected ${method} ${url}` });
  });
  return { calls };
}

let latestDraft: DraftController | null = null;

function context(): SettingsPageContext {
  const entry = settingsTabEntry("connection-roles");
  if (!entry) throw new Error("the connection-roles tab row is missing");
  return {
    uiId: "ui-test",
    isAdmin: false,
    entry,
    surfaceId: SURFACE,
    defaults: {},
    host: {} as unknown as SettingsPageContext["host"],
  };
}

function Harness(): ReturnType<typeof page.render> {
  const ctx = useMemo(context, []);
  const channels = useMemo(() => page.channels?.(ctx) ?? [], [ctx]);
  const draft = useDraft(ctx.surfaceId, channels, { title: page.title });
  useEffect(() => {
    latestDraft = draft;
  }, [draft]);
  return (
    <>
      <ActionRegion
        {...actionRegionProps(ctx.surfaceId, draft, { saveModel: "draft", title: page.title })}
      />
      {page.render(ctx, draft)}
    </>
  );
}

interface Mounted {
  container: HTMLDivElement;
  draft(): DraftController;
  unmount(): Promise<void>;
}

async function mountPage(): Promise<Mounted> {
  latestDraft = null;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <MantineProvider>
        <QueryClientProvider client={client}>
          <Harness />
        </QueryClientProvider>
      </MantineProvider>,
    );
  });
  await waitUntil(
    () =>
      latestDraft !== null &&
      document.querySelector('[data-ui-role-picker="image"] input') !== null &&
      document.querySelector('[data-ui-page="connection-roles"]') !== null,
  );
  return {
    container,
    draft() {
      if (!latestDraft) throw new Error("the draft is not mounted");
      return latestDraft;
    },
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
      client.clear();
    },
  };
}

async function click(element: Element | null): Promise<void> {
  if (!element) throw new Error("click target is missing");
  await act(async () => {
    (element as HTMLElement).click();
  });
  await flush();
}

function pickerInput(container: Element, role: string): HTMLInputElement {
  const wrapper = container.querySelector(`[data-ui-role-picker="${role}"]`);
  const input = wrapper?.querySelector<HTMLInputElement>("input");
  if (!input) throw new Error(`picker ${role} has no input`);
  return input;
}

/** The labels currently offered by one picker (scoped to its own dropdown). */
async function optionsFor(container: Element, role: string): Promise<string[]> {
  const input = pickerInput(container, role);
  await click(input);
  const controls = input.getAttribute("aria-controls");
  const dropdown = controls === null ? null : document.getElementById(controls);
  return Array.from(dropdown?.querySelectorAll('[role="option"]') ?? []).map(
    (option) => option.textContent?.trim() ?? "",
  );
}

async function choose(container: Element, role: string, label: string): Promise<void> {
  const input = pickerInput(container, role);
  await click(input);
  const controls = input.getAttribute("aria-controls");
  const dropdown = controls === null ? null : document.getElementById(controls);
  const option = Array.from(dropdown?.querySelectorAll('[role="option"]') ?? []).find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (!option) throw new Error(`option "${label}" is missing for ${role}`);
  await click(option);
}

let server: Server;

beforeEach(() => {
  server = makeServer();
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
  clearDraft(SURFACE);
  clearDraftRuntime(SURFACE);
  clearTabGuards(SURFACE);
});

describe("connection-roles page", () => {
  it("renders one action region and five capability-filtered pickers", async () => {
    const view = await mountPage();
    try {
      expect(view.container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
      for (const role of ["chat", "party", "universe", "image", "image_text"]) {
        expect(view.container.querySelector(`[data-ui-role-picker="${role}"]`)).not.toBeNull();
      }

      const image = await optionsFor(view.container, "image");
      expect(image).toContain("Image One");
      expect(image).toContain("Multi");
      expect(image).not.toContain("Chat One");
      expect(image).toContain("none (disabled)");

      const chat = await optionsFor(view.container, "chat");
      expect(chat).toContain("Chat One");
      expect(chat).toContain("no default (choose per chat)");
      expect(chat).not.toContain("Image One");

      const imageText = await optionsFor(view.container, "image_text");
      expect(imageText).toContain("Text One");
      expect(imageText).toContain("chat/universe connection");
    } finally {
      await view.unmount();
    }
  });

  it("writes both party leaves from the one picker", async () => {
    const view = await mountPage();
    try {
      await choose(view.container, "party", "Multi");
      const draft = view.draft();
      expect(draft.form.isDirty("roles.party_response_connection")).toBe(true);
      expect(draft.form.isDirty("roles.party_generation_connection")).toBe(true);
      expect(view.draft().values.roles).toMatchObject({
        party_response_connection: 4,
        party_generation_connection: 4,
      });

      let outcome = "";
      await act(async () => {
        outcome = await draft.save();
      });
      expect(outcome).toBe("saved");

      const patches = server.calls.filter((call) => call.method === "PATCH" && call.url === "/user");
      expect(patches).toHaveLength(1);
      const config = (patches[0].body as { config: Record<string, unknown> }).config;
      // The page owns three roots: the two connection blocks plus the image pair.
      expect(Object.keys(config).sort()).toEqual([
        "connections",
        "image",
        "universe_generation",
      ]);
      expect(config.connections).toEqual({
        chat_connection: 1,
        party_response_connection: 4,
        party_generation_connection: 4,
      });
      expect(config.universe_generation).toEqual({ party: { connection_id: 2 } });
      expect(config.image).toEqual({ image_connection: 2, image_text_connection: 3 });
      expect(config).not.toHaveProperty("compressor");
      expect((patches[0].body as { clear?: unknown }).clear).toBeUndefined();
      expect(ROLE_PATHS).toHaveLength(6);
      expect(view.draft().isDirty).toBe(false);
    } finally {
      await view.unmount();
    }
  });

  it("clears both party leaves instead of storing a zero", async () => {
    const view = await mountPage();
    try {
      await choose(view.container, "party", "chat connection");

      let outcome = "";
      await act(async () => {
        outcome = await view.draft().save();
      });
      expect(outcome).toBe("saved");

      const patches = server.calls.filter((call) => call.method === "PATCH" && call.url === "/user");
      const body = patches[0].body as { config?: Record<string, unknown>; clear?: string[] };
      expect(body.clear).toEqual([
        "connections.party_response_connection",
        "connections.party_generation_connection",
      ]);
      // The untouched chat role is still written; the cleared pair is not.
      expect(body.config?.connections).toEqual({ chat_connection: 1 });
    } finally {
      await view.unmount();
    }
  });

  it("clears the universe override on its own leaf path", async () => {
    const view = await mountPage();
    try {
      await choose(view.container, "universe", "inherit chat connection");

      await act(async () => {
        await view.draft().save();
      });
      const patches = server.calls.filter((call) => call.method === "PATCH" && call.url === "/user");
      const body = patches[0].body as { config?: Record<string, unknown>; clear?: string[] };
      expect(body.clear).toEqual(["universe_generation.party.connection_id"]);
      expect(body.config?.image).toEqual({ image_connection: 2, image_text_connection: 3 });
    } finally {
      await view.unmount();
    }
  });
});
