// @vitest-environment happy-dom
// R3.3 (ui-integration-remediation) pins the library workspace search contract
// (ui-collections-guided.md 5.1, 6.1, 6.7, 11.3, X-6):
// - one workspace search control drives the list; the detail pane renders no
//   second search input;
// - the dead Lit `library-search`/`own-search` cross-surface path is not ported:
//   the workspace registers no window/document search listener and a dispatched
//   legacy event changes nothing;
// - a selection filtered out stays selected and the list header shows the
//   hidden-by-filters notice with its Show action;
// - the filter chips reflect the active filter ids and the `N of M` count
//   follows them through the real transport seam.
//
// The fixture is the universes library surface mounted through the real page
// host, exactly like `universes/surface.test.tsx`: a stubbed `fetch`, the auth
// read, and one Query client.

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
import type { UniverseCard, UniverseSummary } from "../api/entities";
import { clearDraftRuntime } from "../editor/draft-controller";
import { clearDraft } from "../editor/draft-store";
import { clearTabGuards } from "../shell/tabs/dirty-guard";
import { overlayStack } from "../shell/overlay-stack";
import { setLeaving } from "../editor/leave-guard";
import type { HostContext } from "../host/host-boot";
import { flush, waitUntil } from "../test/wait-for";
import { LibraryPageView } from "./pages/library-page";
import type { LibraryKind } from "./kinds";
import type { LibrarySurfaceDef } from "./surface";
import { surface } from "./collections/universes/surface";

// A full-suite run shares the CPU, and the shared `waitUntil` budget is 10 s;
// the per-file budget keeps a genuine hang reportable at 20 s, not 5 s.
vi.setConfig({ testTimeout: 20_000 });

const KIND = "universes" as LibraryKind;
const SURFACE_ID = "library:universes";
const SEARCH = 'input[aria-label="Search universe"]';

interface Server {
  cards: UniverseCard[];
  sources: Map<string, "user" | "template">;
}

function respond(body: unknown, status = 200): Response {
  const text = JSON.stringify(body ?? null);
  return {
    ok: status < 400,
    status,
    json: async () => body,
    text: async () => text,
  } as unknown as Response;
}

function card(name: string, note: string, tags: string[]): UniverseCard {
  return {
    name,
    note,
    created_by: "ann",
    version: "1.0",
    updated_at: "t1",
    tags,
    instructions: [{ name: "Tone", instructions: "Slow." }],
    post_instructions: [],
    scenarios: [{ name: "Arrival", first_messages: ["Hello."] }],
    characters: [],
  };
}

// Two user cards carry `harbor`, the template card carries `ruins`; the chip
// order is source:user, source:template, tag:harbor (inline) and tag:ruins
// (overflow, because the base renders at most three chips inline).
function makeServer(): Server {
  const sources = new Map<string, "user" | "template">();
  const cards = [
    card("7L7_Ashfall", "A harbor world.", ["harbor"]),
    card("7L7_Mira", "A quieter harbor.", ["harbor"]),
    card("7L7_Ghost", "A ruined city.", ["ruins"]),
  ];
  for (const row of cards) {
    sources.set(row.name, row.name === "7L7_Ghost" ? "template" : "user");
  }
  return { cards, sources };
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

function stubFetch(server: Server): void {
  vi.stubGlobal("fetch", async (input: string) => {
    const url = String(input);
    if (url === "/auth/status") {
      return respond({
        mode: "multi",
        setup_required: false,
        authenticated: true,
        user: { id: 1, username: "ann", role: "user", password_set: true },
      });
    }
    if (url === "/universes") {
      return respond({ universes: server.cards.map((row) => summaryOf(server, row)) });
    }
    const one = /^\/universes\/([^/?]+)$/.exec(url);
    if (one) {
      const name = decodeURIComponent(one[1]);
      const row = server.cards.find((candidate) => candidate.name === name);
      return row ? respond(row) : respond({ error: "not found" }, 404);
    }
    if (url === "/tokens") return respond({ tokens: 42, encoding: "cl100k" });
    if (url.startsWith("/export")) return respond({ kind: "universe" });
    return respond({ error: `unexpected GET ${url}` }, 500);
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
    component: () => <LibraryPageView host={fakeHost()} kind={KIND} surfaces={surfaces} />,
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

function node<T extends HTMLElement>(root: ParentNode, selector: string): T | null {
  return root.querySelector<T>(selector);
}

function must<T extends HTMLElement>(root: ParentNode, selector: string): T {
  const found = node<T>(root, selector);
  if (found === null) throw new Error(`missing ${selector}`);
  return found;
}

/** The inner control of a Mantine field wrapper (the data hook is on the root). */
function fieldValue(root: ParentNode, selector: string): string {
  const host = must<HTMLElement>(root, selector);
  const inner =
    host instanceof HTMLInputElement || host instanceof HTMLTextAreaElement
      ? host
      : host.querySelector<HTMLInputElement | HTMLTextAreaElement>("input,textarea");
  return inner?.value ?? "";
}

async function click(target: Element | null): Promise<void> {
  if (target === null) throw new Error("click target is missing");
  await act(async () => {
    (target as HTMLElement).click();
  });
  await flush();
}

async function type(target: Element | null, value: string): Promise<void> {
  if (target === null) throw new Error("input target is missing");
  const input = target as HTMLInputElement | HTMLTextAreaElement;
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

function searchInput(container: HTMLElement): HTMLInputElement {
  return must<HTMLInputElement>(container, SEARCH);
}

function countText(container: HTMLElement): string {
  return node<HTMLElement>(container, "[data-collection-count]")?.textContent?.trim() ?? "";
}

function chip(container: HTMLElement, id: string): HTMLElement | null {
  return node<HTMLElement>(container, `[data-collection-filter="${id}"]`);
}

function chipInput(container: HTMLElement, id: string): HTMLInputElement {
  return must<HTMLInputElement>(container, `[data-collection-filter="${id}"] input`);
}

async function ready(container: HTMLElement): Promise<void> {
  await waitUntil(() => node(container, "[data-ui-universe-editor]") !== null);
  await waitUntil(() => countText(container) === "3 of 3");
}

describe("library workspace search", () => {
  it("renders exactly one workspace search and none in the detail pane", async () => {
    const shown = await show(makeServer());
    await ready(shown.container);

    // One control, inside the one list header; no second list chrome.
    expect(shown.container.querySelectorAll("[data-collection-search]")).toHaveLength(1);
    expect(shown.container.querySelectorAll("[data-collection-list-header]")).toHaveLength(1);
    expect(
      shown.container.querySelectorAll('[data-collection-list-header] input[aria-label^="Search "]'),
    ).toHaveLength(1);
    const search = must<HTMLElement>(shown.container, "[data-collection-search]");
    expect(search.tagName).toBe("INPUT");
    expect(searchInput(shown.container).value).toBe("");

    // The detail pane owns the editor, never a workspace search.
    expect(
      shown.container.querySelector("[data-collection-detail] [data-collection-search]"),
    ).toBeNull();
    expect(
      shown.container.querySelectorAll("[data-collection-detail] [data-collection-list-header]"),
    ).toHaveLength(0);
    expect(node(shown.container, '[data-collection-detail] [aria-label^="Search "]')).toBeNull();
  });

  it("registers no library-search/own-search listener and ignores those events", async () => {
    const windowAdd = vi.spyOn(window, "addEventListener");
    const documentAdd = vi.spyOn(document, "addEventListener");
    const shown = await show(makeServer());
    await ready(shown.container);

    const searchListeners = [...windowAdd.mock.calls, ...documentAdd.mock.calls]
      .map(([type]) => String(type))
      .filter((type) => /search/i.test(type));
    expect(searchListeners).toEqual([]);
    // The legacy Lit path is not ported as an attribute either.
    expect(node(shown.container, "[own-search], [library-search]")).toBeNull();

    // Dispatching the retired cross-surface events changes nothing: the query
    // box stays empty and the full result set stays on screen.
    await act(async () => {
      window.dispatchEvent(new CustomEvent("library-search", { detail: { query: "Ghost" } }));
      window.dispatchEvent(new CustomEvent("own-search", { detail: { query: "Ghost" } }));
    });
    await flush();
    expect(searchInput(shown.container).value).toBe("");
    expect(countText(shown.container)).toBe("3 of 3");
  });

  it("keeps the selection and shows the hidden-by-filters notice", async () => {
    const shown = await show(makeServer());
    await ready(shown.container);
    // The surface auto-selects the first card; the editor shows its display name.
    await waitUntil(() => fieldValue(shown.container, "[data-ui-universe-name]") === "Ashfall");
    expect(node(shown.container, "[data-ui-selection-hidden]")).toBeNull();

    await type(searchInput(shown.container), "Ghost");
    await waitUntil(() => countText(shown.container) === "1 of 3");
    const notice = must<HTMLElement>(shown.container, "[data-ui-selection-hidden]");
    expect(notice.textContent).toContain("Selected universe is hidden by the current filters.");
    // The hidden row leaves the list; the detail keeps the selection.
    expect(node(shown.container, '[data-ui-row-key="7L7_Ashfall"]')).toBeNull();
    expect(fieldValue(shown.container, "[data-ui-universe-name]")).toBe("Ashfall");

    // Show clears the filters and the row comes back selected.
    await click(must(notice, "button"));
    await waitUntil(() => countText(shown.container) === "3 of 3");
    expect(node(shown.container, "[data-ui-selection-hidden]")).toBeNull();
    expect(searchInput(shown.container).value).toBe("");
    expect(
      node(shown.container, '[data-ui-row-key="7L7_Ashfall"]')?.getAttribute("data-ui-selected"),
    ).toBe("true");
  });

  it("reflects active filter chips and updates the result count", async () => {
    const shown = await show(makeServer());
    await ready(shown.container);

    // Chips are the surface's own filters with counts; only three render inline.
    expect(chip(shown.container, "source:user")?.textContent).toBe("user (2)");
    expect(chip(shown.container, "source:template")?.textContent).toBe("template (1)");
    expect(chip(shown.container, "tag:harbor")?.textContent).toBe("#harbor (2)");
    expect(chip(shown.container, "tag:ruins")).toBeNull();
    expect(node(shown.container, "[data-collection-filter-overflow]")).not.toBeNull();
    expect(chip(shown.container, "source:user")?.getAttribute("data-collection-filter-active")).toBe(
      "false",
    );

    await click(chipInput(shown.container, "tag:harbor"));
    await waitUntil(() => countText(shown.container) === "2 of 3");
    expect(chip(shown.container, "tag:harbor")?.getAttribute("data-collection-filter-active")).toBe(
      "true",
    );

    // Groups are AND'ed: a template row cannot also carry the user tag.
    await click(chipInput(shown.container, "source:template"));
    await waitUntil(() => countText(shown.container) === "0 of 3");
    expect(shown.container.textContent).toContain("No matches");

    await click(must(shown.container, "[data-ui-collection-empty] button"));
    await waitUntil(() => countText(shown.container) === "3 of 3");
    expect(chip(shown.container, "tag:harbor")?.getAttribute("data-collection-filter-active")).toBe(
      "false",
    );
    expect(chip(shown.container, "source:template")?.getAttribute("data-collection-filter-active")).toBe(
      "false",
    );
  });
});
