// @vitest-environment happy-dom
// The library page host (ui-collections-guided.md 5.5/6.7): one shell at
// `bounds="fill"` with no settings nav, the surface footer as the only action
// region, per-selection channels, and a landing redirect for a kind whose
// surface has not landed.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { CollectionDetail } from "../../collections/collection-detail";
import { ActionRegion } from "../../editor/action-region";
import { clearDraftRuntime } from "../../editor/draft-controller";
import { clearDraft } from "../../editor/draft-store";
import { clearTabGuards } from "../../shell/tabs/dirty-guard";
import type { HostContext } from "../../host/host-boot";
import { LibraryPageView } from "./library-page";
import type { LibraryKind } from "../kinds";
import type { LibrarySurfaceDef } from "../surface";
import { flush, waitUntil } from "../../test/wait-for";

// A full-suite run shares the CPU, and the shared `waitUntil` budget is 10 s;
// the per-file budget keeps a genuine hang reportable at 20 s, not 5 s.
vi.setConfig({ testTimeout: 20_000 });

const SURFACE = "library:lorebook";

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status < 400,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

/** `GET /auth/status` only; every other read is a loud test failure. */
function stubAuth(role: "admin" | "user" | null): void {
  vi.stubGlobal("fetch", async (url: string) => {
    if (url === "/auth/status") {
      return jsonResponse({
        mode: "multi",
        setup_required: false,
        authenticated: role !== null,
        user:
          role === null
            ? null
            : { id: 1, username: "ann", role, password_set: true },
      });
    }
    return jsonResponse({ error: `unexpected ${url}` }, 500);
  });
}

function fakeHost(): HostContext {
  return {
    uiId: "react",
    client: {} as HostContext["client"],
    rows: new Map(),
    sync: { subscribe: () => () => {}, close: () => {} } as unknown as HostContext["sync"],
    profileName: "Ann",
    chatId: null,
    read: async () => {},
  };
}

interface FixtureOptions {
  channels?: LibrarySurfaceDef["channels"];
  id?: LibraryKind;
}

/** A surface that places the host's action props in the one detail footer. */
function fixtureSurface({ channels, id = "lorebook" }: FixtureOptions = {}): LibrarySurfaceDef {
  return {
    id,
    title: "Lorebook",
    ...(channels === undefined ? {} : { channels }),
    render: ({ actions, selection, onSelect }) => (
      <CollectionDetail
        title="Book"
        compact={false}
        selectionKey={selection}
        footer={<ActionRegion {...actions} />}
      >
        <button type="button" data-ui-test-select onClick={() => onSelect("book:world:1")}>
          select
        </button>
        <span data-ui-test-selection>{selection ?? "none"}</span>
      </CollectionDetail>
    ),
  };
}

interface Mounted {
  container: HTMLDivElement;
  pathname(): string;
  unmount(): Promise<void>;
}

/** One tiny router: `/page` renders the host and `/` is the redirect target. */
async function mountView(node: ReactElement): Promise<Mounted> {
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const landingRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <div data-ui-test-landing />,
  });
  const pageRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "page",
    component: () => node,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([landingRoute, pageRoute]),
    history: createMemoryHistory({ initialEntries: ["/page"] }),
  });

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <MantineProvider>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </MantineProvider>,
    );
  });
  await flush();
  return {
    container,
    pathname: () => router.state.location.pathname,
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      queryClient.clear();
      container.remove();
    },
  };
}

let view: Mounted | null = null;

afterEach(async () => {
  if (view) {
    await view.unmount();
    view = null;
  }
  clearDraft(SURFACE);
  clearDraftRuntime(SURFACE);
  clearTabGuards(SURFACE);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function show(node: ReactElement): Promise<Mounted> {
  return mountView(node).then((mounted) => {
    view = mounted;
    return mounted;
  });
}

describe("library page host", () => {
  it("renders one action region, no nav, and the kind's title", async () => {
    stubAuth("user");
    const surfaces = new Map<LibraryKind, LibrarySurfaceDef>([
      ["lorebook", fixtureSurface()],
    ]);
    const shown = await show(
      <LibraryPageView host={fakeHost()} kind="lorebook" surfaces={surfaces} />,
    );
    await waitUntil(() => shown.container.querySelector("[data-ui-editor-root]") !== null);

    expect(shown.container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
    expect(
      shown.container
        .querySelector("[data-ui-action-region]")
        ?.getAttribute("data-ui-action-mode"),
    ).toBe("draft");
    expect(shown.container.querySelector("[data-ui-editor-nav]")).toBeNull();
    expect(shown.container.querySelector("[data-ui-editor-title]")?.textContent).toBe("Lorebook");
    expect(
      shown.container.querySelector("[data-ui-editor-scope]")?.getAttribute("data-ui-editor-scope"),
    ).toBe("profile");
    expect(shown.container.querySelector("[data-ui-collection-detail]")).not.toBeNull();
  });

  it("rebuilds the channels for the selected entity", async () => {
    stubAuth("user");
    const channels = vi.fn<NonNullable<LibrarySurfaceDef["channels"]>>(() => []);
    const surfaces = new Map<LibraryKind, LibrarySurfaceDef>([
      ["lorebook", fixtureSurface({ channels })],
    ]);
    const shown = await show(
      <LibraryPageView host={fakeHost()} kind="lorebook" surfaces={surfaces} />,
    );
    await waitUntil(() => shown.container.querySelector("[data-ui-test-select]") !== null);

    expect(channels.mock.calls.at(-1)?.[1]).toBeNull();
    await act(async () => {
      shown.container.querySelector<HTMLElement>("[data-ui-test-select]")?.click();
    });
    await waitUntil(
      () =>
        shown.container.querySelector("[data-ui-test-selection]")?.textContent ===
        "book:world:1",
    );
    expect(channels.mock.calls.at(-1)?.[1]).toBe("book:world:1");
  });

  it("keeps the page host and the page's draft identity", async () => {
    stubAuth("user");
    // The window body uses the instance key (`lorebook@chat:12`); the page must
    // stay on `library:lorebook` so the two hosts never share a draft (D-7-4).
    const channels = vi.fn<NonNullable<LibrarySurfaceDef["channels"]>>(() => []);
    const surfaces = new Map<LibraryKind, LibrarySurfaceDef>([
      ["lorebook", fixtureSurface({ channels })],
    ]);
    const shown = await show(
      <LibraryPageView host={fakeHost()} kind="lorebook" surfaces={surfaces} />,
    );
    await waitUntil(() => shown.container.querySelector("[data-ui-editor-root]") !== null);

    expect(
      shown.container.querySelector("[data-ui-editor-root]")?.getAttribute("data-ui-editor-host"),
    ).toBe("page");
    expect(shown.container.querySelector('[data-ui-library-surface-host="page"]')).not.toBeNull();
    expect(channels.mock.calls.at(-1)?.[0].surfaceId).toBe(SURFACE);
  });

  it("redirects an unregistered kind to the landing route", async () => {
    stubAuth("user");
    const shown = await show(
      <LibraryPageView
        host={fakeHost()}
        kind="promptbook"
        surfaces={new Map<LibraryKind, LibrarySurfaceDef>([["lorebook", fixtureSurface()]])}
      />,
    );
    await waitUntil(() => shown.pathname() === "/");

    expect(shown.pathname()).toBe("/");
    expect(shown.container.querySelector("[data-ui-test-landing]")).not.toBeNull();
    expect(shown.container.textContent ?? "").not.toMatch(
      /not found|unknown|forbidden|unavailable/i,
    );
  });

  it("redirects a non-kind segment to the landing route", async () => {
    stubAuth("user");
    const shown = await show(
      <LibraryPageView
        host={fakeHost()}
        kind="connections"
        surfaces={new Map<LibraryKind, LibrarySurfaceDef>([["lorebook", fixtureSurface()]])}
      />,
    );
    await waitUntil(() => shown.pathname() === "/");
    expect(shown.pathname()).toBe("/");
  });
});
