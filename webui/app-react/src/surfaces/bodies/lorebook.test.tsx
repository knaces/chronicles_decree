// @vitest-environment happy-dom
// The `lorebook` window/popout body (ui-remaining-surfaces.md 9.10, 13 Phase 7,
// O-10): P4B's three-pane workspace mounted outside the library page, pinned to
// the chat in the one instance key, with an in-place empty state for a key that
// has no numeric chat and with the draft/guard identity every close gate reads.
//
// The close assertions use the real seams rather than a dialog: `TabRegistry.close`
// is what `WindowManager.close` ends in, `windowActions` is the window menu, and
// `openSurface` is the programmatic popout entry, so the guard id is proven at
// the three places that consume it.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import type { LorebookBook, LorebookSpec, LorebookType } from "../../api/entities";
import { ChatQueryProvider, getChatQueryClient } from "../../chat/data/query-client";
import { clearDraftRuntime } from "../../editor/draft-controller";
import { clearDraft } from "../../editor/draft-store";
import { createRowStore } from "../../host/ui-state-row";
import type { QueuedWrite, Row, RowAddress, UIStateClient, WriteSink } from "../../host/ui-state-client";
import { clearTabGuards, isTabDirty } from "../../shell/tabs/dirty-guard";
import { createTabRegistry } from "../../shell/tabs/registry";
import type { RailsRow, TabRegistry } from "../../shell/tabs/registry";
import { memoryStorage } from "../../test/rows";
import { flush, waitUntil } from "../../test/wait-for";
import { bindDocumentWindows } from "../../windows/document-windows";
import type { WindowManager } from "../../windows/window-manager";
import { windowActions } from "../../windows/window-actions";
import "../index";
import { openSurface } from "../open";
import LorebookSurfaceBody from "./lorebook";

vi.setConfig({ testTimeout: 20_000 });

const KEY = "lorebook@chat:12";
const CHAT = 12;
const PAGE_ID = "library:lorebook";
const MASTER_PATH = `/react/chat/${CHAT}`;
const POPOUT_PATH = "/react/window/lorebook";
const BOOK_ID = "7L7_Notes";

interface Request {
  method: string;
  url: string;
  body: unknown;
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

interface Server {
  books: { type: LorebookType; id: string; name: string; entries: Record<string, LorebookSpec> }[];
  chatRefs: string[];
  requests: Request[];
}

function makeServer(): Server {
  return {
    books: [
      { type: "user", id: BOOK_ID, name: BOOK_ID, entries: { Greeting: spec() } },
      { type: "chat", id: String(CHAT), name: "chat", entries: {} },
    ],
    chatRefs: [BOOK_ID],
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
  }));
}

function stubFetch(server: Server): void {
  vi.stubGlobal("fetch", async (input: string, init?: { method?: string; body?: string }) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    server.requests.push({
      method,
      url,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });

    if (url === "/auth/status") {
      return respond({
        mode: "single",
        setup_required: false,
        authenticated: true,
        user: { id: 1, username: "ann", role: "admin", password_set: true },
      });
    }
    if (url === "/lorebooks" || url.startsWith("/lorebooks?")) {
      return respond({ books: asBookList(server) });
    }
    if (url.startsWith("/lorebook?")) {
      const params = new URL(url, "http://localhost").searchParams;
      const target = server.books.find(
        (row) => row.type === params.get("scope") && row.id === params.get("lorebook"),
      );
      if (target === undefined) return respond({ error: "no book" }, 404);
      return respond({
        type: target.type,
        id: target.id,
        name: target.name,
        entries: target.entries,
        updated_at_token: target.type === "user" ? "rev-1" : "",
      });
    }
    if (url === `/chats/${CHAT}`) {
      return respond({ lorebook_refs: server.chatRefs });
    }
    return respond({ error: `unexpected ${method} ${url}` }, 500);
  });
}

let server: Server;
const client = getChatQueryClient();

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function mount(windowKey: string): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <MantineProvider>
        <ChatQueryProvider>
          <LorebookSurfaceBody windowKey={windowKey} kind="lorebook" />
        </ChatQueryProvider>
      </MantineProvider>,
    );
  });
  await flush();
  return {
    container,
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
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

/** The real rails row the tab registry reads; the client is a no-op sink. */
function railsRegistry(): TabRegistry {
  const queueClient = {
    queue(_address: RowAddress, _write: QueuedWrite, _sink: WriteSink): void {},
    async flush(): Promise<void> {},
  };
  const store = createRowStore<RailsRow>({
    uiId: "react",
    namespace: "tabs",
    key: "rails",
    client: queueClient as unknown as UIStateClient,
    storage: memoryStorage(),
  });
  const row: Row = {
    namespace: "tabs",
    key: "rails",
    scope: "ui",
    revision: 1,
    schemaVersion: 1,
    updatedAt: 1,
    bytes: 1,
    value: {
      rails: {
        left: { order: [], active: null, pinned: [] },
        right: { order: [], active: null, pinned: [] },
      },
    },
  };
  store.applyRemote(row);
  return createTabRegistry({ store });
}

/**
 * The port double: the published document slot is observed by `guided/open.ts`
 * and `surfaces/open.ts`, which subscribe to the manager and read its open set.
 * A dirty popout is rejected before either is touched; only the subscriptions
 * have to exist.
 */
const MANAGER_STUB = {
  subscribe: () => () => {},
  snapshot: () => ({ open: [] as string[], host: {} as Record<string, "window" | "popout"> }),
} as unknown as WindowManager;

beforeEach(() => {
  client.clear();
  server = makeServer();
  stubFetch(server);
  window.history.replaceState(null, "", MASTER_PATH);
});

afterEach(() => {
  client.clear();
  vi.unstubAllGlobals();
  clearDraft(KEY);
  clearDraftRuntime(KEY);
  clearTabGuards(KEY);
  window.history.replaceState(null, "", "/");
  document.body.innerHTML = "";
});

describe("lorebook window body", () => {
  it("mounts the three-pane workspace pinned to the key's chat", async () => {
    const view = await mount(KEY);

    await waitUntil(() => view.container.querySelector("[data-ui-lorebook-region]") !== null);
    expect(view.container.querySelectorAll("[data-ui-lorebook-region]")).toHaveLength(3);
    expect(
      view.container.querySelector("[data-ui-editor-root]")?.getAttribute("data-ui-editor-host"),
    ).toBe("window");
    expect(view.container.querySelector('[data-ui-surface="lorebook"]')).not.toBeNull();

    // The attachment strip proves the key's chat reached the surface context.
    await waitUntil(
      () => view.container.querySelector(`[data-ui-lorebook-attachment="${BOOK_ID}"]`) !== null,
    );
    expect(server.requests.filter((request) => request.url === `/chats/${CHAT}`).length).toBe(1);
    await waitUntil(() => view.container.querySelector('[data-ui-ready="surface"]') !== null);

    await view.unmount();
  });

  it("renders the empty state in place for a key with no numeric chat", async () => {
    // `isMasterDocument()` also sees `/react/chat/12`, so a redirect would be
    // visible here as a gone body; the key must stay and no chat read may fire.
    const view = await mount("lorebook@chat:abc");

    expect(view.container.querySelector('[data-ui-state="empty"]')).not.toBeNull();
    expect(view.container.querySelector("[data-ui-lorebook-region]")).toBeNull();
    expect(view.container.querySelector("[data-ui-editor-root]")).toBeNull();
    expect(server.requests.some((request) => request.url.startsWith("/chats/"))).toBe(false);

    await view.unmount();
  });

  it("renders the popout host in a popout document", async () => {
    window.history.replaceState(null, "", POPOUT_PATH);
    const view = await mount(KEY);

    await waitUntil(() => view.container.querySelector("[data-ui-lorebook-region]") !== null);
    expect(
      view.container.querySelector("[data-ui-editor-root]")?.getAttribute("data-ui-editor-host"),
    ).toBe("popout");
    expect(view.container.querySelector('[data-ui-transfer="close"]')).not.toBeNull();

    await view.unmount();
  });

  it("keys the draft and every close gate to the instance key", async () => {
    const view = await mount(KEY);
    await waitUntil(() => view.container.querySelector(`[data-ui-row-key="book:user:${BOOK_ID}"]`) !== null);
    await click(view.container, `[data-ui-row-key="book:user:${BOOK_ID}"]`);
    await click(view.container, '[data-ui-lorebook-entry-row="Greeting"]');
    await waitUntil(
      () => view.container.querySelector("[data-ui-lorebook-entry-description]") !== null,
    );
    await type(view.container, "[data-ui-lorebook-entry-description]", "Dirty text.");

    // Identity: the window's draft is the instance key, never the page's id.
    expect(isTabDirty(KEY)).toBe(true);
    expect(isTabDirty(PAGE_ID)).toBe(false);

    // The window close (frame X, menu Close, Esc) ends in `TabRegistry.close`.
    const tabs = railsRegistry();
    tabs.register({
      id: KEY,
      kind: "lorebook",
      title: "Lorebook",
      defaultHost: "window",
      defaultSize: { width: 1100, height: 760 },
      render: () => null,
    });
    tabs.open(KEY, "window");
    expect(tabs.snapshot().hosts[KEY]).toBe("window");
    await tabs.close(KEY);
    expect(tabs.snapshot().hosts[KEY], "a dirty draft refuses the close").toBe("window");

    // The window menu's Pop out entry is the documented disabled one.
    const popout = windowActions(MANAGER_STUB, KEY).find((action) => action.id === "window.popout");
    expect(popout?.disabled).toBe(true);

    // The programmatic popout entry refuses before it touches the manager.
    const release = bindDocumentWindows({ manager: MANAGER_STUB, tabs });
    try {
      await expect(
        openSurface({ kind: "lorebook", chatId: CHAT }, "popout"),
      ).resolves.toBe("rejected");
    } finally {
      release();
    }

    // Clean is closable: the same predicate now answers false.
    await act(async () => {
      clearDraft(KEY);
    });
    expect(isTabDirty(KEY)).toBe(false);
    await tabs.close(KEY);
    expect(tabs.snapshot().hosts[KEY], "a clean draft closes").toBeUndefined();

    await view.unmount();
  });
});
