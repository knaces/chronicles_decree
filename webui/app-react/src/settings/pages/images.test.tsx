// @vitest-environment happy-dom
// Images page (ui-editor-shell.md 9.2.5, A-18). One surface, one action region,
// one leaf-scoped `PATCH /user` that never includes the connection leaves, and
// per-field resets routed to the correct seed unit.

// The page registry must evaluate before the page it discovers: the real app
// always mounts `settings-page` first, but this file imports the page directly.
// Without the anchor the eager glob re-enters this module before `page` exists.
import "../page-registry";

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
import { IMAGE_PATHS, page } from "./images";

// A full-suite run shares the CPU, and the shared `waitUntil` budget is 10 s;
// the per-file budget keeps a genuine hang reportable at 20 s, not 5 s.
vi.setConfig({ testTimeout: 20_000 });

const SURFACE = surfaceIdFor("settings", "images");

interface Call {
  url: string;
  method: string;
  body: unknown;
}

interface Server {
  calls: Call[];
  userReads(): number;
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
  image: {
    image_style: "ink",
    focus: "env",
    focus_text: "",
    max_tokens: 4000,
    max_turns: 8,
    image_textgen_pre: "PRE",
    image_textgen_post: "POST",
    image_width: 1024,
    image_height: 768,
    image_steps: 28,
    image_cfg: 6.5,
    image_prompt: "P {{prompt}}",
    image_negativeprompt: "N",
    trust_proxy: false,
    // Connection leaves belong to `connection-roles`; never read or written here.
    image_connection: 4,
    image_text_connection: 5,
  },
  connections: { chat_connection: 2 },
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
    if (url === "/profile/seeds/reimport") {
      return respond({ report: { updated: ["image"], unchanged: [], skipped: [] }, seeds: [] });
    }
    return respond({ error: `unexpected ${method} ${url}` });
  });
  return {
    calls,
    userReads: () => calls.filter((call) => call.url === "/user" && call.method === "GET").length,
  };
}

let latestDraft: DraftController | null = null;

function context(): SettingsPageContext {
  const entry = settingsTabEntry("images");
  if (!entry) throw new Error("the images tab row is missing");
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
      document.querySelector('[data-ui-images-field="image_style"] textarea') !== null &&
      document.querySelector('[data-ui-images-field="focus"] [data-ui-override-reset]') !== null,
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
  await flush();
}

/** Opens one Mantine Select and picks the option with this exact label. */
async function choose(container: Element, path: string, label: string): Promise<void> {
  const wrapper = container.querySelector(`[data-ui-images-field="${path}"]`);
  if (!wrapper) throw new Error(`field ${path} is missing`);
  const input = wrapper.querySelector<HTMLInputElement>("input");
  if (!input) throw new Error(`field ${path} has no input`);
  await click(input);
  const controls = input.getAttribute("aria-controls");
  const dropdown = controls === null ? null : document.getElementById(controls);
  const option = Array.from(dropdown?.querySelectorAll('[role="option"]') ?? []).find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (!option) throw new Error(`option "${label}" is missing for ${path}`);
  await click(option);
}

function input(container: Element, path: string): HTMLInputElement | HTMLTextAreaElement {
  const wrapper = container.querySelector(`[data-ui-images-field="${path}"]`);
  const element = wrapper?.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    "textarea, input",
  );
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

describe("images page", () => {
  it("renders one action region, three sections, and no connection leaves", async () => {
    const view = await mountPage();
    try {
      expect(view.container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
      expect(view.container.querySelector('[data-ui-page="images"]')).not.toBeNull();
      for (const section of ["prompt-generation", "image-model", "network"]) {
        expect(view.container.querySelector(`[data-ui-section="${section}"]`)).not.toBeNull();
      }

      const serialized = JSON.stringify(view.draft().values.images);
      expect(serialized).not.toContain("image_connection");
      expect(serialized).not.toContain("image_text_connection");
      // `connection-roles` is registered (this slice ships it), so the link is
      // present and points at the page that owns those leaves.
      const link = view.container.querySelector("[data-ui-connection-roles-link] a");
      expect(link?.getAttribute("href")).toBe("/ui-test/settings/connection-roles");
    } finally {
      await view.unmount();
    }
  });

  it("dirties the edited prompt and focus leaves", async () => {
    const view = await mountPage();
    try {
      await type(input(view.container, "image_style"), "watercolor");
      expect(view.draft().form.isDirty("images.image_style")).toBe(true);

      await choose(view.container, "focus", "npc");
      expect(view.draft().form.isDirty("images.focus")).toBe(true);
      expect(view.draft().values.images).toMatchObject({ focus: "npc" });
      expect(view.container.querySelector("[data-ui-action-region]")?.getAttribute("data-ui-dirty")).toBe(
        "true",
      );
    } finally {
      await view.unmount();
    }
  });

  it("saves one nested PATCH with only the fourteen image leaves", async () => {
    const view = await mountPage();
    try {
      await type(input(view.container, "image_textgen_post"), "POST 2");
      let outcome = "";
      await act(async () => {
        outcome = await view.draft().save();
      });
      expect(outcome).toBe("saved");

      const patches = server.calls.filter((call) => call.method === "PATCH" && call.url === "/user");
      expect(patches).toHaveLength(1);
      const config = (patches[0].body as { config: Record<string, unknown> }).config;
      expect(Object.keys(config)).toEqual(["image"]);
      const image = config.image as Record<string, unknown>;
      expect(image.image_textgen_post).toBe("POST 2");
      expect(image.image_connection).toBeUndefined();
      expect(image.image_text_connection).toBeUndefined();
      expect(Object.keys(image).sort()).toEqual(
        IMAGE_PATHS.map((path) => path.slice("image.".length)).sort(),
      );
      expect(IMAGE_PATHS).toHaveLength(14);
      expect(view.draft().isDirty).toBe(false);
    } finally {
      await view.unmount();
    }
  });

  it("resets a numeric leaf through the image seed unit and reloads", async () => {
    const view = await mountPage();
    try {
      const reads = server.userReads();
      await click(
        view.container.querySelector('[data-ui-images-field="focus"] [data-ui-override-reset]'),
      );
      await waitUntil(() => server.userReads() > reads);

      const posts = server.calls.filter((call) => call.url === "/profile/seeds/reimport");
      expect(posts).toHaveLength(1);
      expect(posts[0].body).toEqual({
        ids: ["image"],
        fields: { image: ["focus"] },
        mode: "accept",
      });
    } finally {
      await view.unmount();
    }
  });

  it("resets prompt text through the image_text seed unit", async () => {
    const view = await mountPage();
    try {
      await click(
        view.container.querySelector(
          '[data-ui-images-field="image_textgen_pre"] [data-ui-override-reset]',
        ),
      );
      await waitUntil(
        () => server.calls.filter((call) => call.url === "/profile/seeds/reimport").length > 0,
      );
      const posts = server.calls.filter((call) => call.url === "/profile/seeds/reimport");
      expect(posts[0].body).toEqual({
        ids: ["image_text"],
        fields: { image_text: ["image_textgen_pre"] },
        mode: "accept",
      });
    } finally {
      await view.unmount();
    }
  });

  it("offers no reset for a leaf with no shipped origin", async () => {
    const view = await mountPage();
    try {
      for (const leaf of ["image_style", "focus_text", "trust_proxy"]) {
        expect(
          view.container.querySelector(`[data-ui-images-field="${leaf}"] [data-ui-override-reset]`),
        ).toBeNull();
      }
    } finally {
      await view.unmount();
    }
  });
});
