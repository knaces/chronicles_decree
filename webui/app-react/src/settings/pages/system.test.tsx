// @vitest-environment happy-dom
// Server (ui-editor-shell.md 9.2.5, 5.1; admin): one draft channel over
// `GET`/`PUT /system`, the page-owned field rules, and the restart notice driven
// by the draft's own `saved` status rather than page-local state.

import { act, useMemo } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { ModalsProvider } from "@mantine/modals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ActionRegion } from "../../editor/action-region";
import { clearDraftRuntime, useDraft } from "../../editor/draft-controller";
import { clearDraft } from "../../editor/draft-store";
import { surfaceIdFor } from "../../editor/editor-surface";
import { clearTabGuards } from "../../shell/tabs/dirty-guard";
import { actionRegionProps } from "../page-kit";
import type { SettingsPageContext } from "../page-kit";
import { settingsTabEntry } from "../tab-map";
import { flush, waitUntil } from "../../test/wait-for";
import { page } from "./system";

// A full-suite run shares the CPU, and the shared `waitUntil` budget is 10 s;
// the per-file budget keeps a genuine hang reportable at 20 s, not 5 s.
vi.setConfig({ testTimeout: 20_000 });

const SURFACE = surfaceIdFor("settings", "system");

interface Call {
  url: string;
  method: string;
  body: unknown;
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status < 400,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface Server {
  calls: Call[];
  puts(): Array<Record<string, unknown>>;
}

function stubServer(): Server {
  const calls: Call[] = [];
  const puts: Array<Record<string, unknown>> = [];
  const state: Record<string, unknown> = {
    auth_mode: "single",
    listen: "127.0.0.1",
    port: "8080",
  };
  const info = () => ({
    ...state,
    version: "1.2.3",
    sqlite: { synchronous: "normal", cache_size_kib: 8000, mmap_size_mb: 16, temp_store: "memory" },
    spaces: { idle_minutes: 30 },
  });
  vi.stubGlobal("fetch", async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body });
    if (url === "/system" && method === "GET") {
      return jsonResponse(info());
    }
    if (url === "/system" && method === "PUT") {
      if (isRecord(body)) {
        puts.push(body);
        state.auth_mode = body.auth_mode;
        state.listen = body.listen;
        state.port = String(body.port);
      }
      return jsonResponse({ restart_required: true });
    }
    return jsonResponse({ error: `unexpected ${method} ${url}` }, 500);
  });
  return { calls, puts: () => puts };
}

function context(): SettingsPageContext {
  const entry = settingsTabEntry("system");
  if (!entry) throw new Error("the system tab row is missing");
  return {
    uiId: "ui-test",
    isAdmin: true,
    entry,
    surfaceId: SURFACE,
    defaults: {},
    host: { chatId: null } as unknown as SettingsPageContext["host"],
  };
}

function Harness({ ctx }: { ctx: SettingsPageContext }): ReactElement {
  const channels = useMemo(() => page.channels?.(ctx) ?? [], [ctx]);
  const draft = useDraft(ctx.surfaceId, channels, { title: page.title });
  return (
    <>
      <ActionRegion
        {...actionRegionProps(ctx.surfaceId, draft, {
          saveModel: ctx.entry.saveModel,
          title: page.title,
          destructive: page.destructive?.(ctx, draft),
        })}
      />
      {page.render(ctx, draft)}
    </>
  );
}

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function mount(ctx: SettingsPageContext): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <MantineProvider>
        <ModalsProvider>
          <QueryClientProvider client={queryClient}>
            <Harness ctx={ctx} />
          </QueryClientProvider>
        </ModalsProvider>
      </MantineProvider>,
    );
  });
  await waitUntil(
    () => input(container, '[data-ui-system-field="listen"]').value === "127.0.0.1",
  );
  return {
    container,
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      queryClient.clear();
      container.remove();
    },
  };
}

let view: Mounted | null = null;

/** The mounted page; the module `view` exists only for the cleanup hook. */
function shown(): Mounted {
  if (view === null) throw new Error("the page is not mounted");
  return view;
}

afterEach(async () => {
  if (view) {
    await view.unmount();
    view = null;
  }
  clearDraft(SURFACE);
  clearDraftRuntime(SURFACE);
  clearTabGuards(SURFACE);
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

function input(container: HTMLElement, selector: string): HTMLInputElement {
  // Mantine spreads `data-*` onto the native control; a wrapper the page adds
  // keeps it on the element itself, so both shapes are accepted.
  const found =
    container.querySelector<HTMLInputElement>(`${selector} input`) ??
    container.querySelector<HTMLInputElement>(selector);
  if (!found) throw new Error(`input ${selector} missing`);
  return found;
}

function button(container: HTMLElement, selector: string): HTMLButtonElement {
  const found = container.querySelector<HTMLButtonElement>(selector);
  if (!found) throw new Error(`button ${selector} missing`);
  return found;
}

async function type(element: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(element) as object,
      "value",
    )?.set;
    setter?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("system page", () => {
  it("renders one action region and binds the three fields", async () => {
    stubServer();
    view = await mount(context());

    expect(shown().container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
    expect(input(shown().container, '[data-ui-system-field="listen"]').value).toBe("127.0.0.1");
    expect(input(shown().container, '[data-ui-system-field="port"]').value).toBe("8080");
    expect(shown().container.querySelector('[data-ui-system-row="version"]')?.textContent).toContain(
      "1.2.3",
    );
    expect(shown().container.querySelector('[data-ui-system-restart]')).toBeNull();
  });

  it("saves one PUT /system and shows the restart notice from the draft", async () => {
    const server = stubServer();
    view = await mount(context());

    await type(input(shown().container, '[data-ui-system-field="port"]'), "9090");
    await type(input(shown().container, '[data-ui-system-field="listen"]'), " 0.0.0.0 ");

    await act(async () => {
      button(shown().container, "[data-ui-save]").click();
    });
    await flush();
    await waitUntil(() => shown().container.querySelector("[data-ui-system-restart]") !== null);

    expect(server.puts()).toHaveLength(1);
    expect(server.puts()[0]).toEqual({ auth_mode: "single", listen: "0.0.0.0", port: 9090 });
    // The notice follows the channel's own `saved` status, not local state.
    expect(
      shown().container.querySelector("[data-ui-system-restart]")?.textContent,
    ).toContain("Restart the server");
    expect(
      shown().container.querySelector("[data-ui-action-region]")?.getAttribute("data-ui-dirty"),
    ).toBe("false");
  });

  it("blocks the write when a field rule fails", async () => {
    const server = stubServer();
    view = await mount(context());

    await type(input(shown().container, '[data-ui-system-field="listen"]'), "");
    await act(async () => {
      button(shown().container, "[data-ui-save]").click();
    });
    await flush();

    expect(server.puts()).toHaveLength(0);
    expect(shown().container.querySelector('[data-ui-alert="invalid"]')).not.toBeNull();
    expect(shown().container.textContent).toContain("Listen host is required.");
  });
});
