// @vitest-environment happy-dom
// R3.3 (ui-integration-remediation) consolidates the ui-collections-guided.md 12
// Phase 5 edge list into one table-driven suite. Each row is one edge and
// asserts the user-visible outcome on the real surfaces: the action region's
// save state and alerts, what the draft does (clean/dirty/discarded/reloaded),
// and that no row or window is left half-applied. A request count alone never
// passes a row.
//
// Transport: one stubbed `fetch` behind the real `apiJSON` layer (the same seam
// `library/collections/*/surface.test.tsx` uses), with `expected_updated_at` /
// `409 {code:"conflict", current}` / `404` semantics as the routes define them.
//
// Rows 1-5 mount the real `SettingsCollectionView` with the quick-replies
// surface; rows 6-7 mount the real `LibraryPageView` with the lorebook surface;
// row 8 is the universe library's child-character command, which has no
// settings counterpart.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import type { LorebookSpec, LorebookType, QuickReply, UniverseCard, UniverseSummary } from "../../api/entities";
import { clearDraftRuntime } from "../../editor/draft-controller";
import { clearDraft } from "../../editor/draft-store";
import { installEditorLeaveGuard, setLeaving } from "../../editor/leave-guard";
import { overlayStack } from "../../shell/overlay-stack";
import { clearTabGuards } from "../../shell/tabs/dirty-guard";
import type { HostContext } from "../../host/host-boot";
import { bookKeyOf } from "../../library/collections/lorebook/rows";
import { surface as lorebookSurface } from "../../library/collections/lorebook/surface";
import { surface as universesSurface } from "../../library/collections/universes/surface";
import { LibraryPageView } from "../../library/pages/library-page";
import type { LibraryKind } from "../../library/kinds";
import type { LibrarySurfaceDef } from "../../library/surface";
import { flush, waitUntil } from "../../test/wait-for";
import { surface as quickReplySurface } from "./quick-replies/surface";
import { SettingsCollectionView } from "./settings-collection-page";
import type { CollectionTabId } from "./collection-tabs";
import type { CollectionSurfaceDef } from "./surface";

// A full-suite run shares the CPU; the eight page mounts plus the 101-entry
// lorebook need headroom over the 5 s default.
vi.setConfig({ testTimeout: 60_000 });

const QUICK_REPLIES = "settings:quick-replies";
const LOREBOOK = "library:lorebook";
const UNIVERSES = "library:universes";

const QUICK_REPLY_SURFACES = new Map<CollectionTabId, CollectionSurfaceDef>([
  ["quick-replies", quickReplySurface],
]);
const LIBRARY_SURFACES = new Map<LibraryKind, LibrarySurfaceDef>([
  ["lorebook", lorebookSurface],
  ["universes", universesSurface],
]);

interface Call {
  method: string;
  path: string;
  body: Record<string, unknown> | undefined;
}

interface QuickReplyRow extends QuickReply {
  text: string;
  shortcut: string;
  category: string;
  updated_at_token: string;
}

interface ServerBook {
  type: LorebookType;
  id: string;
  name: string;
  entries: Record<string, LorebookSpec>;
}

interface Fixture {
  calls: Call[];
  /** Injected failure for every quick-reply PUT (404 / 409); null is normal. */
  putStatus: number | null;
  quickReplies: QuickReplyRow[];
  books: ServerBook[];
  universes: Map<string, UniverseCard>;
}

function newFixture(): Fixture {
  return {
    calls: [],
    putStatus: null,
    quickReplies: [],
    books: [],
    universes: new Map(),
  };
}

function qr(name: string, position: number, token: string): QuickReplyRow {
  return {
    name,
    text: `${name} body`,
    shortcut: "",
    category: "",
    position,
    created_at: 1000 + position,
    updated_at: 1000 + position,
    updated_at_token: token,
  };
}

function entrySpec(description: string): LorebookSpec {
  return {
    description,
    enabled: true,
    match: { keyword: { list: [], fuzzy: true }, score_match: { enabled: true } },
    scope: { chat: true, active_party: true },
  };
}

function universeCard(overrides: Partial<UniverseCard> = {}): UniverseCard {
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

function respond(body: unknown, status = 200): Response {
  const text = JSON.stringify(body ?? null);
  return {
    ok: status < 400,
    status,
    json: async () => body,
    text: async () => text,
  } as unknown as Response;
}

function summaryOf(card: UniverseCard): UniverseSummary {
  return {
    name: card.name,
    note: card.note,
    created_by: card.created_by,
    version: card.version,
    tags: card.tags,
    instruction_sets: card.instructions?.length ?? 0,
    scenarios: card.scenarios?.length ?? 0,
    source: "user",
    created: "2026-12-13",
  };
}

function stubFetch(fixture: Fixture): void {
  let seq = 10;
  const nextToken = (): string => `t${(seq += 1)}`;
  const conflict = (row: unknown): Response =>
    respond({ error: "updated elsewhere", code: "conflict", current: row }, 409);

  vi.stubGlobal(
    "fetch",
    async (input: string, init?: { method?: string; body?: string }) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body: Record<string, unknown> | undefined =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : undefined;
      fixture.calls.push({ method, path: url, body });

      if (url === "/auth/status") {
        return respond({
          mode: "multi",
          setup_required: false,
          authenticated: true,
          user: { id: 1, username: "ann", role: "user", password_set: true },
        });
      }

      // --- quick replies ---
      if (url === "/quickreplies" && method === "GET") {
        return respond({ quick_replies: fixture.quickReplies });
      }
      if (url.startsWith("/quickreplies/") && method === "PUT") {
        const name = decodeURIComponent(url.slice("/quickreplies/".length));
        const row = fixture.quickReplies.find((entry) => entry.name === name);
        if (row === undefined) return respond({ error: "quick reply not found" }, 404);
        if (fixture.putStatus === 404) {
          return respond({ error: "quick reply not found" }, 404);
        }
        if (fixture.putStatus === 409) return conflict(row);
        const expected = body?.expected_updated_at;
        if (typeof expected === "string" && expected !== row.updated_at_token) {
          return conflict(row);
        }
        if (typeof body?.text === "string") row.text = body.text;
        if (typeof body?.shortcut === "string") row.shortcut = body.shortcut;
        if (typeof body?.category === "string") row.category = body.category;
        row.updated_at_token = `${row.updated_at_token}+`;
        row.updated_at = (row.updated_at ?? 0) + 1;
        return respond({ ...row });
      }
      if (url.startsWith("/quickreplies/") && method === "DELETE") {
        const name = decodeURIComponent(url.slice("/quickreplies/".length));
        fixture.quickReplies = fixture.quickReplies.filter((entry) => entry.name !== name);
        return respond(undefined, 204);
      }

      // --- lorebook ---
      if (url === "/lorebooks" || url.startsWith("/lorebooks?")) {
        return respond({
          books: fixture.books.map((book) => ({
            type: book.type,
            id: book.id,
            name: book.name,
            count: Object.keys(book.entries).length,
            entries: book.entries,
          })),
        });
      }
      if (url === "/lorebook/entry/compress/preview") {
        return respond({ compressed: "short", rate: 0.6 });
      }
      if (url.startsWith("/lorebook/entry?")) {
        const params = new URL(url, "http://localhost").searchParams;
        const type = params.get("scope");
        const id = params.get("lorebook") ?? "";
        const name = params.get("entry") ?? "";
        const book = fixture.books.find((row) => row.type === type && row.id === id);
        if (book === undefined) return respond({ error: "no book" }, 404);
        if (method === "PUT") {
          book.entries = {
            ...book.entries,
            [name]: (body ?? {}) as unknown as LorebookSpec,
          };
          return respond({
            id: 1,
            name,
            type,
            book: id,
            ...(body ?? {}),
            updated_at_token: "entry-rev",
          });
        }
        return respond({ error: `unexpected ${method} entry` }, 500);
      }
      if (url.startsWith("/lorebook?")) {
        const params = new URL(url, "http://localhost").searchParams;
        const type = params.get("scope");
        const id = params.get("lorebook") ?? "";
        const book = fixture.books.find((row) => row.type === type && row.id === id);
        if (book === undefined) return respond({ error: "no book" }, 404);
        return respond({
          type: book.type,
          id: book.id,
          name: book.name,
          entries: book.entries,
          updated_at_token: book.type === "user" ? "rev-1" : "",
        });
      }
      if (url === "/tokens") return respond({ tokens: 42, encoding: "cl100k_base" });

      // --- universes (row 8: child character command, then parent Save) ---
      if (url === "/universes" && method === "GET") {
        return respond({ universes: [...fixture.universes.values()].map(summaryOf) });
      }
      const child = /^\/universes\/([^/?]+)\/characters$/.exec(url);
      if (child !== null) {
        const name = decodeURIComponent(child[1]);
        const card = fixture.universes.get(name);
        if (card === undefined) return respond({ error: "not found" }, 404);
        if (method !== "POST") return respond({ error: `unexpected ${method}` }, 500);
        const key = `char${seq}`;
        const character = {
          key,
          name: String(body?.name ?? "Card"),
          note: "",
          description: { content: "" },
          notes: { content: "" },
        };
        card.characters = [...(card.characters ?? []), character];
        card.updated_at = nextToken();
        return respond({ universe: card, character });
      }
      const one = /^\/universes\/([^/?]+)$/.exec(url);
      if (one !== null) {
        const name = decodeURIComponent(one[1]);
        const card = fixture.universes.get(name);
        if (card === undefined) return respond({ error: "not found" }, 404);
        if (method === "GET") return respond(card);
        if (method === "PUT") {
          const expected = body?.expected_updated_at;
          if (typeof expected === "string" && expected !== (card.updated_at ?? "")) {
            return conflict(card);
          }
          const saved = {
            ...(body ?? {}),
            characters: card.characters ?? [],
          } as unknown as UniverseCard;
          delete (saved as { expected_updated_at?: unknown }).expected_updated_at;
          saved.updated_at = nextToken();
          fixture.universes.set(name, saved);
          return respond(saved);
        }
        if (method === "DELETE") {
          fixture.universes.delete(name);
          return respond(undefined, 204);
        }
      }
      if (url.startsWith("/export")) return respond({ kind: "universe" });
      return respond({ error: `unexpected ${method} ${url}` }, 500);
    },
  );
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
  queryClient: QueryClient;
  unmount(): Promise<void>;
}

/**
 * One tiny router: `/page` renders the host under test, `/` and
 * `/settings/$tab` are the redirect targets a surface never actually visits.
 */
async function mountPage(element: ReactElement): Promise<Mounted> {
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const landingRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <div data-ui-test-landing />,
  });
  const pageRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "page",
    component: () => element,
  });
  const settingsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "settings/$tab",
    component: () => <div data-ui-test-settings />,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([landingRoute, pageRoute, settingsRoute]),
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
  return {
    container,
    queryClient,
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      queryClient.clear();
      container.remove();
    },
  };
}

type EdgeSurface = "quick-replies" | "lorebook" | "universes";

async function mountSurface(surface: EdgeSurface): Promise<Mounted> {
  if (surface === "quick-replies") {
    return mountPage(
      <SettingsCollectionView
        host={fakeHost()}
        tab="quick-replies"
        surfaces={QUICK_REPLY_SURFACES}
      />,
    );
  }
  return mountPage(
    <LibraryPageView host={fakeHost()} kind={surface} surfaces={LIBRARY_SURFACES} />,
  );
}

// ---------------------------------------------------------------- DOM helpers --

function q<T extends HTMLElement>(root: ParentNode, selector: string): T | null {
  return root.querySelector<T>(selector);
}

/**
 * The shared poll with a longer budget than `waitUntil`'s default: this file
 * mounts eight real pages and the full suite runs other files in parallel.
 */
function waitFor(predicate: () => boolean): Promise<void> {
  return waitUntil(predicate, { timeoutMs: 20_000 });
}

function must<T extends HTMLElement>(root: ParentNode, selector: string): T {
  const found = q<T>(root, selector);
  if (found === null) throw new Error(`missing ${selector}`);
  return found;
}

/** The inner control of a Mantine field wrapper (the data hook is on the root). */
function field<T extends HTMLElement>(root: ParentNode, selector: string): T {
  const host = must<HTMLElement>(root, selector);
  const inner = host.matches("input,textarea,select,button")
    ? host
    : host.querySelector<HTMLElement>("input,textarea,select,button");
  return (inner ?? host) as T;
}

function fieldValue(root: ParentNode, selector: string): string {
  return field<HTMLInputElement | HTMLTextAreaElement>(root, selector).value;
}

async function click(target: Element | null): Promise<void> {
  if (target === null) throw new Error("click target is missing");
  await act(async () => {
    (target as HTMLElement).click();
  });
  await flush();
}

async function typeInto(target: Element | null, value: string): Promise<void> {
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

function saveState(container: HTMLElement): string | null {
  return q(container, "[data-ui-action-region]")?.getAttribute("data-ui-save-state") ?? null;
}

function saveButton(container: HTMLElement): HTMLButtonElement {
  return must<HTMLButtonElement>(container, "[data-ui-save]");
}

function detailTitle(container: HTMLElement): string {
  return q(container, "[data-collection-detail-header]")?.textContent?.trim() ?? "";
}

function rowSelected(container: HTMLElement, key: string): string | null {
  return q(container, `[data-ui-row-key="${key}"]`)?.getAttribute("data-ui-selected") ?? null;
}

/** One dialog action by its exact label; the sheet is the only open dialog. */
function dialogButton(label: string): HTMLButtonElement | null {
  const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]'));
  const scopes = dialogs.length > 0 ? dialogs : [document.body];
  for (const scope of scopes) {
    const match = Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => (button.textContent ?? "").trim() === label,
    );
    if (match) return match;
  }
  return null;
}

async function clickDialog(label: string): Promise<void> {
  const button = dialogButton(label);
  if (button === null) throw new Error(`dialog action "${label}" is missing`);
  await click(button);
}

async function clickTab(container: HTMLElement, label: string): Promise<void> {
  const tab = Array.from(container.querySelectorAll<HTMLElement>('[role="tab"]')).find(
    (node) => (node.textContent ?? "").trim() === label,
  );
  if (tab === undefined) throw new Error(`tab "${label}" is missing`);
  await click(tab);
}

let view: Mounted | null = null;

afterEach(async () => {
  if (view) {
    await view.unmount();
    view = null;
  }
  for (const surfaceId of [QUICK_REPLIES, LOREBOOK, UNIVERSES]) {
    clearDraft(surfaceId);
    clearDraftRuntime(surfaceId);
    clearTabGuards(surfaceId);
  }
  overlayStack.clear();
  setLeaving(false);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

interface EdgeContext {
  container: HTMLDivElement;
  fixture: Fixture;
}

interface EdgeCase {
  edge: string;
  surface: EdgeSurface;
  setup(fixture: Fixture): void;
  run(context: EdgeContext): Promise<void>;
}

function putCalls(fixture: Fixture, pattern: RegExp): Call[] {
  return fixture.calls.filter((call) => call.method === "PUT" && pattern.test(call.path));
}

const EDGE_CASES: EdgeCase[] = [
  {
    // 12 Phase 5 "save during switch": the guard's Save writes the open row and
    // only then does the selection move.
    edge: "save during switch",
    surface: "quick-replies",
    setup(fixture) {
      fixture.quickReplies = [qr("alpha", 0, "tok-a"), qr("beta", 1, "tok-b")];
    },
    async run({ container, fixture }) {
      await waitFor(() => q(container, '[data-ui-row-key="alpha"]') !== null);
      await click(q(container, '[data-ui-row-key="alpha"]'));
      await waitFor(() => q(container, '[data-ui-qr-field="text"]') !== null);
      await typeInto(field(container, '[data-ui-qr-field="text"]'), "alpha edited");
      expect(saveState(container)).toBe("dirty");
      expect(rowSelected(container, "alpha")).toBe("true");

      await click(q(container, '[data-ui-row-key="beta"]'));
      await waitFor(() => dialogButton("Save") !== null);
      expect(detailTitle(container)).toContain("alpha");
      await clickDialog("Save");

      await waitFor(() => putCalls(fixture, /^\/quickreplies\/alpha$/).length === 1);
      const put = putCalls(fixture, /^\/quickreplies\/alpha$/)[0];
      expect(put?.body).toMatchObject({ text: "alpha edited", expected_updated_at: "tok-a" });

      // The write landed and the switch completed together: beta is open, clean.
      await waitFor(() => detailTitle(container).startsWith("beta"));
      await waitFor(() => saveState(container) !== "dirty");
      expect(rowSelected(container, "beta")).toBe("true");
      expect(rowSelected(container, "alpha")).toBe("false");
      expect(fixture.quickReplies.find((row) => row.name === "alpha")?.text).toBe("alpha edited");
      expect(q(container, '[data-ui-alert="conflict"]')).toBeNull();
      expect(q(container, '[data-ui-alert="error"]')).toBeNull();
    },
  },
  {
    // 12 Phase 5 "delete while dirty": the destructive command force-closes the
    // draft, deletes once, prunes the row, and selects the sibling.
    edge: "delete while dirty",
    surface: "quick-replies",
    setup(fixture) {
      fixture.quickReplies = [qr("alpha", 0, "tok-a"), qr("beta", 1, "tok-b")];
    },
    async run({ container, fixture }) {
      await waitFor(() => q(container, '[data-ui-row-key="alpha"]') !== null);
      await click(q(container, '[data-ui-row-key="alpha"]'));
      await waitFor(() => q(container, '[data-ui-qr-field="text"]') !== null);
      await typeInto(field(container, '[data-ui-qr-field="text"]'), "doomed edit");
      expect(saveState(container)).toBe("dirty");

      await click(must(container, "[data-ui-action-destructive]"));
      await waitFor(() => dialogButton("Delete") !== null);
      await clickDialog("Delete");

      await waitFor(
        () => fixture.calls.some((call) => call.method === "DELETE" && call.path === "/quickreplies/alpha"),
      );
      await waitFor(() => q(container, '[data-ui-row-key="alpha"]') === null);
      // The draft was discarded, not saved: no PUT, no guard sheet, no error.
      expect(putCalls(fixture, /^\/quickreplies\//)).toHaveLength(0);
      expect(q(document.body, "[data-ui-dialog-discard]")).toBeNull();
      expect(q(container, '[data-ui-alert="error"]')).toBeNull();
      expect(fixture.quickReplies.some((row) => row.name === "alpha")).toBe(false);

      // The sibling row is open and clean; nothing is half-applied.
      await waitFor(() => detailTitle(container).startsWith("beta"));
      expect(saveButton(container).disabled).toBe(true);
      expect(saveState(container)).not.toBe("dirty");
      expect(rowSelected(container, "beta")).toBe("true");
    },
  },
  {
    // 12 Phase 5 "conflict while dirty": a 409 keeps the local edits and the
    // Reload action adopts the server row without a second write.
    edge: "conflict while dirty",
    surface: "quick-replies",
    setup(fixture) {
      fixture.quickReplies = [qr("alpha", 0, "tok-b")];
      const row = fixture.quickReplies[0];
      if (row !== undefined) row.text = "server text";
      fixture.putStatus = 409;
    },
    async run({ container, fixture }) {
      await waitFor(() => q(container, '[data-ui-row-key="alpha"]') !== null);
      await click(q(container, '[data-ui-row-key="alpha"]'));
      await waitFor(() => q(container, '[data-ui-qr-field="text"]') !== null);
      await waitFor(() => fieldValue(container, '[data-ui-qr-field="text"]') === "server text");
      await typeInto(field(container, '[data-ui-qr-field="text"]'), "local text");
      await click(saveButton(container));

      await waitFor(() => q(container, '[data-ui-alert="conflict"]') !== null);
      expect(saveState(container)).toBe("conflict");
      expect(q(container, '[data-ui-alert="conflict"]')?.textContent).toContain(
        "This item was changed in another window.",
      );
      // Local edits survive a conflict; nothing was written.
      expect(fieldValue(container, '[data-ui-qr-field="text"]')).toBe("local text");
      expect(putCalls(fixture, /^\/quickreplies\//)).toHaveLength(1);
      expect(fixture.quickReplies[0]?.text).toBe("server text");

      // Reload adopts the 409 row: clean field, clean region, row still open.
      await click(must(container, "[data-ui-reload]"));
      await waitFor(() => fieldValue(container, '[data-ui-qr-field="text"]') === "server text");
      await waitFor(() => saveState(container) === "clean");
      expect(q(container, '[data-ui-alert="conflict"]')).toBeNull();
      expect(saveButton(container).disabled).toBe(true);
      expect(rowSelected(container, "alpha")).toBe("true");
      expect(q(container, '[data-ui-row-key="alpha"]')).not.toBeNull();
    },
  },
  {
    // 12 Phase 5 "token mismatch after idle external write": the save carries the
    // token loaded at open time; the server's newer row rejects it and the local
    // edit is not silently overwritten.
    edge: "token mismatch after idle external write",
    surface: "quick-replies",
    setup(fixture) {
      fixture.quickReplies = [qr("alpha", 0, "tok-a")];
    },
    async run({ container, fixture }) {
      await waitFor(() => q(container, '[data-ui-row-key="alpha"]') !== null);
      await click(q(container, '[data-ui-row-key="alpha"]'));
      await waitFor(() => q(container, '[data-ui-qr-field="text"]') !== null);

      // Another window writes the same row while this draft is idle.
      const external = fixture.quickReplies[0];
      if (external !== undefined) {
        external.text = "server after external";
        external.updated_at_token = "tok-b";
      }

      await typeInto(field(container, '[data-ui-qr-field="text"]'), "local edit");
      await click(saveButton(container));

      await waitFor(() => q(container, '[data-ui-alert="conflict"]') !== null);
      const put = putCalls(fixture, /^\/quickreplies\/alpha$/)[0];
      expect(put?.body?.expected_updated_at).toBe("tok-a");
      expect(fixture.quickReplies[0]?.text).toBe("server after external");
      expect(saveState(container)).toBe("conflict");
      expect(fieldValue(container, '[data-ui-qr-field="text"]')).toBe("local edit");
      expect(rowSelected(container, "alpha")).toBe("true");
    },
  },
  {
    // 12 Phase 5 "404 at Save (no resurrect)": a hard error, the draft stays, no
    // create is attempted, and the next edit returns the region to dirty.
    edge: "404 at Save (no resurrect)",
    surface: "quick-replies",
    setup(fixture) {
      fixture.quickReplies = [qr("alpha", 0, "tok-a")];
      fixture.putStatus = 404;
    },
    async run({ container, fixture }) {
      await waitFor(() => q(container, '[data-ui-row-key="alpha"]') !== null);
      await click(q(container, '[data-ui-row-key="alpha"]'));
      await waitFor(() => q(container, '[data-ui-qr-field="text"]') !== null);
      await typeInto(field(container, '[data-ui-qr-field="text"]'), "kept locally");
      await click(saveButton(container));

      await waitFor(() => q(container, '[data-ui-alert="error"]') !== null);
      expect(q(container, '[data-ui-alert="error"]')?.textContent).toContain(
        "quick reply not found",
      );
      expect(saveState(container)).toBe("error");
      expect(fieldValue(container, '[data-ui-qr-field="text"]')).toBe("kept locally");
      // One attempt, no second row created, no delete, and the list still has it.
      expect(putCalls(fixture, /^\/quickreplies\//)).toHaveLength(1);
      expect(fixture.calls.some((call) => call.method === "DELETE")).toBe(false);
      expect(q(container, '[data-ui-row-key="alpha"]')).not.toBeNull();
      expect(rowSelected(container, "alpha")).toBe("true");

      // The error is not sticky: an edit returns the region to dirty.
      await typeInto(field(container, '[data-ui-qr-field="text"]'), "kept locally again");
      await waitFor(() => saveState(container) === "dirty");
      expect(q(container, '[data-ui-alert="error"]')).toBeNull();
    },
  },
  {
    // 12 Phase 5 "cap refusal": above 100 selected the bulk bar refuses to run.
    // The surface has no select-all, so the 101 selections come from 11 filtered
    // batches: narrowing the entries list keeps each click's render small, and
    // the selection survives the filter (6.1) exactly as it does for a user.
    edge: "cap refusal",
    surface: "lorebook",
    setup(fixture) {
      const entries: Record<string, LorebookSpec> = {};
      for (let index = 0; index < 101; index += 1) {
        entries[`cap-${String(index).padStart(3, "0")}`] = entrySpec(`Cap entry ${index}`);
      }
      fixture.books = [{ type: "user", id: "7L7_Big", name: "7L7_Big", entries }];
    },
    async run({ container, fixture }) {
      const bookKey = bookKeyOf("user", "7L7_Big");
      await waitFor(() => q(container, `[data-ui-row-key="${bookKey}"]`) !== null);
      await click(q(container, `[data-ui-row-key="${bookKey}"]`));
      // The 101-entry book virtualizes on first open; the first batch's search
      // narrows the list before anything is clicked.
      await waitFor(() => q(container, 'input[aria-label="Search entries"]') !== null);

      const search = () => field(container, 'input[aria-label="Search entries"]');
      let selected = 0;
      for (let batch = 0; batch < 11; batch += 1) {
        const prefix = `cap-${String(batch).padStart(2, "0")}`;
        const expected = batch < 10 ? 10 : 1;
        await typeInto(search(), prefix);
        // The previous batch's rows are still visible until the debounced query
        // commits, so the wait pins the names, not just the count.
        const batchRows = (): HTMLElement[] =>
          Array.from(container.querySelectorAll<HTMLElement>("[data-ui-lorebook-entry-row]"));
        await waitFor(
          () =>
            batchRows().length === expected &&
            batchRows().every((row) =>
              (row.getAttribute("data-ui-lorebook-entry-row") ?? "").startsWith(prefix),
            ),
        );
        const boxes = Array.from(
          container.querySelectorAll<HTMLInputElement>("[data-ui-lorebook-entry-check]"),
        );
        expect(boxes).toHaveLength(expected);
        await act(async () => {
          for (const box of boxes) box.click();
        });
        selected += expected;
        await waitFor(
          () => q(container, "[data-ui-lorebook-bulk-count]")?.textContent === `${selected} selected`,
        );
      }

      expect(q(container, "[data-ui-lorebook-bulk-cap]")?.textContent).toBe("Select at most 100");
      const enable = must<HTMLButtonElement>(container, "[data-ui-lorebook-bulk-enable]");
      const disable = must<HTMLButtonElement>(container, "[data-ui-lorebook-bulk-disable]");
      expect(enable.disabled).toBe(true);
      expect(disable.disabled).toBe(true);
      // The refusal is enforced, not merely labelled: nothing was written.
      expect(putCalls(fixture, /^\/lorebook\/entry/)).toHaveLength(0);
      expect(q(container, "[data-ui-lorebook-bulk-count]")?.textContent).toBe("101 selected");
    },
  },
  {
    // 12 Phase 5 "bulk includes the open dirty row": the bar names the gate and
    // refuses to run while that entry has unsaved edits.
    edge: "bulk includes the open dirty row",
    surface: "lorebook",
    setup(fixture) {
      fixture.books = [
        {
          type: "user",
          id: "7L7_Notes",
          name: "7L7_Notes",
          entries: { Alpha: entrySpec("A text."), Beta: entrySpec("B text."), Gamma: entrySpec("C text.") },
        },
      ];
    },
    async run({ container, fixture }) {
      const bookKey = bookKeyOf("user", "7L7_Notes");
      await waitFor(() => q(container, `[data-ui-row-key="${bookKey}"]`) !== null);
      await click(q(container, `[data-ui-row-key="${bookKey}"]`));
      await waitFor(() => q(container, '[data-ui-lorebook-entry-row="Alpha"]') !== null);
      await click(q(container, '[data-ui-lorebook-entry-row="Alpha"]'));
      await waitFor(() => q(container, "[data-ui-lorebook-entry-description]") !== null);
      await typeInto(field(container, "[data-ui-lorebook-entry-description]"), "Dirty text.");
      expect(saveState(container)).toBe("dirty");

      await click(
        q(container, '[data-ui-lorebook-entry-row="Alpha"] [data-ui-lorebook-entry-check]'),
      );
      await waitFor(() => q(container, "[data-ui-lorebook-bulk-dirty]") !== null);
      expect(q(container, "[data-ui-lorebook-bulk-dirty]")?.textContent).toBe(
        "Save or discard the open entry first.",
      );
      expect(must<HTMLButtonElement>(container, "[data-ui-lorebook-bulk-enable]").disabled).toBe(
        true,
      );
      expect(must<HTMLButtonElement>(container, "[data-ui-lorebook-bulk-disable]").disabled).toBe(
        true,
      );
      expect(putCalls(fixture, /^\/lorebook\/entry/)).toHaveLength(0);

      // The open draft is untouched by the refused bulk action.
      expect(fieldValue(container, "[data-ui-lorebook-entry-description]")).toBe("Dirty text.");
      expect(saveButton(container).disabled).toBe(false);
    },
  },
  {
    // 12 Phase 5 "child command then parent Save (no 409)": the child write
    // returns the card's new token and the channel adopts it, and the parent
    // Save's echo returns the whole region to `clean`.
    edge: "child command then parent Save (no 409)",
    surface: "universes",
    setup(fixture) {
      const card = universeCard();
      fixture.universes.set(card.name, card);
    },
    async run({ container, fixture }) {
      await waitFor(() => q(container, "[data-ui-universe-editor]") !== null);
      await clickTab(container, "Characters");
      await click(q(container, "[data-ui-card-new]"));
      await waitFor(() => q(container, "[data-ui-character-name]") !== null);
      await typeInto(field(container, "[data-ui-character-name]"), "Asha");
      await click(q(container, "[data-ui-card-save]"));

      await waitFor(
        () =>
          fixture.calls.some(
            (call) =>
              call.method === "POST" && call.path === "/universes/7L7_Mira/characters",
          ),
      );
      await waitFor(() => (fixture.universes.get("7L7_Mira")?.characters?.length ?? 0) === 1);
      const adopted = fixture.universes.get("7L7_Mira")?.updated_at ?? "";
      expect(adopted).not.toBe("t1");

      await clickTab(container, "General");
      await typeInto(field(container, "[data-ui-universe-note]"), "Parent edit.");
      await click(q(container, "[data-ui-save]"));

      await waitFor(() => putCalls(fixture, /^\/universes\/7L7_Mira$/).length === 1);
      const put = putCalls(fixture, /^\/universes\/7L7_Mira$/)[0];
      expect(put?.body?.expected_updated_at).toBe(adopted);
      // The child's own write is never a conflict and never a save failure.
      expect(q(container, '[data-ui-alert="conflict"]')).toBeNull();
      expect(q(container, '[data-ui-alert="error"]')).toBeNull();
      expect(saveState(container)).not.toBe("conflict");
      expect(saveState(container)).not.toBe("error");

      // Both writes are on the server card, and the editor keeps the saved cast.
      const saved = fixture.universes.get("7L7_Mira");
      expect(saved?.note).toBe("Parent edit.");
      expect(saved?.characters?.length).toBe(1);
      expect(saved?.updated_at).not.toBe(adopted);
      expect(fieldValue(container, "[data-ui-universe-note]")).toBe("Parent edit.");
      await clickTab(container, "Characters");
      await waitFor(() => container.querySelectorAll("[data-ui-card-row]").length === 1);
      expect(rowSelected(container, "7L7_Mira")).toBe("true");

      // The saved echo (new `updated_at`) is adopted into the live card, so the
      // region leaves dirty through the `saved` hold instead of pinning dirty.
      await waitFor(() => saveState(container) === "clean");
      expect(q(container, "[data-ui-save-label]")?.textContent).toBe("All changes saved");
      expect(saveButton(container).disabled).toBe(true);
      expect(q(container, '[data-ui-alert="conflict"]')).toBeNull();
      expect(q(container, '[data-ui-alert="error"]')).toBeNull();
    },
  },
];

let releaseGuard: (() => void) | null = null;

describe("section 12 Phase 5 edge matrix", () => {
  beforeEach(() => {
    // The real sheet: a guard decision is a user-visible outcome here.
    releaseGuard = installEditorLeaveGuard();
  });

  afterEach(() => {
    releaseGuard?.();
    releaseGuard = null;
  });

  it.each(EDGE_CASES)("$edge", async (edge) => {
    const fixture = newFixture();
    edge.setup(fixture);
    stubFetch(fixture);
    const mounted = await mountSurface(edge.surface);
    view = mounted;
    await edge.run({ container: mounted.container, fixture });
  });
});

