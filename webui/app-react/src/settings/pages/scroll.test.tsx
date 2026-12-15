// @vitest-environment happy-dom
// Scroll page (ui-editor-shell.md 9.2.5, A-18). One surface, one action region,
// one leaf-scoped `PATCH /user`, the seed-unit resets, and the read-only
// shipped-source line from `/profile/seeds`.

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
import { SCROLL_PATHS, page } from "./scroll";

// A full-suite run shares the CPU, and the shared `waitUntil` budget is 10 s;
// the per-file budget keeps a genuine hang reportable at 20 s, not 5 s.
vi.setConfig({ testTimeout: 20_000 });

const SURFACE = surfaceIdFor("settings", "scroll");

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
  scroll: {
    turn_grouping: "full_round",
    party_turn_grouping: "party_rows",
    lore: {
      tokens: 4000,
      percent: 10,
      transient_percent: 20,
      append_tokens: 500,
      append_percent: 15,
      allow_overage: false,
    },
  },
  // Sibling domains: must never appear in this page's PATCH.
  image: { image_style: "ink" },
  compressor: { profile: "balanced" },
};

const SEEDS = {
  seeds: [{ id: "scroll", status: "seeded", source: "configs/scroll.json#user.scroll" }],
  update: { catalog_version: "v1", outdated: [], prompt: false },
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
    if (url === "/profile/seeds") return respond(SEEDS);
    if (url === "/profile/seeds/reimport") {
      return respond({ report: { updated: ["scroll"], unchanged: [], skipped: [] }, ...SEEDS });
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
  const entry = settingsTabEntry("scroll");
  if (!entry) throw new Error("the scroll tab row is missing");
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
      latestDraft.values.scroll !== undefined &&
      document.querySelector("[data-ui-shipped-source]")?.textContent?.includes("configs") === true,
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
  const wrapper = container.querySelector(`[data-ui-scroll-field="${path}"]`);
  if (!wrapper) throw new Error(`field ${path} is missing`);
  const input = wrapper.querySelector<HTMLInputElement>("input");
  if (!input) throw new Error(`field ${path} has no input`);
  await click(input);
  // Scope to this control's own dropdown: a closed Mantine popover stays in the
  // DOM under happy-dom (no transitionend), so a document-wide query can pick a
  // stale option list from an earlier select.
  const controls = input.getAttribute("aria-controls");
  const dropdown = controls === null ? null : document.getElementById(controls);
  const option = Array.from(dropdown?.querySelectorAll('[role="option"]') ?? []).find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (!option) {
    throw new Error(`option "${label}" is missing for ${path}`);
  }
  await click(option);
}

function numberInput(container: Element, path: string): HTMLInputElement {
  const wrapper = container.querySelector(`[data-ui-scroll-field="${path}"]`);
  const input = wrapper?.querySelector<HTMLInputElement>("input");
  if (!input) throw new Error(`field ${path} has no input`);
  return input;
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

describe("scroll page", () => {
  it("renders one action region, the shipped source, and the connections link", async () => {
    const view = await mountPage();
    try {
      expect(view.container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
      expect(view.container.querySelector('[data-ui-page="scroll"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-section="lore-budget"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-section="turn-grouping"]')).not.toBeNull();
      expect(
        view.container.querySelector("[data-ui-shipped-source]")?.textContent,
      ).toContain("configs/scroll.json#user.scroll");
      // The Connections surface is hosted by the collection registry, so the
      // gate accepts either registry instead of the page registry alone.
      const link = view.container.querySelector<HTMLAnchorElement>(
        "[data-ui-connections-link] a",
      );
      expect(link).not.toBeNull();
      expect(link?.getAttribute("href")).toBe("/ui-test/settings/connections");
    } finally {
      await view.unmount();
    }
  });

  it("binds the lore and grouping leaves and dirties the edited path", async () => {
    const view = await mountPage();
    try {
      const draft = view.draft();
      expect(numberInput(view.container, "lore.tokens").value).toBe("4000");

      await type(numberInput(view.container, "lore.tokens"), "6000");
      expect(draft.form.isDirty("scroll.lore.tokens")).toBe(true);

      await choose(view.container, "turn_grouping", "party rows");
      expect(draft.form.isDirty("scroll.turn_grouping")).toBe(true);
      expect(view.draft().values.scroll).toMatchObject({ turn_grouping: "party_rows" });

      await choose(view.container, "lore.allow_overage", "keep entries and charge AT");
      expect(draft.form.isDirty("scroll.lore.allow_overage")).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it("saves one nested PATCH with only the scroll leaves", async () => {
    const view = await mountPage();
    try {
      await type(numberInput(view.container, "lore.tokens"), "6000");
      await choose(view.container, "lore.allow_overage", "keep entries and charge AT");
      await choose(view.container, "party_turn_grouping", "full round");

      let outcome = "";
      await act(async () => {
        outcome = await view.draft().save();
      });
      expect(outcome).toBe("saved");

      const patches = server.calls.filter((call) => call.method === "PATCH" && call.url === "/user");
      expect(patches).toHaveLength(1);
      const config = (patches[0].body as { config: Record<string, unknown> }).config;
      expect(Object.keys(config)).toEqual(["scroll"]);
      expect(config.scroll).toEqual({
        turn_grouping: "full_round",
        party_turn_grouping: "full_round",
        lore: {
          tokens: 6000,
          percent: 10,
          transient_percent: 20,
          append_tokens: 500,
          append_percent: 15,
          allow_overage: true,
        },
      });
      expect(SCROLL_PATHS).toHaveLength(8);
      expect(view.draft().isDirty).toBe(false);
    } finally {
      await view.unmount();
    }
  });

  it("resets the lore block through the scroll seed unit and reloads the channel", async () => {
    const view = await mountPage();
    try {
      const reads = server.userReads();
      const reset = view.container
        .querySelector('[data-ui-section="lore-budget"] [data-ui-override-reset]');
      expect(reset).not.toBeNull();

      await click(reset);
      await waitUntil(() => server.userReads() > reads);

      const posts = server.calls.filter((call) => call.url === "/profile/seeds/reimport");
      expect(posts).toHaveLength(1);
      expect(posts[0].body).toEqual({
        ids: ["scroll"],
        fields: { scroll: ["lore"] },
        mode: "accept",
      });
      expect(server.userReads()).toBeGreaterThan(reads);
    } finally {
      await view.unmount();
    }
  });

  it("resets both grouping leaves in one command", async () => {
    const view = await mountPage();
    try {
      const reset = view.container
        .querySelector('[data-ui-section="turn-grouping"] [data-ui-override-reset]');
      await click(reset);
      await waitUntil(
        () => server.calls.filter((call) => call.url === "/profile/seeds/reimport").length > 0,
      );

      const posts = server.calls.filter((call) => call.url === "/profile/seeds/reimport");
      expect(posts[0].body).toEqual({
        ids: ["scroll"],
        fields: { scroll: ["turn_grouping", "party_turn_grouping"] },
        mode: "accept",
      });
    } finally {
      await view.unmount();
    }
  });
});
