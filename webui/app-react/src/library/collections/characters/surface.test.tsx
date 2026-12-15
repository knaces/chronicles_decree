// @vitest-environment happy-dom
// Character library surface (ui-collections-guided.md 6.7, 11.3): one tablist
// and no second heading, one action region, the Extra Lore map, create/save,
// delete, a guided insert that dirties and marks the draft, a remote reload that
// leaves the draft alone, and 500 virtualized rows.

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
import type { Character, UniverseCard } from "../../../api/entities";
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

const KIND = "characters" as LibraryKind;
const SURFACE_ID = "library:characters";

interface Request {
  method: string;
  url: string;
  body: Record<string, unknown> | undefined;
}

interface Server {
  characters: Map<number, Character>;
  universes: Map<string, UniverseCard>;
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

function character(overrides: Partial<Character> = {}): Character {
  return {
    id: 7,
    name: "7L7_Mira",
    note: "Harbor keeper.",
    created_by: "ann",
    version: "1.0",
    persona: false,
    personality: "",
    example: "",
    description: { content: "Description." },
    notes: { content: "Notes.", keyword: { list: ["{{self}}"], fuzzy: true } },
    entries: {},
    images: [],
    tags: ["harbor"],
    config: {},
    source: "user",
    created: "2026-12-13",
    updated_at: 7,
    updated_at_token: "rev-7",
    ...overrides,
  };
}

function makeServer(characters: Character[] = [character()]): Server {
  const server: Server = {
    characters: new Map(),
    universes: new Map(),
    requests: [],
    putStatus: 200,
    seq: 100,
  };
  for (const row of characters) server.characters.set(row.id, row);
  server.universes.set("7L7_Harbor", {
    name: "7L7_Harbor",
    note: "A harbor world.",
    instructions: [],
    post_instructions: [],
    scenarios: [],
    characters: [
      { key: "asha", name: "Asha", description: { content: "" }, notes: { content: "" } },
    ],
  });
  return server;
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
    if (url === "/characters" && method === "GET") {
      return respond({ characters: [...server.characters.values()] });
    }
    if (url === "/characters" && method === "POST") {
      const id = (server.seq += 1);
      const created = {
        ...character(),
        ...(body ?? {}),
        id,
        updated_at: id,
        updated_at_token: `rev-${id}`,
      } as unknown as Character;
      delete (created as { expected_updated_at?: unknown }).expected_updated_at;
      server.characters.set(id, created);
      return respond(created);
    }
    if (url === "/characters/import" && method === "POST") {
      const universe = String(body?.universe ?? "");
      const key = String(body?.key ?? "");
      const card = server.universes.get(universe)?.characters?.find((row) => row.key === key);
      if (!card) return respond({ error: "not found" }, 404);
      const id = (server.seq += 1);
      const imported = {
        ...character(),
        id,
        name: card.name,
        description: card.description,
        notes: card.notes,
        source: `universe:${universe}`,
        updated_at: id,
        updated_at_token: `rev-${id}`,
      };
      server.characters.set(id, imported);
      return respond(imported);
    }
    const characterOne = /^\/characters\/(\d+)$/.exec(url);
    if (characterOne) {
      const id = Number(characterOne[1]);
      const existing = server.characters.get(id);
      if (method === "GET") {
        return existing ? respond(existing) : respond({ error: "not found" }, 404);
      }
      if (method === "PATCH") {
        if (!existing || server.putStatus >= 400) {
          return respond({ error: "not found" }, server.putStatus >= 400 ? server.putStatus : 404);
        }
        const next = {
          ...existing,
          ...(body ?? {}),
          updated_at: (server.seq += 1),
          updated_at_token: `rev-${server.seq}`,
        } as Character;
        delete (next as { expected_updated_at?: unknown }).expected_updated_at;
        server.characters.set(id, next);
        return respond(next);
      }
      if (method === "DELETE") {
        server.characters.delete(id);
        return respond(undefined, 204);
      }
    }
    if (url === "/universes" && method === "GET") {
      return respond({
        universes: [...server.universes.values()].map((row) => ({
          name: row.name,
          note: row.note,
          instruction_sets: 0,
          scenarios: 0,
          source: "user",
        })),
      });
    }
    const universeOne = /^\/universes\/([^/?]+)$/.exec(url);
    if (universeOne && method === "GET") {
      const row = server.universes.get(decodeURIComponent(universeOne[1]));
      return row ? respond(row) : respond({ error: "not found" }, 404);
    }
    if (url.startsWith("/export")) return respond({ kind: "character" });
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

async function choose(root: ParentNode, selector: string, value: string): Promise<void> {
  const node = field<HTMLSelectElement>(root, selector);
  await act(async () => {
    node.value = value;
    node.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await flush();
}

function dialogButton(label: string): HTMLElement {
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
  const scope = dialog ?? document.body;
  const button = [...scope.querySelectorAll<HTMLElement>("button")].find(
    (node) => node.textContent?.trim() === label,
  );
  if (!button) throw new Error(`missing dialog button ${label}`);
  return button;
}

async function openCharacter(shown: Mounted): Promise<void> {
  await waitUntil(
    () => shown.container.querySelector('[data-ui-row-key="7"]') !== null,
  );
  await click(shown.container, '[data-ui-row-key="7"]');
  await waitUntil(() => shown.container.querySelector("[data-ui-character-editor]") !== null);
}

describe("character library surface", () => {
  it("renders one action region, one tablist, and no heading", async () => {
    const shown = await show(makeServer());
    await openCharacter(shown);

    expect(shown.container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
    expect(shown.container.querySelectorAll('[role="tablist"]')).toHaveLength(1);
    expect(
      [...shown.container.querySelectorAll('[role="tab"]')].map((tab) =>
        tab.textContent?.trim(),
      ),
    ).toEqual(["General", "Content", "Extra Lore", "Advanced"]);
    expect(shown.container.querySelector("[data-ui-character-editor] h3")).toBeNull();
    expect(shown.container.querySelector("h3")).toBeNull();
  });

  it("edits extra lore through the two-pane map", async () => {
    const shown = await show(makeServer());
    await openCharacter(shown);

    await clickTab(shown.container, "Extra Lore");
    expect(shown.container.querySelector("[data-ui-lorebook-map]")).not.toBeNull();
    await click(shown.container, "[data-ui-lore-entry-add]");
    expect(
      shown.container.querySelector('[data-ui-lore-entry-row="entry"]'),
    ).not.toBeNull();
  });

  it("creates a character with POST and selects the returned id", async () => {
    const server = makeServer([]);
    const shown = await show(server);
    await waitUntil(
      () => shown.container.querySelector("[data-ui-collection-empty]") !== null,
    );

    await click(shown.container, "[data-collection-add]");
    await waitUntil(
      () => field<HTMLInputElement>(shown.container, "[data-ui-character-name]").value === "",
    );
    await type(shown.container, "[data-ui-character-name]", "Asha");
    await click(shown.container, "[data-ui-save]");
    await waitUntil(() => server.requests.some((request) => request.method === "POST"));
    await waitUntil(() =>
      (shown.container.querySelector("[data-collection-detail-header]")?.textContent ?? "").includes(
        "Asha",
      ),
    );
    await clickTab(shown.container, "General");
    await waitUntil(
      () =>
        field<HTMLInputElement>(shown.container, "[data-ui-character-name]").disabled &&
        field<HTMLInputElement>(shown.container, "[data-ui-character-name]").value === "Asha",
    );

    const post = server.requests.find((request) => request.method === "POST");
    expect(post?.url).toBe("/characters");
    expect(post?.body?.name).toBe("Asha");
    expect(post?.body?.expected_updated_at).toBeUndefined();
    expect(server.characters.size).toBe(1);
  });

  it("deletes the opened character after a confirm", async () => {
    const server = makeServer();
    const shown = await show(server);
    await openCharacter(shown);

    expect(shown.container.querySelector('[data-ui-secondary-command="export-json"]')).not.toBeNull();
    expect(shown.container.querySelector("[data-collection-detail-actions]")).toBeNull();
    await click(shown.container, "[data-ui-action-destructive]");
    await waitUntil(() => document.body.querySelector('[role="dialog"]') !== null);
    await act(async () => {
      dialogButton("Delete").click();
    });
    await flush();
    await waitUntil(() => server.requests.some((request) => request.method === "DELETE"));

    expect(server.characters.size).toBe(0);
    expect(shown.container.querySelector("[data-ui-character-editor]")).toBeNull();
  });

  it("applies a guided character, marks the draft, and clears on Discard", async () => {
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
      const shown = await show(makeServer());
      await openCharacter(shown);

      await click(shown.container, "[data-ui-guided-draft]");
      expect(keys).toEqual(["guided:character:7"]);
      expect(guidedRequestFor("guided:character:7")).toEqual({
        hostSurfaceId: SURFACE_ID,
        hostEntityKey: "7",
        kind: "character",
      });

      const binding = guidedHostFor(`${SURFACE_ID}#7`);
      expect(binding).toBeDefined();
      await act(async () => {
        binding?.apply({
          kind: "character",
          character: character({
            name: "Asha",
            note: "Pilot.",
            description: { content: "Guided description." },
          }),
        });
      });
      await flush();

      expect(shown.container.querySelectorAll("[data-ui-change-marker]").length).toBeGreaterThan(0);
      expect(shown.container.querySelectorAll('[data-ui-guided="true"]').length).toBeGreaterThan(0);
      expect(
        shown.container.querySelector<HTMLButtonElement>("[data-ui-save]")?.disabled,
      ).toBe(false);

      await click(shown.container, "[data-ui-cancel]");
      await waitUntil(() => document.body.querySelector("[data-ui-dialog-discard]") !== null);
      await click(document.body, "[data-ui-dialog-discard]");
      await waitUntil(
        () => shown.container.querySelectorAll("[data-ui-change-marker]").length === 0,
      );
    } finally {
      dispose();
    }
  });

  it("leaves the open draft alone when the list reloads", async () => {
    const server = makeServer();
    const shown = await show(server);
    await openCharacter(shown);

    await clickTab(shown.container, "General");
    await type(shown.container, "[data-ui-character-note]", "Local edit.");
    await act(async () => {
      shown.queryClient.setQueryData(
        ["library", "characters"],
        [character({ note: "Remote note." })],
      );
    });
    await flush();

    expect(field<HTMLInputElement>(shown.container, "[data-ui-character-note]").value).toBe(
      "Local edit.",
    );
  });

  it("imports a universe card and selects the returned id", async () => {
    const server = makeServer();
    const shown = await show(server);
    await waitUntil(() => shown.container.querySelector('[data-ui-row-key="7"]') !== null);

    await click(shown.container, "[data-ui-import-open]");
    await choose(shown.container, "[data-ui-import-universe]", "7L7_Harbor");
    await waitUntil(
      () =>
        field<HTMLSelectElement>(shown.container, "[data-ui-import-character]")
          .options.length > 1,
    );
    await choose(shown.container, "[data-ui-import-character]", "asha");

    await click(shown.container, "[data-ui-import-run]");
    await waitUntil(() =>
      server.requests.some((request) => request.url === "/characters/import"),
    );

    const imported = server.requests.find((request) => request.url === "/characters/import");
    expect(imported?.body).toEqual({ universe: "7L7_Harbor", key: "asha" });
    await waitUntil(() =>
      (shown.container.querySelector("[data-collection-detail-header]")?.textContent ?? "").includes(
        "Asha",
      ),
    );
  });

  it("virtualizes 500 rows", async () => {
    const rows = Array.from({ length: 500 }, (_, index) =>
      character({ id: index + 1, name: `7L7_C${index}` }),
    );
    const shown = await show(makeServer(rows));
    await waitUntil(
      () =>
        shown.container.querySelector("[data-collection-count]")?.textContent ===
        "500 of 500",
    );
    expect(shown.container.querySelector("[data-collection-virtual]")).not.toBeNull();
  });
});

