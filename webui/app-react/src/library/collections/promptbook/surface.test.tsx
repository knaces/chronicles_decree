// @vitest-environment happy-dom
// The promptbook library surface (ui-collections-guided.md 6.7, 11.3): one
// action region, shipped/edited badges, reset only for a shipped+edited entry,
// a list reload that never clobbers the open draft, a gone entity that blocks
// Save, and the scope control resetting for a new entry.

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
import type { PromptbookEntry } from "../../../api/entities";
import { clearDraftRuntime } from "../../../editor/draft-controller";
import { clearDraft } from "../../../editor/draft-store";
import { clearTabGuards } from "../../../shell/tabs/dirty-guard";
import type { HostContext } from "../../../host/host-boot";
import { LibraryPageView } from "../../pages/library-page";
import type { LibraryKind } from "../../kinds";
import type { LibrarySurfaceDef } from "../../surface";
import { flush, waitUntil } from "../../../test/wait-for";
import { surface } from "./surface";

// A full-suite run shares the CPU, and the shared `waitUntil` budget is 10 s;
// the per-file budget keeps a genuine hang reportable at 20 s, not 5 s.
vi.setConfig({ testTimeout: 20_000 });

const KIND = "promptbook" as LibraryKind;
const SURFACE_ID = "library:promptbook";
const SHIPPED_TEXT = "Write tersely.";

interface Request {
  method: string;
  url: string;
  body: unknown;
}

interface Server {
  entries: PromptbookEntry[];
  refs: string[];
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

function entry(overrides: Partial<PromptbookEntry> & { name: string }): PromptbookEntry {
  return {
    text: SHIPPED_TEXT,
    note: "",
    placement: "instruction",
    scope: ["user", "party", "universe"],
    created_by: "ship",
    version: "1.0",
    updated_at: 1,
    ...overrides,
  };
}

function makeServer(entries: PromptbookEntry[], refs: string[] = []): Server {
  return { entries, refs, requests: [] };
}

function promptbookBody(body: unknown): Partial<PromptbookEntry> {
  return typeof body === "object" && body !== null
    ? (body as Partial<PromptbookEntry>)
    : {};
}

/** One fetch stub: auth, the entry list, the profile refs, and the writes. */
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
    if (url === "/user" && method === "GET") {
      return respond({ name: "ann", config: { promptbook: server.refs }, updated_at: "1" });
    }
    if (url === "/promptbook" && method === "GET") {
      return respond({ entries: server.entries });
    }
    if (url.startsWith("/promptbook/") && method === "PUT") {
      const name = decodeURIComponent(url.slice("/promptbook/".length));
      const input2 = promptbookBody(body);
      const existing = server.entries.find((row) => row.name === name);
      const saved: PromptbookEntry = {
        ...(existing ?? entry({ name })),
        name,
        text: input2.text ?? "",
        note: input2.note ?? "",
        placement: input2.placement ?? "instruction",
        scope: input2.scope ?? [],
        updated_at: (existing?.updated_at ?? 0) + 1,
      };
      server.entries = [...server.entries.filter((row) => row.name !== name), saved];
      return respond(saved);
    }
    if (url.startsWith("/promptbook/") && method === "POST" && url.endsWith("/reset")) {
      const name = decodeURIComponent(
        url.slice("/promptbook/".length, url.length - "/reset".length),
      );
      const reset = server.entries.find((row) => row.name === name);
      const saved: PromptbookEntry = {
        ...(reset ?? entry({ name })),
        text: SHIPPED_TEXT,
        edited: false,
        updated_at: (reset?.updated_at ?? 0) + 1,
      };
      server.entries = server.entries.map((row) => (row.name === name ? saved : row));
      return respond(saved);
    }
    if (url.startsWith("/promptbook/") && method === "DELETE") {
      const name = decodeURIComponent(url.slice("/promptbook/".length));
      server.entries = server.entries.filter((row) => row.name !== name);
      return respond(undefined, 204);
    }
    if (url.startsWith("/export")) return respond({ kind: "promptbook" });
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

afterEach(async () => {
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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function show(server: Server): Promise<Mounted> {
  return mount(server).then((mounted) => {
    view = mounted;
    return mounted;
  });
}

/** The control inside a wrapper element, or the element itself. */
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
      input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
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

function scopeChecks(root: ParentNode): boolean[] {
  return Array.from(
    root.querySelectorAll<HTMLInputElement>('[data-ui-promptbook-scope] input[type="checkbox"]'),
  ).map((input) => input.checked);
}

describe("promptbook library surface", { timeout: 20000 }, () => {
  it("renders one action region and the shipped/edited badges", async () => {
    const server = makeServer([
      entry({ name: "7L7_Style", shipped: true, edited: true }),
      entry({ name: "7L7_Tone", scope: ["user"] }),
    ]);
    const shown = await show(server);
    await waitUntil(() => shown.container.querySelector('[data-ui-row-key="7L7_Style"]') !== null);

    await click(shown.container, '[data-ui-row-key="7L7_Style"]');
    await waitUntil(() => shown.container.querySelector("[data-ui-promptbook-text]") !== null);

    expect(shown.container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
    expect(
      shown.container
        .querySelector("[data-ui-action-region]")
        ?.getAttribute("data-ui-action-mode"),
    ).toBe("draft");
    const badges = Array.from(
      shown.container.querySelectorAll("[data-collection-detail-badge]"),
    ).map((badge) => badge.textContent);
    expect(badges).toEqual(["shipped", "edited"]);
  });

  it("offers Reset to shipped only for a shipped and edited entry", async () => {
    const server = makeServer([
      entry({ name: "7L7_Style", shipped: true, edited: true }),
      entry({ name: "7L7_Tone", scope: ["user"] }),
    ]);
    const shown = await show(server);
    await waitUntil(() => shown.container.querySelector('[data-ui-row-key="7L7_Tone"]') !== null);

    await click(shown.container, '[data-ui-row-key="7L7_Tone"]');
    await waitUntil(() => shown.container.querySelector("[data-ui-promptbook-text]") !== null);
    expect(shown.container.querySelector('[data-ui-secondary-command="reset"]')).toBeNull();

    await click(shown.container, '[data-ui-row-key="7L7_Style"]');
    await waitUntil(
      () =>
        shown.container.querySelector("[data-collection-detail-badge]")?.textContent ===
        "shipped",
    );
    expect(shown.container.querySelector('[data-ui-secondary-command="reset"]')).not.toBeNull();
    expect(shown.container.querySelector("[data-collection-detail-actions]")).toBeNull();
    await click(shown.container, '[data-ui-secondary-command="reset"]');
    await clickMenuItem("Reset");
    await flush();

    expect(
      server.requests.some(
        (request) =>
          request.method === "POST" && request.url === "/promptbook/7L7_Style/reset",
      ),
    ).toBe(true);
  });

  it("never clobbers the open draft when the list reloads", async () => {
    const server = makeServer([entry({ name: "7L7_Style" })]);
    const shown = await show(server);
    await waitUntil(() => shown.container.querySelector('[data-ui-row-key="7L7_Style"]') !== null);

    await click(shown.container, '[data-ui-row-key="7L7_Style"]');
    await waitUntil(() => shown.container.querySelector("[data-ui-promptbook-text]") !== null);
    await type(shown.container, "[data-ui-promptbook-text]", "local edit");

    // A remote change lands in the list only.
    server.entries = server.entries.map((row) =>
      row.name === "7L7_Style" ? { ...row, note: "remote note", updated_at: 9 } : row,
    );
    await act(async () => {
      await shown.queryClient.invalidateQueries({ queryKey: ["promptbook", "entries"] });
    });
    await flush();

    const textarea = field<HTMLTextAreaElement>(shown.container, "[data-ui-promptbook-text]");
    expect(textarea.value).toBe("local edit");
    expect(
      shown.container.querySelector("[data-ui-save]")?.hasAttribute("disabled"),
    ).toBe(false);
  });

  it("blocks Save and offers Discard when the entry is gone", async () => {
    const server = makeServer([entry({ name: "7L7_Style" })]);
    const shown = await show(server);
    await waitUntil(() => shown.container.querySelector('[data-ui-row-key="7L7_Style"]') !== null);

    await click(shown.container, '[data-ui-row-key="7L7_Style"]');
    await waitUntil(() => shown.container.querySelector("[data-ui-promptbook-text]") !== null);

    server.entries = [];
    await act(async () => {
      await shown.queryClient.invalidateQueries({ queryKey: ["promptbook", "entries"] });
    });
    await flush();

    expect(shown.container.querySelector("[data-ui-promptbook-gone]")).not.toBeNull();
    expect(shown.container.querySelector("[data-ui-promptbook-discard]")).not.toBeNull();
    expect(
      shown.container.querySelector("[data-ui-save]")?.hasAttribute("disabled"),
    ).toBe(true);
  });

  it("starts a new entry at all scopes and resets the scope on selection", async () => {
    const server = makeServer([entry({ name: "7L7_Style", scope: ["user"] })]);
    const shown = await show(server);
    await waitUntil(() => shown.container.querySelector('[data-ui-row-key="7L7_Style"]') !== null);

    await click(shown.container, '[data-ui-row-key="7L7_Style"]');
    await waitUntil(() => shown.container.querySelector("[data-ui-promptbook-text]") !== null);
    expect(scopeChecks(shown.container)).toEqual([true, false, false]);

    await click(shown.container, '[data-ui-row-key="new"]');
    await waitUntil(() => shown.container.querySelector("[data-ui-promptbook-name]") !== null);
    expect(field<HTMLInputElement>(shown.container, "[data-ui-promptbook-name]").disabled).toBe(
      false,
    );
    expect(scopeChecks(shown.container)).toEqual([true, true, true]);

    await click(shown.container, '[data-ui-row-key="7L7_Style"]');
    await waitUntil(() => scopeChecks(shown.container)[1] === false);
    expect(scopeChecks(shown.container)).toEqual([true, false, false]);
  });
});
