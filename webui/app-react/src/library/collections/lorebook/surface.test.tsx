// @vitest-environment happy-dom
// The lorebook library surface (ui-collections-guided.md 6.5, 8.1, 11.3): three
// panes with one scroll owner each, the composite book/entry keys, the open vs
// non-open enable switch, serial bulk enable with partial failure and one book
// reload, no bulk delete, immutable entry names, one attachment PATCH per
// action, the clear-book confirm counts, the compact three-level Back with the
// guard, and 500 virtualized entries.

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
import type { LorebookBook, LorebookSpec, LorebookType } from "../../../api/entities";
import { clearDraftRuntime } from "../../../editor/draft-controller";
import { clearDraft } from "../../../editor/draft-store";
import { installEditorLeaveGuard } from "../../../editor/leave-guard";
import { overlayStack } from "../../../shell/overlay-stack";
import { setLeaving } from "../../../editor/leave-guard";
import { clearTabGuards } from "../../../shell/tabs/dirty-guard";
import type { HostContext } from "../../../host/host-boot";
import { LibraryPageView } from "../../pages/library-page";
import type { LibraryKind } from "../../kinds";
import type { LibrarySurfaceDef } from "../../surface";
import {
  bookKeyOf,
  entryKeyOf,
  parseBookKey,
  parseEntryKey,
} from "./rows";
import { flush, waitUntil } from "../../../test/wait-for";
import { surface } from "./surface";

// A full-suite run shares the CPU, and the shared `waitUntil` budget is 10 s;
// the per-file budget keeps a genuine hang reportable at 20 s, not 5 s.
vi.setConfig({ testTimeout: 20_000 });

const KIND = "lorebook" as LibraryKind;
const SURFACE_ID = "library:lorebook";

interface Request {
  method: string;
  url: string;
  body: unknown;
}

interface ServerBook {
  type: LorebookType;
  id: string;
  name: string;
  entries: Record<string, LorebookSpec>;
  created_by?: string;
  updated_at_token?: string;
}

interface Server {
  books: ServerBook[];
  chatRefs: string[];
  failEntryPuts: Set<string>;
  failChatPatch: boolean;
  requests: Request[];
}

function respond(body: unknown, status = 200): Response {
  const text = JSON.stringify(body);
  return {
    ok: status < 400,
    status,
    json: async () => body,
    text: async () => text,
  } as unknown as Response;
}

function spec(overrides: Partial<LorebookSpec> = {}): LorebookSpec {
  return {
    description: "Entry text.",
    enabled: true,
    match: { keyword: { list: [], fuzzy: true }, score_match: { enabled: true } },
    scope: { chat: true, active_party: true },
    ...overrides,
  };
}

function book(
  type: LorebookType,
  id: string,
  entries: Record<string, LorebookSpec> = {},
): ServerBook {
  return {
    type,
    id,
    name: id,
    entries,
    updated_at_token: type === "user" ? "rev-1" : "",
  };
}

function makeServer(books: ServerBook[], chatRefs: string[] = []): Server {
  return {
    books,
    chatRefs,
    failEntryPuts: new Set(),
    failChatPatch: false,
    requests: [],
  };
}

function asBookList(server: Server): LorebookBook[] {
  return server.books.map((row) => ({
    type: row.type,
    id: row.id,
    name: row.name,
    count: Object.keys(row.entries).length,
    entries: row.entries,
    ...(row.created_by === undefined ? {} : { created_by: row.created_by }),
  }));
}

function findBook(server: Server, params: URLSearchParams): ServerBook | undefined {
  const type = params.get("scope");
  const id = params.get("lorebook");
  return server.books.find((row) => row.type === type && row.id === id);
}

function stubFetch(server: Server): void {
  vi.stubGlobal("fetch", async (input: string, init?: { method?: string; body?: string }) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    server.requests.push({ method, url, body });

    if (url === "/auth/status") {
      return respond({
        mode: "single",
        setup_required: false,
        authenticated: true,
        user: { id: 1, username: "ann", role: "admin", password_set: true },
      });
    }
    if (url === "/tokens") return respond({ tokens: 42, encoding: "cl100k_base" });
    if (url === "/lorebooks" || url.startsWith("/lorebooks?")) {
      return respond({ books: asBookList(server) });
    }
    if (url === "/lorebook/entry/compress/preview") {
      return respond({ compressed: "short", rate: 0.65 });
    }
    if (url.startsWith("/lorebook/entry?")) {
      const params = new URL(url, "http://localhost").searchParams;
      const target = findBook(server, params);
      const name = params.get("entry") ?? "";
      if (target === undefined) return respond({ error: "no book" }, 404);
      if (method === "PUT") {
        if (server.failEntryPuts.has(name)) {
          return respond({ error: `write refused for ${name}` }, 500);
        }
        target.entries = { ...target.entries, [name]: body as LorebookSpec };
        return respond({
          id: 1,
          name,
          type: target.type,
          book: target.id,
          ...(body as LorebookSpec),
          updated_at_token: target.type === "user" ? "rev-2" : "",
        });
      }
      if (method === "POST") {
        target.entries = { ...target.entries, [name]: body as LorebookSpec };
        return respond({
          id: 1,
          name,
          type: target.type,
          book: target.id,
          ...(body as LorebookSpec),
          updated_at_token: target.type === "user" ? "rev-2" : "",
        });
      }
      if (method === "DELETE") {
        const next = { ...target.entries };
        delete next[name];
        target.entries = next;
        return respond(undefined, 204);
      }
    }
    if (url.startsWith("/lorebook?")) {
      const params = new URL(url, "http://localhost").searchParams;
      const target = findBook(server, params);
      if (target === undefined) return respond({ error: "no book" }, 404);
      if (method === "DELETE") {
        server.books = server.books.filter((row) => row !== target);
        return respond(undefined, 204);
      }
      if (method === "POST") {
        server.books = [...server.books, book(target.type, target.id)];
        return respond({ ...target, entries: {} });
      }
      return respond({
        type: target.type,
        id: target.id,
        name: target.name,
        entries: target.entries,
        ...(target.created_by === undefined ? {} : { created_by: target.created_by }),
        updated_at_token: target.type === "user" ? "rev-1" : "",
      });
    }
    if (url.startsWith("/lorebook") && method === "POST") {
      // Create a user book: `POST /lorebook?scope=user&lorebook=<name>`.
      const params = new URL(url, "http://localhost").searchParams;
      const id = params.get("lorebook") ?? "7L7_New";
      const created = book("user", id);
      server.books = [...server.books, created];
      return respond({ type: "user", id, name: id, entries: {} });
    }
    if (url === "/chats/1" && method === "GET") {
      return respond({ lorebook_refs: server.chatRefs });
    }
    if (url === "/chats/1" && method === "PATCH") {
      if (server.failChatPatch) return respond({ error: "patch refused" }, 500);
      const patch = (body ?? {}) as { lorebook_refs?: string[] };
      server.chatRefs = patch.lorebook_refs ?? [];
      return respond({ lorebook_refs: server.chatRefs });
    }
    if (url.startsWith("/export")) return respond({ kind: "lorebook" });
    return respond({ error: `unexpected ${method} ${url}` }, 500);
  });
}

function fakeHost(chatId: string | null = null): HostContext {
  return {
    uiId: "react",
    client: {} as HostContext["client"],
    rows: new Map(),
    sync: { subscribe: () => () => {}, close: () => {} } as unknown as HostContext["sync"],
    profileName: "ann",
    chatId,
    read: async () => {},
  };
}

interface Mounted {
  container: HTMLDivElement;
  root: Root;
  queryClient: QueryClient;
}

async function mount(server: Server, chatId: string | null = null): Promise<Mounted> {
  stubFetch(server);
  const surfaces = new Map<LibraryKind, LibrarySurfaceDef>([[KIND, surface]]);
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const pageRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "page",
    component: () => (
      <LibraryPageView host={fakeHost(chatId)} kind={KIND} surfaces={surfaces} />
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

function show(server: Server, chatId: string | null = null): Promise<Mounted> {
  return mount(server, chatId).then((mounted) => {
    view = mounted;
    return mounted;
  });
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

function menuItem(label: string): HTMLButtonElement {
  const matches = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).filter(
    (button) => (button.textContent ?? "").trim() === label,
  );
  const last = matches[matches.length - 1];
  if (last === undefined) throw new Error(`menu item "${label}" missing`);
  return last;
}

async function clickMenuItem(label: string): Promise<void> {
  await act(async () => {
    menuItem(label).click();
  });
  await flush();
}

function levelOf(container: HTMLElement): string | null {
  return container.querySelector("[data-ui-lorebook-level]")?.getAttribute("data-ui-lorebook-level") ??
    null;
}

function entryRow(container: HTMLElement, name: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-ui-lorebook-entry-row="${name}"]`);
}

const NOTES = book("user", "7L7_Notes", {
  Greeting: spec({ description: "Hello there." }),
  Lore: spec({ description: "World lore.", enabled: true }),
});

describe("lorebook keys", () => {
  it("round-trips the composite book and entry keys", () => {
    expect(bookKeyOf("user", "7L7_Notes")).toBe("book:user:7L7_Notes");
    expect(parseBookKey("book:user:7L7_Notes")).toEqual({ type: "user", id: "7L7_Notes" });
    expect(entryKeyOf("book:user:7L7_Notes", "Greeting")).toBe(
      "entry:book:user:7L7_Notes:Greeting",
    );
    expect(parseEntryKey("entry:book:user:7L7_Notes:Greeting")).toEqual({
      bookKey: "book:user:7L7_Notes",
      name: "Greeting",
    });
    expect(parseEntryKey("entry:book:user:7L7_Notes:new")).toEqual({
      bookKey: "book:user:7L7_Notes",
      name: "new",
    });
    expect(parseBookKey("book:other:x")).toBeNull();
    expect(parseEntryKey("book:user:x")).toBeNull();
  });
});

describe("lorebook library surface", { timeout: 20000 }, () => {
  it("renders three panes with one scroll owner each", async () => {
    const server = makeServer([NOTES]);
    const shown = await show(server);
    await waitUntil(() => shown.container.querySelector("[data-ui-lorebook-pane]") !== null);

    expect(shown.container.querySelectorAll('[data-ui-lorebook-pane="books"]')).toHaveLength(1);
    expect(shown.container.querySelectorAll('[data-ui-lorebook-pane="entries"]')).toHaveLength(1);
    expect(shown.container.querySelectorAll('[data-ui-lorebook-pane="editor"]')).toHaveLength(1);
    expect(shown.container.querySelectorAll("[data-ui-lorebook-book-scroll]")).toHaveLength(1);
    expect(shown.container.querySelectorAll("[data-ui-lorebook-entry-scroll]")).toHaveLength(1);
    expect(shown.container.querySelectorAll("[data-collection-detail-body]")).toHaveLength(1);
    expect(shown.container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
  });

  it("selects a book then an entry and loads the entry channel", async () => {
    const server = makeServer([NOTES]);
    const shown = await show(server);
    await waitUntil(
      () => shown.container.querySelector('[data-ui-row-key="book:user:7L7_Notes"]') !== null,
    );

    await click(shown.container, '[data-ui-row-key="book:user:7L7_Notes"]');
    await waitUntil(() => shown.container.textContent?.includes("Greeting") === true);
    expect(entryRow(shown.container, "Greeting")).not.toBeNull();

    await click(shown.container, '[data-ui-lorebook-entry-row="Greeting"]');
    await waitUntil(
      () =>
        shown.container.querySelector("[data-ui-lorebook-entry-name]") !== null &&
        field<HTMLInputElement>(shown.container, "[data-ui-lorebook-entry-name]").value ===
          "Greeting",
    );
    expect(shown.container.querySelector('[data-ui-secondary-command="duplicate"]')).not.toBeNull();
    expect(shown.container.querySelector("[data-ui-action-destructive]")).not.toBeNull();
    expect(shown.container.querySelector("[data-collection-detail-actions]")).toBeNull();
    expect(
      server.requests.some(
        (request) =>
          request.method === "GET" &&
          request.url === "/lorebook?scope=user&lorebook=7L7_Notes",
      ),
    ).toBe(true);
  });

  it("edits the open entry's switch in the draft and commands any other row", async () => {
    const server = makeServer([NOTES]);
    const shown = await show(server);
    await waitUntil(
      () => shown.container.querySelector('[data-ui-row-key="book:user:7L7_Notes"]') !== null,
    );
    await click(shown.container, '[data-ui-row-key="book:user:7L7_Notes"]');
    await waitUntil(() => entryRow(shown.container, "Greeting") !== null);
    await click(shown.container, '[data-ui-lorebook-entry-row="Greeting"]');
    await waitUntil(() => shown.container.querySelector("[data-ui-lorebook-entry-description]") !== null);

    await type(shown.container, "[data-ui-lorebook-entry-description]", "Edited text.");

    const openRow = entryRow(shown.container, "Greeting");
    expect(openRow).not.toBeNull();
    const openSwitch = field<HTMLInputElement>(
      openRow as HTMLElement,
      "[data-ui-lorebook-entry-toggle] input",
    );
    await act(async () => {
      openSwitch.click();
    });
    await flush();
    expect(
      server.requests.filter((request) => request.method === "PUT" && request.url.includes("/lorebook/entry")).length,
    ).toBe(0);
    expect(
      field<HTMLInputElement>(
        entryRow(shown.container, "Greeting") as HTMLElement,
        "[data-ui-lorebook-entry-toggle] input",
      ).checked,
    ).toBe(false);

    const otherRow = entryRow(shown.container, "Lore");
    expect(otherRow).not.toBeNull();
    const otherSwitch = field<HTMLInputElement>(
      otherRow as HTMLElement,
      "[data-ui-lorebook-entry-toggle] input",
    );
    await act(async () => {
      otherSwitch.click();
    });
    await flush();
    const puts = server.requests.filter(
      (request) => request.method === "PUT" && request.url.includes("/lorebook/entry"),
    );
    expect(puts).toHaveLength(1);
    expect(puts[0]?.url).toContain("entry=Lore");
    expect((puts[0]?.body as LorebookSpec).enabled).toBe(false);
  });

  it("runs a serial bulk enable with partial failure and one book reload", async () => {
    const server = makeServer([
      book("user", "7L7_Notes", {
        A: spec(),
        B: spec(),
        C: spec(),
      }),
    ]);
    server.failEntryPuts = new Set(["B"]);
    const shown = await show(server);
    await waitUntil(
      () => shown.container.querySelector('[data-ui-row-key="book:user:7L7_Notes"]') !== null,
    );
    await click(shown.container, '[data-ui-row-key="book:user:7L7_Notes"]');
    await waitUntil(() => entryRow(shown.container, "A") !== null);

    const checks = shown.container.querySelectorAll<HTMLInputElement>(
      "[data-ui-lorebook-entry-check]",
    );
    expect(checks.length).toBeGreaterThanOrEqual(2);
    await act(async () => {
      checks[0]?.click();
      checks[1]?.click();
    });
    await flush();

    const reloadsBefore = server.requests.filter(
      (request) => request.method === "GET" && request.url.startsWith("/lorebook?"),
    ).length;

    await click(shown.container, "[data-ui-lorebook-bulk-disable]");
    await waitUntil(
      () => shown.container.querySelector("[data-ui-lorebook-bulk-failure]") !== null,
    );

    expect(shown.container.querySelector("[data-ui-lorebook-bulk-failure]")?.textContent).toContain(
      "Updated 1 of 2 entries. Failed: B.",
    );
    const reloadsAfter = server.requests.filter(
      (request) => request.method === "GET" && request.url.startsWith("/lorebook?"),
    ).length;
    expect(reloadsAfter - reloadsBefore).toBe(1);
    expect(server.books[0]?.entries.A?.enabled).toBe(false);
    // No bulk delete: the bar offers enable/disable only.
    const bulkButtons = Array.from(
      shown.container.querySelectorAll<HTMLButtonElement>("[data-ui-lorebook-bulk] button"),
    ).map((button) => (button.textContent ?? "").trim());
    expect(bulkButtons).not.toContain("Delete");
    expect(bulkButtons).not.toContain("Delete entries");
  });

  it("keeps an existing entry's name immutable and saves under the same name", async () => {
    const server = makeServer([NOTES]);
    const shown = await show(server);
    await waitUntil(
      () => shown.container.querySelector('[data-ui-row-key="book:user:7L7_Notes"]') !== null,
    );
    await click(shown.container, '[data-ui-row-key="book:user:7L7_Notes"]');
    await waitUntil(() => entryRow(shown.container, "Greeting") !== null);
    await click(shown.container, '[data-ui-lorebook-entry-row="Greeting"]');
    await waitUntil(() => shown.container.querySelector("[data-ui-lorebook-entry-name]") !== null);

    const name = field<HTMLInputElement>(shown.container, "[data-ui-lorebook-entry-name]");
    expect(name.disabled).toBe(true);

    await type(shown.container, "[data-ui-lorebook-entry-description]", "Saved text.");
    await click(shown.container, "[data-ui-save]");
    await waitUntil(() =>
      server.requests.some(
        (request) => request.method === "PUT" && request.url.includes("entry=Greeting"),
      ),
    );
    const puts = server.requests.filter((request) => request.method === "PUT");
    expect(puts).toHaveLength(1);
    expect(puts[0]?.url).toContain("entry=Greeting");
    expect((puts[0]?.body as LorebookSpec).description).toBe("Saved text.");
    // The envelope fields never travel back in the write body.
    expect((puts[0]?.body as Record<string, unknown>).name).toBeUndefined();
    expect((puts[0]?.body as Record<string, unknown>).id).toBeUndefined();
  });

  it("writes one attachment PATCH per action and restores the chips on failure", async () => {
    const server = makeServer(
      [book("user", "7L7_A"), book("user", "7L7_B")],
      ["7L7_A"],
    );
    const shown = await show(server, "1");
    await waitUntil(() => shown.container.querySelector("[data-ui-lorebook-attachments]") !== null);

    await click(shown.container, '[data-ui-lorebook-attach="7L7_B"]');
    await waitUntil(() => server.chatRefs.length === 2);
    expect(server.chatRefs).toEqual(["7L7_A", "7L7_B"]);
    expect(
      server.requests.filter((request) => request.method === "PATCH" && request.url === "/chats/1"),
    ).toHaveLength(1);

    await click(shown.container, '[data-ui-lorebook-detach="7L7_A"]');
    await waitUntil(() => server.chatRefs.length === 1);
    expect(server.chatRefs).toEqual(["7L7_B"]);

    server.failChatPatch = true;
    await click(shown.container, '[data-ui-lorebook-detach="7L7_B"]');
    await waitUntil(
      () => shown.container.querySelector("[data-ui-lorebook-attachments-error]") !== null,
    );
    expect(
      shown.container.querySelector('[data-ui-lorebook-attachment="7L7_B"]'),
    ).not.toBeNull();
  });

  it("confirms the entry count before clearing or deleting a book", async () => {
    const server = makeServer([
      book("user", "7L7_Notes", { A: spec(), B: spec(), C: spec() }),
      book("chat", "1", { X: spec(), Y: spec() }),
    ]);
    const shown = await show(server);
    await waitUntil(
      () => shown.container.querySelector('[data-ui-row-key="book:user:7L7_Notes"]') !== null,
    );

    await click(shown.container, '[data-ui-row-key="book:user:7L7_Notes"]');
    await waitUntil(() => shown.container.querySelector("[data-ui-lorebook-book-actions]") !== null);
    await click(shown.container, "[data-ui-lorebook-book-actions]");
    await clickMenuItem("Delete book");
    expect(document.body.textContent).toContain("and its 3 entries");
    await type(document.body, "[data-ui-confirm-input]", "7L7_Notes");
    await act(async () => {
      menuItem("Delete").click();
    });
    await flush();
    expect(
      server.requests.some(
        (request) =>
          request.method === "DELETE" && request.url.startsWith("/lorebook?scope=user"),
      ),
    ).toBe(true);
    // The user book is gone from the list.
    await waitUntil(
      () => shown.container.querySelector('[data-ui-row-key="book:user:7L7_Notes"]') === null,
    );

    await click(shown.container, '[data-ui-row-key="book:chat:1"]');
    await waitUntil(() => shown.container.querySelector("[data-ui-lorebook-book-actions]") !== null);
    await click(shown.container, "[data-ui-lorebook-book-actions]");
    await clickMenuItem("Clear book");
    expect(document.body.textContent).toContain("Clear 2 entries from");
    await act(async () => {
      menuItem("Clear").click();
    });
    await flush();
    expect(
      server.requests.some(
        (request) =>
          request.method === "DELETE" && request.url.startsWith("/lorebook?scope=chat"),
      ),
    ).toBe(true);
  });

  it("walks the three compact levels and guards Back while dirty", async () => {
    const widthDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "clientWidth",
    );
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get: () => 500,
    });
    restoreGuard = installEditorLeaveGuard();
    const server = makeServer([NOTES]);
    try {
      const shown = await show(server);
      await waitUntil(() => shown.container.querySelector("[data-ui-lorebook-compact]") !== null);
      expect(levelOf(shown.container)).toBe("books");

      await click(shown.container, '[data-ui-row-key="book:user:7L7_Notes"]');
      await waitUntil(() => levelOf(shown.container) === "entries");
      expect(shown.container.querySelector("[data-ui-lorebook-back]")).not.toBeNull();

      await click(shown.container, '[data-ui-lorebook-entry-row="Greeting"]');
      await waitUntil(() => levelOf(shown.container) === "editor");
      expect(shown.container.querySelector("[data-collection-detail-back]")).not.toBeNull();

      await type(shown.container, "[data-ui-lorebook-entry-description]", "Dirty text.");
      await click(shown.container, "[data-collection-detail-back]");
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      // The guard sheet holds the editor open.
      expect(levelOf(shown.container)).toBe("editor");
      await act(async () => {
        menuItem("Discard").click();
      });
      await waitUntil(() => levelOf(shown.container) === "entries");

      await click(shown.container, "[data-ui-lorebook-back]");
      await waitUntil(() => levelOf(shown.container) === "books");
    } finally {
      if (widthDescriptor) {
        Object.defineProperty(HTMLElement.prototype, "clientWidth", widthDescriptor);
      }
    }
  });

  it("virtualizes a 500-entry book and keeps the rendered rows bounded", async () => {
    const entries: Record<string, LorebookSpec> = {};
    for (let index = 0; index < 500; index += 1) {
      entries[`entry-${String(index).padStart(3, "0")}`] = spec({ description: `Text ${index}` });
    }
    const heightDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "clientHeight",
    );
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get(this: HTMLElement) {
        if (this.hasAttribute("data-ui-lorebook-entry-scroll")) return 400;
        return heightDescriptor?.get ? (heightDescriptor.get.call(this) as number) : 0;
      },
    });
    const server = makeServer([book("user", "7L7_Big", entries)]);
    try {
      const shown = await show(server);
      await waitUntil(
        () => shown.container.querySelector('[data-ui-row-key="book:user:7L7_Big"]') !== null,
      );
      await click(shown.container, '[data-ui-row-key="book:user:7L7_Big"]');
      await waitUntil(
        () => shown.container.querySelector("[data-ui-lorebook-virtual]") !== null,
      );
      const rendered = shown.container.querySelectorAll("[data-ui-lorebook-entry-row]").length;
      expect(rendered).toBeGreaterThan(0);
      expect(rendered).toBeLessThan(500);
      expect(rendered).toBeLessThanOrEqual(400 / 56 + 2 * 6 + 2);
    } finally {
      if (heightDescriptor) {
        Object.defineProperty(HTMLElement.prototype, "clientHeight", heightDescriptor);
      }
    }
  });
});
