// @vitest-environment happy-dom
// Universe library surface (ui-collections-guided.md 6.7, 11.3): one action
// region, one section tablist (Form/JSON is a segmented control), the create
// cancel guard, dirty-disabled row actions, child character writes adopting the
// returned token so the parent Save does not 409, a 404 that keeps the draft, a
// guided insert that dirties and marks the draft and clears on Discard, a remote
// list reload that leaves the draft alone, and 0/1/50/500 rows.

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { ModalsProvider } from "@mantine/modals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import type {
  UniverseCard,
  UniverseCharacterCard,
  UniverseSummary,
} from "../../../api/entities";
import { clearDraftRuntime } from "../../../editor/draft-controller";
import { clearDraft } from "../../../editor/draft-store";
import { installEditorLeaveGuard, setLeaving } from "../../../editor/leave-guard";
import { clearTabGuards } from "../../../shell/tabs/dirty-guard";
import { overlayStack } from "../../../shell/overlay-stack";
import type { HostContext } from "../../../host/host-boot";
import { guidedHostFor } from "../../../guided/hosts";
import { bindDocumentWindows } from "../../../windows/document-windows";
import type { WindowManager } from "../../../windows/window-manager";
import type { TabRegistry } from "../../../shell/tabs/registry";
import { guidedRequestFor } from "../../../guided/open";
import { flush, waitUntil } from "../../../test/wait-for";
import { LibraryPageView } from "../../pages/library-page";
import type { LibraryKind } from "../../kinds";
import type { LibrarySurfaceDef } from "../../surface";
import { surface } from "./surface";

// A full-suite run shares the CPU, and the shared `waitUntil` budget is 10 s;
// the per-file budget keeps a genuine hang reportable at 20 s, not 5 s.
vi.setConfig({ testTimeout: 20_000 });

const KIND = "universes" as LibraryKind;
const SURFACE_ID = "library:universes";

interface Request {
  method: string;
  url: string;
  body: Record<string, unknown> | undefined;
}

interface Server {
  cards: Map<string, UniverseCard>;
  sources: Map<string, "user" | "template">;
  requests: Request[];
  putStatus: number;
  seq: number;
}

function respond(body: unknown, status = 200): Response {
  const text = JSON.stringify(body ?? null);
  return {
    ok: status < 400,
    status,
    json: async () => body,
    text: async () => text,
    blob: async () => new Blob([text]),
  } as unknown as Response;
}

function card(overrides: Partial<UniverseCard> = {}): UniverseCard {
  return {
    name: "7L7_Mira",
    note: "A harbor world.",
    created_by: "ann",
    version: "1.0",
    updated_at: "t1",
    tags: ["harbor"],
    instructions: [{ name: "Tone", instructions: "Slow." }],
    post_instructions: [],
    scenarios: [{ name: "Arrival", first_messages: ["Hello."] }],
    characters: [],
    ...overrides,
  };
}

function makeServer(cards: UniverseCard[] = [card()]): Server {
  const server: Server = {
    cards: new Map(),
    sources: new Map(),
    requests: [],
    putStatus: 200,
    seq: 10,
  };
  for (const row of cards) {
    server.cards.set(row.name, row);
    server.sources.set(row.name, "user");
  }
  return server;
}

function summaryOf(server: Server, row: UniverseCard): UniverseSummary {
  return {
    name: row.name,
    note: row.note,
    created_by: row.created_by,
    version: row.version,
    tags: row.tags,
    instruction_sets: row.instructions?.length ?? 0,
    scenarios: row.scenarios?.length ?? 0,
    source: server.sources.get(row.name) ?? "user",
    created: "2026-12-13",
  };
}

function bump(server: Server, row: UniverseCard): UniverseCard {
  row.updated_at = `t${(server.seq += 1)}`;
  return row;
}

function childCard(body: Record<string, unknown>, key: string): UniverseCharacterCard {
  return {
    key,
    name: String(body.name ?? "Card"),
    note: typeof body.note === "string" ? body.note : "",
    description: { content: "" },
    notes: { content: "" },
  };
}

function stubFetch(server: Server): void {
  vi.stubGlobal("fetch", async (input: string, init?: { method?: string; body?: string }) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body: Record<string, unknown> | undefined =
      typeof init?.body === "string"
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : undefined;
    server.requests.push({ method, url, body });

    if (url === "/auth/status") {
      return respond({
        mode: "multi",
        setup_required: false,
        authenticated: true,
        user: { id: 1, username: "ann", role: "user", password_set: true },
      });
    }
    if (url === "/universes" && method === "GET") {
      return respond({
        universes: [...server.cards.values()].map((row) => summaryOf(server, row)),
      });
    }
    const copyMatch = /^\/universes\/([^/?]+)\/copy$/.exec(url);
    if (copyMatch && method === "POST") {
      const source = server.cards.get(decodeURIComponent(copyMatch[1]));
      if (!source) return respond({ error: "not found" }, 404);
      const copied = bump(server, {
        ...source,
        name: `${source.name} COPY`,
        characters: [],
      });
      server.cards.set(copied.name, copied);
      server.sources.set(copied.name, "user");
      return respond(copied);
    }
    const childList = /^\/universes\/([^/?]+)\/characters$/.exec(url);
    if (childList) {
      const name = decodeURIComponent(childList[1]);
      const universe = server.cards.get(name);
      if (!universe) return respond({ error: "not found" }, 404);
      if (method === "POST") {
        const key = `char${server.requests.length}`;
        const character = childCard(body ?? {}, key);
        universe.characters = [...(universe.characters ?? []), character];
        bump(server, universe);
        return respond({ universe, character });
      }
    }
    const childOne = /^\/universes\/([^/?]+)\/characters\/([^/?]+)$/.exec(url);
    if (childOne) {
      const name = decodeURIComponent(childOne[1]);
      const key = decodeURIComponent(childOne[2]);
      const universe = server.cards.get(name);
      if (!universe) return respond({ error: "not found" }, 404);
      const existing = (universe.characters ?? []).find((row) => row.key === key);
      if (!existing) return respond({ error: "not found" }, 404);
      if (method === "PUT") {
        const character = { ...existing, ...childCard(body ?? {}, key) };
        universe.characters = (universe.characters ?? []).map((row) =>
          row.key === key ? character : row,
        );
        bump(server, universe);
        return respond({ universe, character });
      }
      if (method === "DELETE") {
        universe.characters = (universe.characters ?? []).filter((row) => row.key !== key);
        bump(server, universe);
        return respond(undefined, 204);
      }
    }
    const cardMatch = /^\/universes\/([^/?]+)$/.exec(url);
    if (cardMatch) {
      const name = decodeURIComponent(cardMatch[1]);
      const existing = server.cards.get(name);
      if (method === "GET") {
        return existing ? respond(existing) : respond({ error: "not found" }, 404);
      }
      if (method === "PUT") {
        if (server.putStatus >= 400) {
          return respond({ error: "universe not found" }, server.putStatus);
        }
        const next = {
          ...(body ?? {}),
          characters: existing?.characters ?? [],
          updated_at: `t${(server.seq += 1)}`,
        } as unknown as UniverseCard;
        delete (next as { expected_updated_at?: unknown }).expected_updated_at;
        server.cards.set(name, next);
        return respond(next);
      }
      if (method === "DELETE") {
        server.cards.delete(name);
        return respond(undefined, 204);
      }
    }
    if (url.startsWith("/export")) return respond({ kind: "universe" });
    if (url === "/tokens") return respond({ tokens: 42, encoding: "cl100k" });
    return respond({ error: `unexpected ${method} ${url}` }, 500);
  });
}

function fakeHost(): HostContext {
  return {
    uiId: "react",
    client: {} as HostContext["client"],
    rows: new Map(),
    sync: { subscribe: () => () => {}, close: () => {} } as unknown as HostContext["sync"],
    profileName: "ann",
    chatId: null,
    read: async () => {},
  };
}

interface Mounted {
  container: HTMLDivElement;
  root: Root;
  queryClient: QueryClient;
}

async function mount(server: Server): Promise<Mounted> {
  stubFetch(server);
  const surfaces = new Map<LibraryKind, LibrarySurfaceDef>([[KIND, surface]]);
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const pageRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "page",
    component: () => (
      <LibraryPageView host={fakeHost()} kind={KIND} surfaces={surfaces} />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([pageRoute]),
    history: createMemoryHistory({ initialEntries: ["/page"] }),
  });

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <MantineProvider>
        <ModalsProvider>
          <QueryClientProvider client={queryClient}>
            <RouterProvider router={router} />
          </QueryClientProvider>
        </ModalsProvider>
      </MantineProvider>,
    );
  });
  await flush();
  return { container, root, queryClient };
}

let view: Mounted | null = null;
let restoreGuard: (() => void) | null = null;

afterEach(async () => {
  restoreGuard?.();
  restoreGuard = null;
  if (view) {
    await act(async () => {
      view?.root.unmount();
    });
    view.queryClient.clear();
    view.container.remove();
    view = null;
  }
  clearDraft(SURFACE_ID);
  clearDraftRuntime(SURFACE_ID);
  clearTabGuards(SURFACE_ID);
  overlayStack.clear();
  setLeaving(false);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

async function show(server: Server): Promise<Mounted> {
  const mounted = await mount(server);
  view = mounted;
  return mounted;
}

function field<T extends HTMLElement>(root: ParentNode, selector: string): T {
  const node = root.querySelector<HTMLElement>(selector);
  if (node === null) throw new Error(`missing ${selector}`);
  const inner = node.matches("input,textarea,select,button")
    ? node
    : node.querySelector<HTMLElement>("input,textarea,select,button");
  return (inner ?? node) as T;
}

async function click(root: ParentNode, selector: string): Promise<void> {
  const node = root.querySelector<HTMLElement>(selector);
  if (node === null) throw new Error(`missing ${selector}`);
  await act(async () => {
    node.click();
  });
  await flush();
}

async function type(root: ParentNode, selector: string, value: string): Promise<void> {
  const input = field<HTMLInputElement | HTMLTextAreaElement>(root, selector);
  await act(async () => {
    const prototype =
      input instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
}

function tabByLabel(root: ParentNode, label: string): HTMLElement | null {
  return (
    [...root.querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (tab) => tab.textContent?.trim() === label,
    ) ?? null
  );
}

async function clickTab(root: ParentNode, label: string): Promise<void> {
  const tab = tabByLabel(root, label);
  if (!tab) throw new Error(`missing tab ${label}`);
  await act(async () => {
    tab.click();
  });
  await flush();
}

async function switchMode(root: ParentNode, mode: "form" | "json"): Promise<void> {
  const control = root.querySelector<HTMLElement>("[data-ui-universe-mode]");
  if (!control) throw new Error("missing the Form/JSON control");
  const input = control.querySelector<HTMLElement>(`input[value="${mode}"]`);
  if (input) {
    await act(async () => {
      input.click();
    });
  } else {
    const label = [...control.querySelectorAll<HTMLElement>("label,button")].find(
      (node) => node.textContent?.trim().toLowerCase() === mode,
    );
    if (!label) throw new Error(`missing the ${mode} segment`);
    await act(async () => {
      label.click();
    });
  }
  await flush();
}

function requestsOf(server: Server, method: string, pattern: RegExp): Request[] {
  return server.requests.filter((request) => request.method === method && pattern.test(request.url));
}

describe("universe library surface", () => {
  it("renders one action region, one tablist, and no second title", async () => {
    const shown = await show(makeServer());
    await waitUntil(() => shown.container.querySelector("[data-ui-universe-editor]") !== null);

    expect(shown.container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
    expect(shown.container.querySelectorAll('[role="tablist"]')).toHaveLength(1);
    const tabs = [...shown.container.querySelectorAll('[role="tab"]')].map((tab) =>
      tab.textContent?.trim(),
    );
    expect(tabs).toEqual(["General", "Lorebook", "Images", "Characters", "Regex"]);
    expect(shown.container.querySelector("[data-ui-universe-editor] h3")).toBeNull();
    expect(shown.container.querySelector("[data-ui-editor-title]")?.textContent).toBe(
      "Universes",
    );
  });

  it("keeps Form/JSON a segmented control, not a tab, and blocks invalid JSON", async () => {
    const server = makeServer();
    const shown = await show(server);
    await waitUntil(() => shown.container.querySelector("[data-ui-universe-editor]") !== null);

    await switchMode(shown.container, "json");
    expect(shown.container.querySelectorAll('[role="tablist"]')).toHaveLength(1);
    expect(tabByLabel(shown.container, "Form")).toBeNull();
    expect(tabByLabel(shown.container, "JSON")).toBeNull();
    expect(
      shown.container.querySelector('[data-ui-universe-json="instructions"]'),
    ).not.toBeNull();

    const putsBefore = requestsOf(server, "PUT", /^\/universes\//).length;
    await type(shown.container, '[data-ui-universe-json="instructions"]', "{not json");
    await click(shown.container, "[data-ui-save]");
    expect(shown.container.querySelector("[data-ui-universe-json-error]")).not.toBeNull();
    expect(requestsOf(server, "PUT", /^\/universes\//)).toHaveLength(putsBefore);

    await type(shown.container, '[data-ui-universe-json="instructions"]', "[]");
    expect(shown.container.querySelector("[data-ui-universe-json-error]")).toBeNull();
  });

  it("guards create Cancel and returns to the previous selection", async () => {
    restoreGuard = installEditorLeaveGuard();
    const shown = await show(makeServer());
    await waitUntil(() => shown.container.querySelector("[data-ui-universe-editor]") !== null);

    await click(shown.container, "[data-collection-add]");
    await waitUntil(
      () => field<HTMLInputElement>(shown.container, "[data-ui-universe-name]").value === "",
    );
    await type(shown.container, "[data-ui-universe-name]", "New World");
    await click(shown.container, "[data-ui-cancel]");
    await waitUntil(
      () => document.body.querySelector("[data-ui-dialog-discard]") !== null,
    );
    await click(document.body, "[data-ui-dialog-discard]");
    await waitUntil(
      () =>
        field<HTMLInputElement>(shown.container, "[data-ui-universe-name]").value ===
          "Mira" &&
        field<HTMLInputElement>(shown.container, "[data-ui-universe-name]").disabled,
    );
  });

  it("omits the secondary commands and Delete while the draft is dirty", async () => {
    const shown = await show(makeServer());
    await waitUntil(() => shown.container.querySelector("[data-ui-universe-editor]") !== null);
    expect(shown.container.querySelector('[data-ui-secondary-command="duplicate"]')).not.toBeNull();
    expect(shown.container.querySelector("[data-ui-action-destructive]")).not.toBeNull();
    expect(shown.container.querySelector("[data-collection-detail-actions]")).toBeNull();

    await type(shown.container, "[data-ui-universe-note]", "Changed locally.");
    expect(shown.container.querySelector('[data-ui-secondary-command="duplicate"]')).toBeNull();
    expect(shown.container.querySelector("[data-ui-action-destructive]")).toBeNull();
    expect(shown.container.querySelector("[data-collection-detail-actions]")).toBeNull();
  });

  it("edits card lorebook entries in the card draft", async () => {
    const shown = await show(makeServer());
    await waitUntil(() => shown.container.querySelector("[data-ui-universe-editor]") !== null);

    await clickTab(shown.container, "Lorebook");
    expect(shown.container.querySelector("[data-ui-lorebook-map]")).not.toBeNull();
    await click(shown.container, "[data-ui-lore-entry-add]");
    expect(
      shown.container.querySelector('[data-ui-lore-entry-row="entry"]'),
    ).not.toBeNull();
  });

  it("merges a child character write and adopts its token for the parent Save", async () => {
    const server = makeServer();
    const shown = await show(server);
    await waitUntil(() => shown.container.querySelector("[data-ui-universe-editor]") !== null);

    await clickTab(shown.container, "Characters");
    expect(shown.container.querySelectorAll('[role="tablist"]')).toHaveLength(1);
    await click(shown.container, "[data-ui-card-new]");
    await waitUntil(() => shown.container.querySelector("[data-ui-card-editor]") !== null);
    await type(shown.container, "[data-ui-character-name]", "Asha");
    await click(shown.container, "[data-ui-card-save]");
    await waitUntil(() => requestsOf(server, "POST", /\/characters$/).length === 1);
    await waitUntil(() => (server.cards.get("7L7_Mira")?.characters?.length ?? 0) === 1);

    const adopted = server.cards.get("7L7_Mira")?.updated_at ?? "";
    await clickTab(shown.container, "General");
    await type(shown.container, "[data-ui-universe-note]", "Parent edit.");
    await click(shown.container, "[data-ui-save]");
    await waitUntil(() => requestsOf(server, "PUT", /^\/universes\/[^/?]+$/).length === 1);

    const put = requestsOf(server, "PUT", /^\/universes\/[^/?]+$/)[0];
    expect(put?.body?.expected_updated_at).toBe(adopted);
    expect(put?.body?.characters).toBeUndefined();
  });

  it("keeps the draft when Save returns 404 and never recreates the card", async () => {
    const server = makeServer();
    server.putStatus = 404;
    const shown = await show(server);
    await waitUntil(() => shown.container.querySelector("[data-ui-universe-editor]") !== null);

    await type(shown.container, "[data-ui-universe-note]", "Survives the 404.");
    await click(shown.container, "[data-ui-save]");
    await waitUntil(() => shown.container.querySelector('[data-ui-alert="error"]') !== null);

    expect(field<HTMLInputElement>(shown.container, "[data-ui-universe-note]").value).toBe(
      "Survives the 404.",
    );
    expect(requestsOf(server, "POST", /^\/universes$/)).toHaveLength(0);
    expect(server.cards.has("7L7_Mira")).toBe(true);
  });

  it("applies a guided scenario to the draft, marks it, and clears on Discard", async () => {
    restoreGuard = installEditorLeaveGuard();
    const keys: string[] = [];
    const dispose = bindDocumentWindows({
      manager: {
        open: (key: string): "opened" => {
          keys.push(key);
          return "opened";
        },
        close: async () => {},
        snapshot: () => ({ open: [], host: {} }),
        subscribe: () => () => {},
      } as unknown as WindowManager,
      tabs: { register: () => () => {} } as unknown as TabRegistry,
    });
    try {
      const server = makeServer();
      const shown = await show(server);
      await waitUntil(() => shown.container.querySelector("[data-ui-universe-editor]") !== null);

      await click(shown.container, "[data-ui-guided-draft]");
      expect(keys).toEqual(["guided:universe:7L7_Mira"]);
      expect(guidedRequestFor("guided:universe:7L7_Mira")).toEqual({
        hostSurfaceId: SURFACE_ID,
        hostEntityKey: "7L7_Mira",
        kind: "universe",
      });

      const binding = guidedHostFor(`${SURFACE_ID}#7L7_Mira`);
      expect(binding).toBeDefined();
      await act(async () => {
        binding?.apply({ kind: "scenario", scenario: { name: "Night Shift" } });
      });
      await flush();

      expect(shown.container.querySelectorAll("[data-ui-change-marker]").length).toBeGreaterThan(0);
      expect(shown.container.querySelectorAll('[data-ui-guided="true"]').length).toBeGreaterThan(0);
      expect(
        shown.container.querySelector<HTMLButtonElement>("[data-ui-save]")?.disabled,
      ).toBe(false);

      // A successful host Save clears the guided markers with the baseline.
      await click(shown.container, "[data-ui-save]");
      await waitUntil(() => requestsOf(server, "PUT", /^\/universes\/[^/?]+$/).length === 1);
      await waitUntil(
        () => shown.container.querySelectorAll("[data-ui-change-marker]").length === 0,
      );

      await act(async () => {
        binding?.apply({ kind: "scenario", scenario: { name: "Dawn" } });
      });
      await flush();
      expect(shown.container.querySelectorAll("[data-ui-change-marker]").length).toBeGreaterThan(0);

      await click(shown.container, "[data-ui-cancel]");
      await waitUntil(() => document.body.querySelector("[data-ui-dialog-discard]") !== null);
      await click(document.body, "[data-ui-dialog-discard]");
      await waitUntil(
        () => shown.container.querySelectorAll("[data-ui-change-marker]").length === 0,
      );
      expect(
        shown.container.querySelector<HTMLButtonElement>("[data-ui-save]")?.disabled,
      ).toBe(true);
    } finally {
      dispose();
    }
  });

  it("leaves the open draft alone when the list reloads", async () => {
    const server = makeServer();
    const shown = await show(server);
    await waitUntil(() => shown.container.querySelector("[data-ui-universe-editor]") !== null);

    await type(shown.container, "[data-ui-universe-note]", "Local edit.");
    await act(async () => {
      shown.queryClient.setQueryData(
        ["library", "universes"],
        [
          {
            name: "7L7_Mira",
            note: "Remote note.",
            instruction_sets: 1,
            scenarios: 1,
            source: "user",
            tags: ["harbor"],
            created: "2026-12-13",
          },
        ],
      );
    });
    await flush();

    expect(field<HTMLInputElement>(shown.container, "[data-ui-universe-note]").value).toBe(
      "Local edit.",
    );
  });

  it.each([0, 1, 50, 500])("renders %i rows with the base count", async (count) => {
    const cards = Array.from({ length: count }, (_, index) =>
      card({ name: `7L7_World${index}`, note: `World ${index}` }),
    );
    const shown = await show(makeServer(cards));
    await waitUntil(
      () =>
        shown.container.querySelector("[data-collection-count]")?.textContent ===
        `${count} of ${count}`,
    );

    if (count > 50) {
      expect(shown.container.querySelector("[data-collection-virtual]")).not.toBeNull();
    } else if (count > 0) {
      expect(shown.container.querySelector("[data-collection-rows]")).not.toBeNull();
    }
    if (count === 0) {
      expect(shown.container.querySelector("[data-ui-collection-empty]")).not.toBeNull();
    }

    await act(async () => {
      shown.root.unmount();
    });
    shown.queryClient.clear();
    shown.container.remove();
    view = null;
    clearDraft(SURFACE_ID);
    clearDraftRuntime(SURFACE_ID);
    clearTabGuards(SURFACE_ID);
  });
});

