// @vitest-environment happy-dom
// The Defaults page declaration end to end: two channels, one action region,
// one nested `PATCH /user` for the page's own leaves, and the guided channel's
// PUT/DELETE dispatch (ui-editor-shell.md 9.2.5, A-18/A-19 analog).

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
import { waitUntil } from "../../test/wait-for";
import { actionRegionProps } from "../page-kit";
import type { SettingsPageContext } from "../page-kit";
import { settingsTabEntry } from "../tab-map";
import { DEFAULTS_PATHS, page } from "./defaults";

// A full-suite run shares the CPU, and the shared `waitUntil` budget is 10 s;
// the per-file budget keeps a genuine hang reportable at 20 s, not 5 s.
vi.setConfig({ testTimeout: 20_000 });

const SURFACE = surfaceIdFor("settings", "defaults");

interface Call {
  url: string;
  method: string;
  body: unknown;
}

interface Server {
  calls: Call[];
  userReads(): number;
}

const SEEDED_GUIDES: Record<string, { template: string; schema: string }> = {
  universe: { template: "TEMPLATE U", schema: "{}" },
  scenario: { template: "TEMPLATE S", schema: '{"type":"object"}' },
};

const FIXTURE_CONFIG: Record<string, unknown> = {
  party: {
    enabled: true,
    party_response: "grouped",
    universe_response: "user",
    sort: "position",
    display: "both",
    chain_limit: 4,
    group_connection: "party",
  },
  party_generation: {
    single: "S",
    single_sticky: "SS",
    group: "G",
    group_sticky: "GS",
    post_instruct: "P",
    post_instruct_piggyback: "PP",
  },
  universe_generation: {
    user: { header: "UH", footer: "UF", final_instruct: "UI" },
    party: {
      pacing: { select: ["hold", "advance"], index: 1 },
      header: "PH",
      footer: "PF",
      post_instruct: "PI",
      final_instruct: "PIF",
    },
  },
  instruct_grouping: {
    instruct_system_header: "<s>",
    instruct_system_footer: "</s>",
    instruct_scenario_header: "<sc>",
    instruct_scenario_footer: "</sc>",
    instruct_static_header: "<st>",
    instruct_static_footer: "</st>",
    instruct_volatile_header: "<v>",
    instruct_volatile_footer: "</v>",
  },
  characters: ["Mira"],
  promptbook: ["Lore"],
  // Sibling domains that must never appear in this page's PATCH.
  image: { image_style: "anime" },
  connections: { chat_connection: 3 },
};

const EFFECTIVE_PARTY = {
  enabled: true,
  trigger_mode: "normal",
  party_response: "grouped",
  universe_response: "user",
  sort: "position",
  display: "both",
  chain_limit: 4,
  party_generation: {
    single: "S",
    single_sticky: "SS",
    group: "G",
    group_sticky: "GS",
    post_instruct: "P",
    post_instruct_piggyback: "PP",
  },
  universe_generation: {
    user: { header: "UH", footer: "UF", final_instruct: "UI" },
    party: {
      pacing: { select: ["hold", "advance"], index: 1 },
      header: "PH",
      footer: "PF",
      post_instruct: "PI",
      final_instruct: "PIF",
    },
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function merge(target: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...target };
  for (const [key, value] of Object.entries(patch)) {
    out[key] = isRecord(value) && isRecord(target[key]) ? merge(target[key], value) : value;
  }
  return out;
}

function makeServer(): Server {
  let config = clone(FIXTURE_CONFIG);
  const guides = clone(SEEDED_GUIDES);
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
    if (url === "/profile/effective") {
      return respond({ party: EFFECTIVE_PARTY });
    }
    if (url === "/characters") {
      return respond({ characters: [{ name: "Mira" }, { name: "Bea" }] });
    }
    if (url === "/promptbook") {
      return respond({ entries: [{ name: "Lore" }, { name: "Tone" }] });
    }
    if (url === "/guided" && method === "GET") {
      return respond({
        catalog: {},
        scopes: Object.entries(guides).map(([kind, scope]) => ({ kind, ...scope, custom: false })),
      });
    }
    if (url.startsWith("/guided/")) {
      const kind = decodeURIComponent(url.slice("/guided/".length));
      if (method === "DELETE") {
        guides[kind] = clone(SEEDED_GUIDES[kind]);
      } else if (method === "PUT" && isRecord(body)) {
        guides[kind] = {
          template: typeof body.template === "string" ? body.template : "",
          schema: typeof body.schema === "string" ? body.schema : "",
        };
      }
      return respond({ kind, ...guides[kind], custom: true });
    }
    if (url === "/profile/seeds/reimport") {
      return respond({ report: { updated: [], unchanged: [], skipped: [] }, seeds: [], update: {} });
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
  const entry = settingsTabEntry("defaults");
  if (!entry) throw new Error("the defaults tab row is missing");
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
        {...actionRegionProps(ctx.surfaceId, draft, {
          saveModel: "draft",
          title: page.title,
        })}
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
      Object.keys(latestDraft.values).length === 2 &&
      document.querySelector('[data-ui-section="guided"]') !== null &&
      document.querySelector('[data-ui-section="party-defaults"]') !== null &&
      document.querySelector('input[value="Tone"]') !== null,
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

async function type(
  element: HTMLInputElement | HTMLTextAreaElement,
  value: string,
): Promise<void> {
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

function field(container: Element, name: string): HTMLInputElement | HTMLTextAreaElement {
  const wrapper = container.querySelector(`[data-ui-defaults-field="${name}"]`);
  if (!wrapper) throw new Error(`field ${name} is missing`);
  const element = wrapper.matches("input, textarea")
    ? (wrapper as HTMLInputElement | HTMLTextAreaElement)
    : wrapper.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea");
  if (!element) throw new Error(`field ${name} has no input`);
  return element;
}

function nested(
  container: Element,
  wrapperSelector: string,
): HTMLInputElement | HTMLTextAreaElement {
  const wrapper = container.querySelector(wrapperSelector);
  if (!wrapper) throw new Error(`${wrapperSelector} is missing`);
  const element = wrapper.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    "textarea, input",
  );
  if (!element) throw new Error(`${wrapperSelector} has no input`);
  return element;
}

function checkbox(container: Element, value: string): HTMLInputElement {
  const element = container.querySelector<HTMLInputElement>(`input[value="${value}"]`);
  if (!element) throw new Error(`checkbox ${value} is missing`);
  return element;
}

function writes(server: Server, method: string, prefix: string): Call[] {
  return server.calls.filter(
    (call) => call.method === method && (call.url === prefix || call.url.startsWith(`${prefix}/`)),
  );
}

let server: Server;

beforeEach(() => {
  server = makeServer();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  clearDraft(SURFACE);
  clearDraftRuntime(SURFACE);
  clearTabGuards(SURFACE);
});

describe("defaults page", () => {
  it("renders one action region and every section from the two channels", async () => {
    const view = await mountPage();
    try {
      expect(view.container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
      expect(view.container.querySelector('[data-ui-page="defaults"]')).not.toBeNull();
      for (const section of ["party-defaults", "guided", "new-chats", "prompt-grouping"]) {
        expect(view.container.querySelector(`[data-ui-section="${section}"]`)).not.toBeNull();
      }

      const draft = view.draft();
      const values = draft.values.defaults as Record<string, unknown>;
      expect(values.characters).toEqual(["Mira"]);
      expect(values.promptbook).toEqual(["Lore"]);
      expect(values.single).toBe("S");
      expect(values.user).toEqual({ header: "UH", footer: "UF", final_instruct: "UI" });
      expect(values.party).toEqual({
        pacing: { index: 1 },
        header: "PH",
        footer: "PF",
        post_instruct: "PI",
        final_instruct: "PIF",
      });
      expect(values.instruct_static_header).toBe("<st>");
      expect(draft.values.guided).toEqual({
        universe: { template: "TEMPLATE U", schema: "{}" },
        scenario: { template: "TEMPLATE S", schema: '{"type":"object"}' },
      });
      // The party page never owns a connection role (it belongs to
      // connection-roles); the loaded channel value proves it here.
      expect(JSON.stringify(values)).not.toContain("group_connection");
      expect(DEFAULTS_PATHS).not.toContain("party.group_connection");
      expect(DEFAULTS_PATHS).not.toContain("universe_generation.party.connection_id");
    } finally {
      await view.unmount();
    }
  });

  it("marks the surface dirty at the edited path in every section", async () => {
    const view = await mountPage();
    try {
      const draft = view.draft();

      await type(field(view.container, "party_generation.single"), "S2");
      expect(draft.form.isDirty("defaults.single")).toBe(true);

      await click(checkbox(view.container, "Mira"));
      expect(draft.form.isDirty("defaults.characters")).toBe(true);

      await type(
        nested(view.container, '[data-ui-grouping-field="instruct_grouping.instruct_system_header"]'),
        "<S2>",
      );
      expect(draft.form.isDirty("defaults.instruct_system_header")).toBe(true);

      await type(nested(view.container, "[data-ui-guided-template]"), "NEW TEMPLATE");
      expect(draft.form.isDirty("guided.universe.template")).toBe(true);
      expect(view.draft().isDirty).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it("saves one nested PATCH with only this page's leaves plus the guided PUT", async () => {
    const view = await mountPage();
    try {
      const draft = view.draft();
      await type(field(view.container, "party_generation.single"), "S2");
      await click(checkbox(view.container, "Bea"));
      await type(nested(view.container, "[data-ui-guided-template]"), "UNIVERSE 2");

      let outcome = "";
      await act(async () => {
        outcome = await draft.save();
      });
      expect(outcome).toBe("saved");

      const patches = writes(server, "PATCH", "/user");
      expect(patches).toHaveLength(1);
      const config = (patches[0].body as { config: Record<string, unknown> }).config;
      expect(config.party_generation).toEqual({
        single: "S2",
        single_sticky: "SS",
        group: "G",
        group_sticky: "GS",
        post_instruct: "P",
        post_instruct_piggyback: "PP",
      });
      expect(config.characters).toEqual(["Mira", "Bea"]);
      expect(config).not.toHaveProperty("image");
      expect(config).not.toHaveProperty("connections");
      expect((config.party as Record<string, unknown>)).not.toHaveProperty("group_connection");

      const puts = writes(server, "PUT", "/guided");
      expect(puts.some((call) => call.url === "/guided/universe")).toBe(true);
      expect(
        puts.find((call) => call.url === "/guided/universe")?.body,
      ).toEqual({ template: "UNIVERSE 2", schema: "{}" });
      expect(view.draft().isDirty).toBe(false);
    } finally {
      await view.unmount();
    }
  });

  it("round-trips a root array as a whole array", async () => {
    const view = await mountPage();
    try {
      const draft = view.draft();
      const tone = checkbox(view.container, "Tone");
      expect(tone.checked).toBe(false);
      await click(tone);
      expect(tone.checked).toBe(true);

      await act(async () => {
        await draft.save();
      });
      const patch = writes(server, "PATCH", "/user")[0];
      const config = (patch.body as { config: Record<string, unknown> }).config;
      expect(config.promptbook).toEqual(["Lore", "Tone"]);
      // The sibling root was sent as a whole array too, never as a diff.
      expect(config.characters).toEqual(["Mira"]);
      expect(view.draft().isDirty).toBe(false);
      expect((view.draft().values.defaults as Record<string, unknown>).promptbook).toEqual([
        "Lore",
        "Tone",
      ]);
    } finally {
      await view.unmount();
    }
  });

  it("resets the guided scope with one DELETE and lands clean on the seeded guide", async () => {
    const view = await mountPage();
    try {
      const draft = view.draft();
      // Make the scope custom first, so the reset provably replaces stored text.
      await type(nested(view.container, "[data-ui-guided-template]"), "CUSTOM U");
      await act(async () => {
        await draft.save();
      });
      expect(view.draft().isDirty).toBe(false);
      const putsBefore = writes(server, "PUT", "/guided").length;

      await click(view.container.querySelector("[data-ui-guided-reset]"));
      await waitUntil(
        () =>
          writes(server, "DELETE", "/guided").length === 1 &&
          nested(view.container, "[data-ui-guided-template]").value === "TEMPLATE U",
      );

      expect(writes(server, "DELETE", "/guided").map((call) => call.url)).toEqual([
        "/guided/universe",
      ]);
      // Reset is a command: it never routes through the channel writer.
      expect(writes(server, "PUT", "/guided")).toHaveLength(putsBefore);
      expect(view.draft().isDirty).toBe(false);
      expect(
        (view.draft().values.guided as Record<string, { template: string }>).universe.template,
      ).toBe("TEMPLATE U");
    } finally {
      await view.unmount();
    }
  });

  it("saves a blank guided edit without leaving a phantom diff", async () => {
    const view = await mountPage();
    try {
      const draft = view.draft();
      await type(nested(view.container, "[data-ui-guided-template]"), "");
      await type(nested(view.container, "[data-ui-guided-schema]"), "");

      let outcome = "";
      await act(async () => {
        outcome = await draft.save();
      });
      expect(outcome).toBe("saved");
      // Branch A: the writer PUTs both fields exactly; DELETE belongs to reset.
      const put = writes(server, "PUT", "/guided").find(
        (call) => call.url === "/guided/universe",
      );
      expect(put?.body).toEqual({ template: "", schema: "" });
      expect(writes(server, "DELETE", "/guided")).toHaveLength(0);
      expect(view.draft().isDirty).toBe(false);
      expect(nested(view.container, "[data-ui-guided-template]").value).toBe("");
    } finally {
      await view.unmount();
    }
  });

  it("blocks the save with a field error when the schema is not JSON", async () => {
    const view = await mountPage();
    try {
      const draft = view.draft();
      await type(nested(view.container, "[data-ui-guided-schema]"), "{ nope");

      let outcome = "";
      await act(async () => {
        outcome = await draft.save();
      });
      expect(outcome).toBe("invalid");
      expect(writes(server, "PATCH", "/user")).toHaveLength(0);
      const after = view.draft();
      expect(after.fieldErrors.guided).toEqual({ "universe.schema": "Invalid JSON" });
      expect(view.container.textContent).toContain("Invalid JSON");
      expect(after.isDirty).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it("resets one prompt-grouping delimiter through the seed reimport command", async () => {
    const view = await mountPage();
    try {
      const input = nested(
        view.container,
        '[data-ui-grouping-field="instruct_grouping.instruct_system_header"]',
      );
      const reset = input.closest("[data-ui-override-field]")?.querySelector("[data-ui-override-reset]");
      expect(reset).not.toBeNull();

      const reads = server.userReads();
      await click(reset ?? null);
      await waitUntil(() => server.userReads() > reads);

      const posts = server.calls.filter((call) => call.url === "/profile/seeds/reimport");
      expect(posts).toHaveLength(1);
      expect(posts[0].body).toEqual({
        ids: ["instruct_grouping"],
        fields: { instruct_grouping: ["instruct_system_header"] },
        mode: "accept",
      });
      // The reset reloads the defaults channel so the field shows server truth.
      expect(server.userReads()).toBeGreaterThan(reads);
    } finally {
      await view.unmount();
    }
  });
});
