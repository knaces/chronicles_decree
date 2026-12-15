// @vitest-environment happy-dom
// Universe General JSON mode (ui-collections-guided.md 6.7, C-07). The three
// raw arrays are parsed on every keystroke: a parsed edit goes straight into
// the card draft, so the one dirty verdict arms Ctrl+S and the leave guard, and
// an unparsed edit stays local, leaves the draft clean, and blocks Save with a
// persistent inline alert.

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
import type { UniverseCard, UniverseSummary } from "../../../api/entities";
import { clearDraftRuntime } from "../../../editor/draft-controller";
import { clearDraft } from "../../../editor/draft-store";
import { clearTabGuards, isTabDirty } from "../../../shell/tabs/dirty-guard";
import type { HostContext } from "../../../host/host-boot";
import { LibraryPageView } from "../../pages/library-page";
import type { LibraryKind } from "../../kinds";
import type { LibrarySurfaceDef } from "../../surface";
import { flush, waitUntil } from "../../../test/wait-for";
import { surface } from "./surface";

// A full-suite run shares the CPU, and the shared `waitUntil` budget is 10 s;
// the per-file budget keeps a genuine hang reportable at 20 s, not 5 s.
vi.setConfig({ testTimeout: 20_000 });

const KIND = "universes" as LibraryKind;
const SURFACE_ID = "library:universes";
const CARD_NAME = "7L7_Mira";

interface Server {
  card: UniverseCard;
  puts: number;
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

function card(): UniverseCard {
  return {
    name: CARD_NAME,
    note: "A harbor world.",
    created_by: "ann",
    version: "1.0",
    updated_at: "t1",
    tags: ["harbor"],
    instructions: [{ name: "Tone", instructions: "Slow." }],
    post_instructions: [],
    scenarios: [{ name: "Arrival", first_messages: ["Hello."] }],
    characters: [],
  };
}

function summary(row: UniverseCard): UniverseSummary {
  return {
    name: row.name,
    note: row.note,
    created_by: row.created_by,
    version: row.version,
    tags: row.tags,
    instruction_sets: row.instructions?.length ?? 0,
    scenarios: row.scenarios?.length ?? 0,
    source: "user",
    created: "2026-12-13",
  };
}

function makeServer(): Server {
  return { card: card(), puts: 0 };
}

function stubFetch(server: Server): void {
  vi.stubGlobal("fetch", async (input: string, init?: { method?: string }) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url === "/auth/status") {
      return respond({
        mode: "multi",
        setup_required: false,
        authenticated: true,
        user: { id: 1, username: "ann", role: "user", password_set: true },
      });
    }
    if (url === "/universes" && method === "GET") {
      return respond({ universes: [summary(server.card)] });
    }
    if (url === `/universes/${CARD_NAME}` && method === "GET") {
      return respond(server.card);
    }
    if (url === `/universes/${CARD_NAME}` && method === "PUT") {
      server.puts += 1;
      return respond(server.card);
    }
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
  server: Server;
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
  return { container, root, queryClient, server };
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

async function show(server: Server = makeServer()): Promise<Mounted> {
  const mounted = await mount(server);
  view = mounted;
  await waitUntil(() => mounted.container.querySelector("[data-ui-universe-editor]") !== null);
  return mounted;
}

async function type(root: ParentNode, selector: string, value: string): Promise<void> {
  const wrapper = root.querySelector<HTMLElement>(selector);
  const input = wrapper?.matches("textarea")
    ? (wrapper as HTMLTextAreaElement)
    : wrapper?.querySelector<HTMLTextAreaElement>("textarea");
  if (!input) throw new Error(`missing ${selector}`);
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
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

function saveButton(root: ParentNode): HTMLButtonElement | null {
  return root.querySelector<HTMLButtonElement>("[data-ui-save]");
}

function alertOf(root: ParentNode): HTMLElement | null {
  return root.querySelector<HTMLElement>("[data-ui-universe-json-error]");
}

function inputValue(node: HTMLElement): string {
  const input = node.matches("input,textarea")
    ? (node as HTMLInputElement | HTMLTextAreaElement)
    : node.querySelector<HTMLInputElement | HTMLTextAreaElement>("input,textarea");
  return input?.value ?? "";
}

function valueOf(root: ParentNode, selector: string): string {
  const node = root.querySelector<HTMLElement>(selector);
  if (node === null) throw new Error(`missing ${selector}`);
  return inputValue(node);
}

const SCENARIOS_JSON = JSON.stringify(
  [
    { name: "Dawn", instruction: "First light on the docks." },
    { name: "Dusk", instruction: "Fog rolls back in." },
  ],
  null,
  2,
);

const INSTRUCTIONS_JSON = JSON.stringify([{ name: "Mood", instructions: "Salt and rust." }], null, 2);

describe("universe General JSON mode", () => {
  it("commits a parsed edit to the draft and arms the leave guard", async () => {
    const shown = await show();
    await switchMode(shown.container, "json");
    expect(alertOf(shown.container)).toBeNull();
    expect(isTabDirty(SURFACE_ID)).toBe(false);

    await type(shown.container, '[data-ui-universe-json="scenarios"]', SCENARIOS_JSON);

    expect(alertOf(shown.container)).toBeNull();
    expect(isTabDirty(SURFACE_ID)).toBe(true);
    expect(saveButton(shown.container)?.disabled).toBe(false);
  }, 20000);

  it("keeps an unparsed edit out of the draft and blocks Save", async () => {
    const shown = await show();
    await switchMode(shown.container, "json");

    await type(shown.container, '[data-ui-universe-json="scenarios"]', "[{not json");

    const alert = alertOf(shown.container);
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain("Save is blocked");
    expect(isTabDirty(SURFACE_ID)).toBe(false);
    expect(saveButton(shown.container)?.disabled).toBe(true);

    await act(async () => {
      saveButton(shown.container)?.click();
    });
    await flush();
    expect(shown.server.puts).toBe(0);
  }, 20000);

  it("switching back to Form keeps the parsed arrays", async () => {
    const shown = await show();
    await switchMode(shown.container, "json");

    await type(shown.container, '[data-ui-universe-json="instructions"]', INSTRUCTIONS_JSON);
    await type(shown.container, '[data-ui-universe-json="scenarios"]', SCENARIOS_JSON);
    await switchMode(shown.container, "form");

    const scenarioNames = [
      ...shown.container.querySelectorAll<HTMLElement>("[data-ui-scenario-name]"),
    ].map(inputValue);
    const ruleNames = [
      ...shown.container.querySelectorAll<HTMLElement>("[data-ui-rule-name]"),
    ].map(inputValue);

    expect(alertOf(shown.container)).toBeNull();
    expect(scenarioNames).toEqual(["Dawn", "Dusk"]);
    expect(ruleNames).toEqual(["Mood"]);
    expect(isTabDirty(SURFACE_ID)).toBe(true);
    expect(valueOf(shown.container, "[data-ui-universe-note]")).toBe("A harbor world.");
  }, 20000);
});
