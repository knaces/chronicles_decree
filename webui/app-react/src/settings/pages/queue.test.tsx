// @vitest-environment happy-dom
// Queue page (ui-editor-shell.md 9.2.5, A-18). One surface, one action region,
// one leaf-scoped `PATCH /user`; the adaptive numbers stay loaded and saved
// while the switch is off (they render disabled, never blanked).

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
import { QUEUE_PATHS, page } from "./queue";

// A full-suite run shares the CPU, and the shared `waitUntil` budget is 10 s;
// the per-file budget keeps a genuine hang reportable at 20 s, not 5 s.
vi.setConfig({ testTimeout: 20_000 });

const SURFACE = surfaceIdFor("settings", "queue");

interface Call {
  url: string;
  method: string;
  body: unknown;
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
  generation: {
    global_queue_max: 32,
    per_chat_queue_max: 16,
    adaptive: {
      enabled: false,
      min_concurrency: 1,
      pool_max: 8,
      increment_timer_secs: 60,
      initial_cooldown_secs: 5,
      max_cooldown_secs: 60,
      max_retry_wait_secs: 60,
      max_attempts: 5,
    },
  },
  // Sibling domain: must never appear in this page's PATCH.
  history: { main_turns: 150 },
};

function stubServer(calls: Call[]): void {
  let config = clone(FIXTURE_CONFIG);
  let token = 0;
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
      config = merge(config, isRecord(body) && isRecord(body.config) ? body.config : {});
      token += 1;
      return respond({ name: "Ann", config, updated_at: `tok-${token}` });
    }
    return respond({ error: `unexpected ${method} ${url}` });
  });
}

let latestDraft: DraftController | null = null;

function context(): SettingsPageContext {
  const entry = settingsTabEntry("queue");
  if (!entry) throw new Error("the queue tab row is missing");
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
      document.querySelector('[data-ui-queue-field="global_queue_max"] input') !== null,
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

async function type(element: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function click(element: Element | null): Promise<void> {
  if (!element) throw new Error("click target is missing");
  await act(async () => {
    (element as HTMLElement).click();
  });
}

function numberInput(container: Element, path: string): HTMLInputElement {
  const wrapper = container.querySelector(`[data-ui-queue-field="${path}"]`);
  const input = wrapper?.querySelector<HTMLInputElement>("input");
  if (!input) throw new Error(`field ${path} has no input`);
  return input;
}

/** `Switch` renders the input itself, so the field attribute sits on it. */
function switchInput(container: Element, path: string): HTMLInputElement {
  const node = container.querySelector(`[data-ui-queue-field="${path}"]`);
  if (!node) throw new Error(`switch ${path} is missing`);
  const input = node.matches("input")
    ? (node as HTMLInputElement)
    : node.querySelector<HTMLInputElement>("input");
  if (!input) throw new Error(`switch ${path} has no input`);
  return input;
}

let calls: Call[];

beforeEach(() => {
  calls = [];
  stubServer(calls);
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
  clearDraft(SURFACE);
  clearDraftRuntime(SURFACE);
  clearTabGuards(SURFACE);
});

describe("queue page", () => {
  it("renders one action region and disables the adaptive group with a reason", async () => {
    const view = await mountPage();
    try {
      expect(view.container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
      expect(view.container.querySelector('[data-ui-page="queue"]')).not.toBeNull();

      // Adaptive is off in the profile: the numbers stay visible and loaded.
      expect(numberInput(view.container, "adaptive.pool_max").value).toBe("8");
      expect(numberInput(view.container, "adaptive.pool_max").disabled).toBe(true);
      expect(numberInput(view.container, "adaptive.max_attempts").disabled).toBe(true);
      expect(view.container.querySelector("[data-ui-adaptive-reason]")).not.toBeNull();
      expect(
        (view.draft().values.queue as Record<string, unknown>).adaptive,
      ).toMatchObject({ pool_max: 8 });
    } finally {
      await view.unmount();
    }
  });

  it("marks the surface dirty at the edited queue leaf", async () => {
    const view = await mountPage();
    try {
      const input = numberInput(view.container, "global_queue_max");
      expect(input.value).toBe("32");
      await type(input, "48");
      expect(view.draft().form.isDirty("queue.global_queue_max")).toBe(true);
      expect(view.container.querySelector("[data-ui-action-region]")?.getAttribute("data-ui-dirty")).toBe(
        "true",
      );
    } finally {
      await view.unmount();
    }
  });

  it("saves one nested PATCH that keeps the disabled adaptive values", async () => {
    const view = await mountPage();
    try {
      await type(numberInput(view.container, "per_chat_queue_max"), "24");
      let outcome = "";
      await act(async () => {
        outcome = await view.draft().save();
      });
      expect(outcome).toBe("saved");

      const patches = calls.filter((call) => call.method === "PATCH" && call.url === "/user");
      expect(patches).toHaveLength(1);
      const config = (patches[0].body as { config: Record<string, unknown> }).config;
      expect(Object.keys(config)).toEqual(["generation"]);
      expect(config.generation).toEqual({
        global_queue_max: 32,
        per_chat_queue_max: 24,
        adaptive: {
          enabled: false,
          min_concurrency: 1,
          pool_max: 8,
          increment_timer_secs: 60,
          initial_cooldown_secs: 5,
          max_cooldown_secs: 60,
          max_retry_wait_secs: 60,
          max_attempts: 5,
        },
      });
      expect(QUEUE_PATHS).toHaveLength(10);
      expect(view.draft().isDirty).toBe(false);
    } finally {
      await view.unmount();
    }
  });

  it("enables the adaptive controls when the switch turns on", async () => {
    const view = await mountPage();
    try {
      const toggle = switchInput(view.container, "adaptive.enabled");
      await click(toggle);
      await flush();

      expect(view.draft().form.isDirty("queue.adaptive.enabled")).toBe(true);
      expect(view.container.querySelector("[data-ui-adaptive-reason]")).toBeNull();
      expect(numberInput(view.container, "adaptive.pool_max").disabled).toBe(false);
      expect(view.draft().values.queue).toMatchObject({ adaptive: { enabled: true } });
    } finally {
      await view.unmount();
    }
  });
});
