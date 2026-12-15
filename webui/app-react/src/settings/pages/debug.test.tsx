// @vitest-environment happy-dom
// Debug (ui-editor-shell.md 9.2.5): the three toggles are a draft channel, the
// commands are immediate, and every chat-scoped command renders disabled with an
// inline reason when no chat is open (never a silent no-op). The connection check
// probes a connection picked on this page, not the active chat's connection.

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
import { page } from "./debug";

// A full-suite run shares the CPU, and the shared `waitUntil` budget is 10 s;
// the per-file budget keeps a genuine hang reportable at 20 s, not 5 s.
vi.setConfig({ testTimeout: 20_000 });

const SURFACE = surfaceIdFor("settings", "debug");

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
    text: async () => (status === 204 ? "" : JSON.stringify(body)),
  } as unknown as Response;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface Server {
  calls: Call[];
  patches(): Array<Record<string, unknown>>;
}

function stubServer(): Server {
  const calls: Call[] = [];
  const patches: Array<Record<string, unknown>> = [];
  vi.stubGlobal("fetch", async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body });
    if (url === "/user" && method === "GET") {
      return jsonResponse({
        name: "Ann",
        config: { debug: { store_payload: false } },
        updated_at: "t1",
      });
    }
    if (url === "/user" && method === "PATCH") {
      if (isRecord(body)) patches.push(body);
      return jsonResponse({
        name: "Ann",
        config: isRecord(body) && isRecord(body.config) ? body.config : {},
        updated_at: "t2",
      });
    }
    if (url === "/connections") {
      return jsonResponse({ connections: [{ id: 4, name: "Local" }] });
    }
    if (url === "/connections/4/health") {
      return jsonResponse({ ok: true, reachable: true, latency_ms: 12, models: 5 });
    }
    if (url === "/chats/7/payloads" && method === "DELETE") {
      return jsonResponse({ cleared: 3 });
    }
    if (url === "/chats/7/payload" && method === "POST") {
      return jsonResponse({ stream: true, blocks: [], messages: [], body: { model: "x" } });
    }
    return jsonResponse({ error: `unexpected ${method} ${url}` }, 500);
  });
  return { calls, patches: () => patches };
}

function context(chatId: string | null): SettingsPageContext {
  const entry = settingsTabEntry("debug");
  if (!entry) throw new Error("the debug tab row is missing");
  return {
    uiId: "ui-test",
    isAdmin: false,
    entry,
    surfaceId: SURFACE,
    defaults: {},
    host: { chatId } as unknown as SettingsPageContext["host"],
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
    () =>
      (document.querySelector('[data-ui-debug-field="store_payload"] input') as HTMLInputElement)
        ?.checked === false,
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

describe("debug page", () => {
  it("renders one action region and binds the three toggles from config", async () => {
    stubServer();
    view = await mount(context(null));

    expect(shown().container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
    expect(
      (input(shown().container, '[data-ui-debug-field="store_payload"]') as HTMLInputElement).checked,
    ).toBe(false);
    // An absent leaf stays unset instead of inventing the shipped default.
    expect(
      (
        input(
          shown().container,
          '[data-ui-debug-field="show_payload_before_send"]',
        ) as HTMLInputElement
      ).checked,
    ).toBe(false);
  });

  it("saves the toggles as one PATCH /user partial", async () => {
    const server = stubServer();
    view = await mount(context(null));

    await act(async () => {
      input(shown().container, '[data-ui-debug-field="store_payload"]').click();
    });
    await flush();
    expect(
      shown().container.querySelector("[data-ui-action-region]")?.getAttribute("data-ui-dirty"),
    ).toBe("true");

    await act(async () => {
      button(shown().container, "[data-ui-save]").click();
    });
    await waitUntil(() => server.patches().length === 1);

    expect(server.patches()[0]).toEqual({ config: { debug: { store_payload: true } } });
  });

  it("disables the chat-scoped commands with a reason when no chat is open", async () => {
    const server = stubServer();
    view = await mount(context(null));

    expect(button(shown().container, "[data-ui-debug-clear]").disabled).toBe(true);
    expect(button(shown().container, "[data-ui-debug-preview]").disabled).toBe(true);
    expect(shown().container.querySelector('[data-ui-debug-reason="payloads"]')).not.toBeNull();

    await act(async () => {
      button(shown().container, "[data-ui-debug-clear]").click();
      button(shown().container, "[data-ui-debug-preview]").click();
    });
    await flush();

    expect(server.calls.filter((call) => call.url.startsWith("/chats/"))).toHaveLength(0);
  });

  it("clears and previews payloads for the open chat", async () => {
    const server = stubServer();
    view = await mount(context("7"));

    expect(shown().container.querySelector('[data-ui-debug-reason="payloads"]')).toBeNull();

    await act(async () => {
      button(shown().container, "[data-ui-debug-clear]").click();
    });
    await waitUntil(
      () =>
        (shown().container.querySelector("[data-ui-debug-notice]")?.textContent ?? "").includes(
          "Cleared 3",
        ),
    );

    const textarea =
      shown().container.querySelector<HTMLTextAreaElement>(
        '[data-ui-debug-preview-text] textarea',
      ) ??
      shown().container.querySelector<HTMLTextAreaElement>(
        '[data-ui-debug-preview-text]',
      );
    if (!textarea) throw new Error("the preview textarea is missing");
    await type(textarea, "hello");
    await act(async () => {
      button(shown().container, "[data-ui-debug-preview]").click();
    });
    await waitUntil(
      () => shown().container.querySelector("[data-ui-debug-preview-output]") !== null,
    );

    const preview = server.calls.find((call) => call.url === "/chats/7/payload");
    expect(preview?.body).toEqual({ text: "hello" });
    expect(
      shown().container.querySelector("[data-ui-debug-preview-output]")?.textContent,
    ).toContain('"model": "x"');
  });

  it("probes the connection picked on the page", async () => {
    const server = stubServer();
    view = await mount(context(null));

    const check = button(shown().container, "[data-ui-debug-check]");
    expect(check.disabled).toBe(true);

    const picker = input(shown().container, "[data-ui-debug-connection]");
    await act(async () => {
      picker.focus();
      picker.click();
    });
    await flush();
    const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (element) => (element.textContent ?? "").trim() === "Local",
    );
    if (!option) throw new Error("the connection option is missing");
    await act(async () => {
      option.click();
    });
    await flush();

    await act(async () => {
      button(shown().container, "[data-ui-debug-check]").click();
    });
    await waitUntil(
      () => shown().container.querySelector("[data-ui-debug-health]") !== null,
    );

    expect(server.calls.some((call) => call.url === "/connections/4/health")).toBe(true);
    expect(
      shown().container.querySelector("[data-ui-debug-health]")?.textContent,
    ).toContain("ok · 12 ms");
  });
});
