// @vitest-environment happy-dom
// Compression page (ui-editor-shell.md 9.2.5, A-18). One surface, one action
// region, one leaf-scoped `PATCH /user` for the browser leaves, and the legacy
// server block present only for an admin.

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
import { waitUntil } from "../../test/wait-for";
import { COMPRESSION_PATHS, COMPRESSION_SERVER_PATHS, page } from "./compression";

// A full-suite run shares the CPU, and the shared `waitUntil` budget is 10 s;
// the per-file budget keeps a genuine hang reportable at 20 s, not 5 s.
vi.setConfig({ testTimeout: 20_000 });

const SURFACE = surfaceIdFor("settings", "compression");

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
  compressor: {
    enabled: true,
    profile: "custom",
    rate: 0.5,
    keepTurns: 6,
    minChars: 60,
    chunkSize: 512,
    chunkOverlap: 25,
    model: "Xenova/distilbert-base-uncased",
    quantize: "q8",
    server: {
      enabled: false,
      provider: "heuristic",
      endpoint: "http://127.0.0.1:9000/compress",
      model: "microsoft/llmlingua-2-xlm-roberta-large-meetingbank",
      quantize: "int8",
      timeoutSecs: 30,
      maxPerScan: 2,
      forceTokens: ["I", "you"],
      dropConsecutive: false,
    },
  },
  // Sibling domain: must never appear in this page's PATCH.
  scroll: { turn_grouping: "full_round" },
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
      config = merge(config, isRecord(body) && isRecord(body.config) ? body.config : {});
      token += 1;
      return respond({ name: "Ann", config, updated_at: `tok-${token}` });
    }
    return respond({ error: `unexpected ${method} ${url}` });
  });
  return { calls };
}

let latestDraft: DraftController | null = null;

function context(isAdmin: boolean): SettingsPageContext {
  const entry = settingsTabEntry("compression");
  if (!entry) throw new Error("the compression tab row is missing");
  return {
    uiId: "ui-test",
    isAdmin,
    entry,
    surfaceId: SURFACE,
    defaults: {},
    host: {} as unknown as SettingsPageContext["host"],
  };
}

function Harness({ isAdmin }: { isAdmin: boolean }): ReturnType<typeof page.render> {
  const ctx = useMemo(() => context(isAdmin), [isAdmin]);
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

async function mountPage(isAdmin: boolean): Promise<Mounted> {
  latestDraft = null;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <MantineProvider>
        <QueryClientProvider client={client}>
          <Harness isAdmin={isAdmin} />
        </QueryClientProvider>
      </MantineProvider>,
    );
  });
  await waitUntil(
    () =>
      latestDraft !== null &&
      latestDraft.values.browser !== undefined &&
      document.querySelector('[data-ui-compression-field="browser.keepTurns"] input') !== null,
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

async function click(element: Element | null): Promise<void> {
  if (!element) throw new Error("click target is missing");
  await act(async () => {
    (element as HTMLElement).click();
  });
}

function field(container: Element, path: string): HTMLInputElement | HTMLTextAreaElement {
  const wrapper = container.querySelector(`[data-ui-compression-field="${path}"]`);
  if (!wrapper) throw new Error(`field ${path} is missing`);
  const element = wrapper.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea");
  if (!element) throw new Error(`field ${path} has no input`);
  return element;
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

describe("compression page", () => {
  it("renders one action region and no server block for a non-admin", async () => {
    const view = await mountPage(false);
    try {
      expect(view.container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
      expect(view.container.querySelector('[data-ui-page="compression"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-section="browser-compression"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-section="server-compression"]')).toBeNull();
      // A non-admin has no server channel at all: nothing could write the block.
      expect(Object.keys(view.draft().values)).toEqual(["browser"]);
    } finally {
      await view.unmount();
    }
  });

  it("renders the legacy server block for an admin only", async () => {
    const view = await mountPage(true);
    try {
      expect(view.container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
      expect(view.container.querySelector('[data-ui-section="server-compression"]')).not.toBeNull();
      expect(view.container.textContent).toContain("Server compression (moves to System)");
      expect(Object.keys(view.draft().values).sort()).toEqual(["browser", "server"]);
    } finally {
      await view.unmount();
    }
  });

  it("marks the surface dirty at the edited browser leaf", async () => {
    const view = await mountPage(false);
    try {
      const draft = view.draft();
      const input = field(view.container, "browser.keepTurns");
      expect((input as HTMLInputElement).value).toBe("6");

      await type(input, "12");
      expect(draft.form.isDirty("browser.keepTurns")).toBe(true);
      const region = view.container.querySelector("[data-ui-action-region]");
      expect(region?.getAttribute("data-ui-dirty")).toBe("true");
    } finally {
      await view.unmount();
    }
  });

  it("saves one nested PATCH with only the browser leaves", async () => {
    const view = await mountPage(false);
    try {
      await type(field(view.container, "browser.minChars"), "120");
      let outcome = "";
      await act(async () => {
        outcome = await view.draft().save();
      });
      expect(outcome).toBe("saved");

      const patches = server.calls.filter((call) => call.method === "PATCH" && call.url === "/user");
      expect(patches).toHaveLength(1);
      const config = (patches[0].body as { config: Record<string, unknown> }).config;
      expect(Object.keys(config)).toEqual(["compressor"]);
      const compressor = config.compressor as Record<string, unknown>;
      expect(compressor.minChars).toBe(120);
      expect(compressor.keepTurns).toBe(6);
      expect(compressor.server).toBeUndefined();
      // Every browser leaf this page owns is in the one partial.
      expect(
        COMPRESSION_PATHS.filter((path) => !path.startsWith("compressor.server.")).length,
      ).toBe(9);
      expect(view.draft().isDirty).toBe(false);
    } finally {
      await view.unmount();
    }
  });

  it("writes force tokens as an array, editing them as one-per-line text", async () => {
    const view = await mountPage(true);
    try {
      await click(
        Array.from(view.container.querySelectorAll("button")).find((button) =>
          button.textContent?.includes("Server compression (moves to System)"),
        ) ?? null,
      );
      const textarea = field(view.container, "server.server.forceTokens");
      // The array loaded from the profile is shown as text.
      expect((textarea as HTMLTextAreaElement).value).toBe("I\nyou");

      await type(textarea, "I\nnew token");
      let outcome = "";
      await act(async () => {
        outcome = await view.draft().save();
      });
      expect(outcome).toBe("saved");

      const patches = server.calls.filter((call) => call.method === "PATCH" && call.url === "/user");
      expect(patches).toHaveLength(1);
      const config = (patches[0].body as { config: Record<string, unknown> }).config;
      const compressor = config.compressor as Record<string, Record<string, unknown>>;
      expect(compressor.server.forceTokens).toEqual(["I", "new token"]);
      expect(COMPRESSION_SERVER_PATHS).toContain("compressor.server.forceTokens");
    } finally {
      await view.unmount();
    }
  });
});
