// @vitest-environment happy-dom
// The connections collection surface (ui-collections-guided.md 6.1/6.2/11.2):
// one workspace, one detail editor, one footer; the secret write-only rule; the
// Test command gate; the profile-default toggle's sparse write and rollback; a
// delete 409 surfacing as copy; create selecting the server result; and the
// create-cancel guard.

import { useEffect, useMemo, useState } from "react";
import type { ReactElement } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { ModalsProvider } from "@mantine/modals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { API, Connection, SecretInfo } from "../../../api/entities";
import { clearDraftRuntime, useDraft } from "../../../editor/draft-controller";
import type { DraftController } from "../../../editor/draft-controller";
import { clearDraft } from "../../../editor/draft-store";
import { setLeaveGuard } from "../../../shell/tabs/dirty-guard";
import type { HostContext } from "../../../host/host-boot";
import { actionRegionProps } from "../../page-kit";
import { flush, waitUntil } from "../../../test/wait-for";
import { surface } from "./surface";

const SURFACE = "settings:connections";

// A full-suite run shares the CPU, and the shared `waitUntil` budget is 10 s;
// the per-file budget keeps a genuine hang reportable at 20 s, not 5 s.
vi.setConfig({ testTimeout: 20_000 });

interface Call {
  url: string;
  method: string;
  body: unknown;
}

interface Server {
  calls: Call[];
  failPatch: boolean;
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status < 400,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function stubServer(): Server {
  let secrets: SecretInfo[] = [{ name: "openai", account: "work" }];
  let apis: API[] = [
    { id: 3, name: "OpenRouter", connection: "https://openrouter.ai/api/v1", protocol: "openrouter" },
  ];
  const connections: Connection[] = [
    { id: 1, type: "chat", name: "Claude", api_id: 3, config: { model: "anthropic/claude" } },
  ];
  let config: Record<string, unknown> = {
    connections: { chat_connection: 1 },
    image: { image_connection: 0 },
  };
  let nextApiId = 9;
  const server: Server = { calls: [], failPatch: false };

  vi.stubGlobal("fetch", async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    const body: unknown = init?.body === undefined ? undefined : JSON.parse(init.body);
    server.calls.push({ url, method, body });
    if (url === "/secrets" && method === "GET") return jsonResponse({ secrets });
    if (url.startsWith("/secrets/") && method === "PUT") {
      const name = decodeURIComponent(url.slice("/secrets/".length));
      const input = body as { account?: string };
      secrets = [
        ...secrets.filter((secret) => secret.name !== name),
        { name, account: input.account ?? "" },
      ];
      return jsonResponse({}, 204);
    }
    if (url.startsWith("/secrets/") && method === "DELETE") {
      return jsonResponse({ error: "secret is in use by an API", code: "conflict" }, 409);
    }
    if (url === "/apis" && method === "GET") return jsonResponse({ apis });
    if (url === "/apis" && method === "POST") {
      const input = body as Omit<API, "id">;
      const created: API = { ...input, id: nextApiId };
      nextApiId += 1;
      apis = [...apis, created];
      return jsonResponse(created);
    }
    if (url.match(/^\/apis\/\d+$/) && method === "PATCH") {
      const id = Number(url.split("/")[2]);
      const input = body as Omit<API, "id">;
      apis = apis.map((api) => (api.id === id ? { ...input, id } : api));
      return jsonResponse({ ...input, id });
    }
    if (url === "/connections" && method === "GET") return jsonResponse({ connections });
    if (url === "/connections/cache-groups") return jsonResponse({ groups: [] });
    if (url === "/connections/scroll-shares") {
      return jsonResponse({ reserved: 0.1, verbatim: 0.5, compression: 0.2 });
    }
    if (url.startsWith("/connections/") && url.endsWith("/test")) {
      return jsonResponse({ ok: true, latency_ms: 12, model: "claude" });
    }
    if (url === "/user" && method === "GET") {
      return jsonResponse({ name: "Ann", config, updated_at: "tok" });
    }
    if (url === "/user" && method === "PATCH") {
      if (server.failPatch) return jsonResponse({ error: "profile write failed" }, 500);
      const patch = body as { config?: Record<string, unknown>; clear?: string[] };
      config = clone(config);
      for (const path of patch.clear ?? []) {
        const segments = path.split(".");
        let cursor: Record<string, unknown> = config;
        for (const segment of segments.slice(0, -1)) {
          const next = cursor[segment];
          if (typeof next !== "object" || next === null || Array.isArray(next)) {
            cursor = {};
            break;
          }
          cursor = next as Record<string, unknown>;
        }
        delete cursor[segments[segments.length - 1]];
      }
      for (const [key, value] of Object.entries(patch.config ?? {})) {
        const current = config[key];
        config[key] =
          typeof value === "object" && value !== null && !Array.isArray(value) &&
          typeof current === "object" && current !== null && !Array.isArray(current)
            ? { ...(current as Record<string, unknown>), ...(value as Record<string, unknown>) }
            : value;
      }
      return jsonResponse({ name: "Ann", config, updated_at: "tok-2" });
    }
    if (url === "/profile/effective") {
      return jsonResponse({
        connection_scroll: { budget: { mode: "simple" }, cache: {} },
        defaults: { image: {} },
      });
    }
    if (url === "/providers") {
      return jsonResponse({
        providers: [
          {
            key: "openai",
            label: "OpenAI",
            connection_types: ["chat", "image", "multimodal", "image_textgen"],
            endpoint_modes: ["api"],
            supports_stream: true,
            supports_models: true,
          },
        ],
      });
    }
    return jsonResponse({ error: `unexpected ${method} ${url}` }, 500);
  });
  return server;
}

function fakeHost(): HostContext {
  return {
    uiId: "react",
    client: {} as HostContext["client"],
    rows: new Map(),
    sync: { subscribe: () => () => {}, close: () => {} } as unknown as HostContext["sync"],
    profileName: "Ann",
    chatId: null,
    read: async () => {},
  };
}

function context() {
  return {
    uiId: "react",
    isAdmin: false,
    entry: {
      id: "connections" as const,
      label: "Connections",
      group: "Generation" as const,
      scope: "profile" as const,
      saveModel: "draft" as const,
      bounds: "fill" as const,
      owner: "P4B" as const,
    },
    surfaceId: SURFACE as `settings:${string}`,
    host: fakeHost(),
  };
}

let latest: DraftController | null = null;

function Harness(): ReactElement {
  const [selection, setSelection] = useState<string | null>(null);
  const ctx = useMemo(context, []);
  const channels = useMemo(
    () => surface.channels?.(ctx, selection) ?? [],
    [ctx, selection],
  );
  const draft = useDraft(ctx.surfaceId, channels, { title: surface.title });
  useEffect(() => {
    latest = draft;
  }, [draft]);
  const actions = actionRegionProps(ctx.surfaceId, draft, {
    saveModel: "draft",
    title: surface.title,
  });
  return (
    <>
      {surface.render({ ctx, draft, actions, selection, onSelect: setSelection })}
      <span data-ui-selection>{selection ?? "none"}</span>
    </>
  );
}

interface Mounted {
  container: HTMLDivElement;
  draft(): DraftController;
  unmount(): Promise<void>;
}

async function mountPage(): Promise<Mounted> {
  latest = null;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <MantineProvider>
        <ModalsProvider>
          <QueryClientProvider client={client}>
            <Harness />
          </QueryClientProvider>
        </ModalsProvider>
      </MantineProvider>,
    );
  });
  await flush();
  return {
    container,
    draft() {
      if (!latest) throw new Error("the draft is not mounted");
      return latest;
    },
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      client.clear();
      container.remove();
    },
  };
}

async function click(node: Element | null | undefined): Promise<void> {
  if (!node) throw new Error("click target is missing");
  await act(async () => {
    (node as HTMLElement).click();
  });
  await flush();
}

function setValue(
  element: HTMLInputElement | HTMLTextAreaElement,
  value: string,
): void {
  const prototype =
    element instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

async function type(
  element: HTMLInputElement | HTMLTextAreaElement,
  value: string,
): Promise<void> {
  await act(async () => {
    setValue(element, value);
  });
  await flush();
}

function input(container: Element, field: string): HTMLInputElement {
  const node = container.querySelector<HTMLInputElement>(
    `[data-ui-field="${field}"] input, input[data-ui-field="${field}"]`,
  );
  if (!node) throw new Error(`field ${field} is missing`);
  return node;
}

let view: Mounted | null = null;
let server: Server;

afterEach(async () => {
  if (view) {
    await view.unmount();
    view = null;
  }
  clearDraft(SURFACE);
  clearDraftRuntime(SURFACE);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

async function show(): Promise<Mounted> {
  server = stubServer();
  view = await mountPage();
  return view;
}

describe("connections surface", () => {
  it("shows the Add primary instead of a footer action region with no selection", async () => {
    const shown = await show();
    await waitUntil(
      () => shown.container.querySelector('[data-ui-panel="connections"]') !== null,
    );

    expect(shown.container.querySelector("[data-ui-add-primary]")).not.toBeNull();
    expect(shown.container.querySelector("[data-ui-save]")).toBeNull();
    expect(shown.container.querySelector("[data-ui-action-region]")).toBeNull();
    expect(shown.container.querySelectorAll("[data-ui-panel]")).toHaveLength(3);
    expect(shown.container.textContent).toContain("Select an item on the left");
  });

  it("opens exactly one action region for the selected entity", async () => {
    const shown = await show();
    await waitUntil(() => shown.container.querySelectorAll("[data-ui-connection-row]").length === 1);
    await click(shown.container.querySelector('[data-ui-row-key="1"]'));
    await waitUntil(() => shown.container.querySelector("[data-ui-action-region]") !== null);

    expect(shown.container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
    expect(shown.container.querySelector("[data-ui-save]")).not.toBeNull();
    expect(shown.container.querySelector('[data-ui-secondary-command="copy"]')).not.toBeNull();
    expect(shown.container.querySelector("[data-ui-action-destructive]")).not.toBeNull();
    expect(shown.container.querySelector("[data-collection-detail-actions]")).toBeNull();
    expect(shown.container.querySelector("[data-ui-add-primary]")).toBeNull();
    expect(shown.container.textContent).toContain("Connection: Claude #1");
  });

  it("requires a new value before a secret can be saved", async () => {
    const shown = await show();
    await waitUntil(() => shown.container.querySelector('[data-ui-row-key="openai"]') !== null);
    await click(shown.container.querySelector('[data-ui-row-key="openai"]'));
    await waitUntil(
      () =>
        shown.container.querySelector('[data-ui-field="value"], input[data-ui-field="value"]') !==
        null,
    );

    const save = shown.container.querySelector<HTMLButtonElement>("[data-ui-save]");
    expect(save?.disabled).toBe(true);
    expect(shown.container.textContent).toContain("never returned by the server");

    await type(input(shown.container, "account"), "work2");
    expect(shown.container.querySelector<HTMLButtonElement>("[data-ui-save]")?.disabled).toBe(true);

    await type(input(shown.container, "value"), "sk-new");
    expect(shown.container.querySelector<HTMLButtonElement>("[data-ui-save]")?.disabled).toBe(false);

    await click(shown.container.querySelector("[data-ui-save]"));
    await flush();
    const put = server.calls.find((call) => call.method === "PUT" && call.url === "/secrets/openai");
    expect(put).toBeDefined();
    expect(put?.body).toEqual({ account: "work2", value: "sk-new" });
  });

  it("disables Test while the connection draft is dirty", async () => {
    const shown = await show();
    await waitUntil(() => shown.container.querySelectorAll("[data-ui-connection-row]").length === 1);
    await click(shown.container.querySelector('[data-ui-row-key="1"]'));
    await waitUntil(() => shown.container.querySelector("[data-ui-test-connection]") !== null);

    const test = shown.container.querySelector<HTMLButtonElement>("[data-ui-test-connection]");
    expect(test?.disabled).toBe(false);
    await type(input(shown.container, "name"), "Claude 2");
    expect(shown.container.querySelector<HTMLButtonElement>("[data-ui-test-connection]")?.disabled).toBe(true);
    expect(shown.container.querySelector("[data-ui-test-save-first]")?.textContent).toBe(
      "Save first",
    );
  });

  it("writes only the toggled default role and rolls back on failure", async () => {
    const shown = await show();
    await waitUntil(() => shown.container.querySelector("[data-ui-default-star]") !== null);

    await click(shown.container.querySelector("[data-ui-default-star]"));
    await waitUntil(() => document.querySelector("[data-ui-default-menu]") !== null);
    const menu = document.querySelector<HTMLElement>("[data-ui-default-menu]");
    expect(menu?.textContent).toContain("normal chat");
    const chat = menu?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(chat?.checked).toBe(true);

    await click(chat);
    const patch = server.calls.find((call) => call.method === "PATCH" && call.url === "/user");
    expect(patch?.body).toEqual({
      config: {},
      clear: ["connections.chat_connection"],
    });

    server.failPatch = true;
    await click(menu?.querySelector<HTMLInputElement>('input[type="checkbox"]'));
    await flush();
    expect(document.querySelector("[data-ui-default-error]")?.textContent).toContain(
      "profile write failed",
    );
    expect(
      document.querySelector<HTMLInputElement>('[data-ui-default-menu] input[type="checkbox"]')
        ?.checked,
    ).toBe(false);
  });

  it("surfaces a secret in-use 409 as inline copy", async () => {
    const shown = await show();
    await waitUntil(() => shown.container.querySelector('[data-ui-row-key="openai"]') !== null);

    await click(
      shown.container.querySelector('[data-ui-panel="secrets"] [data-ui-row-kebab]'),
    );
    await waitUntil(() => document.querySelectorAll('[role="menuitem"]').length > 0);
    const items = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    const remove = items.find((item) => item.textContent?.trim() === "Delete");
    await click(remove);

    await waitUntil(() => Array.from(document.querySelectorAll("button")).some((button) => button.textContent?.trim() === "Delete"));
    const confirmButton = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "Delete",
    );
    await click(confirmButton);
    await waitUntil(() => shown.container.querySelector("[data-ui-navigator-error]") !== null);

    expect(shown.container.textContent).toContain("secret is in use by an API");
    expect(
      server.calls.some((call) => call.method === "DELETE" && call.url === "/secrets/openai"),
    ).toBe(true);
  });

  it("creates an API, reloads the list, and selects the server result", async () => {
    const shown = await show();
    await waitUntil(() => shown.container.querySelector('[data-ui-panel="apis"]') !== null);

    await click(shown.container.querySelector('[data-ui-panel="apis"] [data-ui-panel-add]'));
    await waitUntil(
      () =>
        shown.container.querySelector('[data-ui-field="name"], input[data-ui-field="name"]') !==
        null,
    );
    await type(input(shown.container, "name"), "Mine");
    await click(shown.container.querySelector("[data-ui-save]"));
    await waitUntil(
      () => shown.container.querySelector("[data-ui-selection]")?.textContent === "api:9",
    );

    const post = server.calls.find((call) => call.method === "POST" && call.url === "/apis");
    expect(post?.body).toMatchObject({ name: "Mine", protocol: "openai" });
    expect(shown.container.textContent).toContain("Provider endpoint: Mine #9");
    expect(shown.container.querySelector("[data-ui-action-region]")).not.toBeNull();
  });

  it("runs the leave guard when a create form is cancelled", async () => {
    const shown = await show();
    await waitUntil(() => shown.container.querySelector('[data-ui-panel="apis"]') !== null);
    await click(shown.container.querySelector('[data-ui-panel="apis"] [data-ui-panel-add]'));
    await waitUntil(
      () =>
        shown.container.querySelector('[data-ui-field="name"], input[data-ui-field="name"]') !==
        null,
    );
    await type(input(shown.container, "name"), "Draft");

    const guard = vi.fn(async () => "leave" as const);
    const restore = setLeaveGuard(guard);
    try {
      await click(shown.container.querySelector("[data-ui-cancel]"));
      await waitUntil(() => shown.container.querySelector("[data-ui-cancel]") === null);
      expect(guard).toHaveBeenCalledTimes(1);
      expect(shown.draft().isDirty).toBe(false);
    } finally {
      restore();
    }
  });
});

