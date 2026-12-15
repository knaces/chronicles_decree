// @vitest-environment happy-dom
// The settings collection host (ui-collections-guided.md 6.1): one shell, one
// selection, the surface's footer as the only action region, per-selection
// channels, and a redirect for a tab whose module has not landed.
//
// The host reads the route through `SettingsCollectionHost`; the checklist here
// mounts `SettingsCollectionView` with a fixture registry and a fixed tab, so a
// test never depends on whichever surface modules have landed.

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
import { SettingsCollectionView } from "./settings-collection-page";
import type { CollectionTabId } from "./collection-tabs";
import type { CollectionSurfaceDef } from "./surface";
import { flush, waitUntil } from "../../test/wait-for";

// A full-suite run shares the CPU, and the shared `waitUntil` budget is 10 s;
// the per-file budget keeps a genuine hang reportable at 20 s, not 5 s.
vi.setConfig({ testTimeout: 20_000 });

const SURFACE = "settings:connections";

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
  channels?: CollectionSurfaceDef["channels"];
  id?: CollectionTabId;
}

/** A surface that places the host's action props in the one detail footer. */
function fixtureSurface({ channels, id = "connections" }: FixtureOptions = {}): CollectionSurfaceDef {
  return {
    id,
    title: "Connections",
    ...(channels === undefined ? {} : { channels }),
    render: ({ actions, selection, onSelect }) => (
      <CollectionDetail
        title="Detail"
        compact={false}
        selectionKey={selection}
        footer={<ActionRegion {...actions} />}
      >
        <button type="button" data-ui-test-select onClick={() => onSelect("connection:1")}>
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

/**
 * One tiny router: `/page` renders the host, `/settings/$tab` is the redirect
 * target, and `/` is the landing route. The host under test is not route-mounted,
 * so the fixture registry stays the only source of surfaces.
 */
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

describe("settings collection host", () => {
  it("renders one action region: the surface footer, not the shell track", async () => {
    stubAuth("user");
    const surfaces = new Map<CollectionTabId, CollectionSurfaceDef>([
      ["connections", fixtureSurface()],
    ]);
    const shown = await show(
      <SettingsCollectionView host={fakeHost()} tab="connections" surfaces={surfaces} />,
    );
    await waitUntil(() => shown.container.querySelector("[data-ui-editor-root]") !== null);

    expect(shown.container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
    expect(
      shown.container
        .querySelector("[data-ui-action-region]")
        ?.getAttribute("data-ui-action-mode"),
    ).toBe("draft");
    // The shell's own footer track stayed collapsed: no second bar above the
    // surface's footer.
    expect(shown.container.querySelectorAll("[data-ui-action-region][data-ui-action-mode='command']")).toHaveLength(
      0,
    );
    expect(shown.container.querySelector("[data-ui-collection-detail]")).not.toBeNull();
  });

  it("rebuilds the channels for the selected entity", async () => {
    stubAuth("user");
    const channels = vi.fn<NonNullable<CollectionSurfaceDef["channels"]>>(() => []);
    const surfaces = new Map<CollectionTabId, CollectionSurfaceDef>([
      ["connections", fixtureSurface({ channels })],
    ]);
    const shown = await show(
      <SettingsCollectionView host={fakeHost()} tab="connections" surfaces={surfaces} />,
    );
    await waitUntil(() => shown.container.querySelector("[data-ui-test-select]") !== null);

    expect(channels.mock.calls.at(-1)?.[1]).toBeNull();
    const callsBefore = channels.mock.calls.length;

    const select = shown.container.querySelector<HTMLElement>("[data-ui-test-select]");
    await act(async () => {
      select?.click();
    });
    await waitUntil(
      () =>
        shown.container.querySelector("[data-ui-test-selection]")?.textContent ===
        "connection:1",
    );

    expect(channels.mock.calls.length).toBeGreaterThan(callsBefore);
    expect(channels.mock.calls.at(-1)?.[1]).toBe("connection:1");
  });

  it("redirects a collection tab whose surface has not landed", async () => {
    stubAuth("user");
    const shown = await show(
      <SettingsCollectionView
        host={fakeHost()}
        tab="regex"
        surfaces={new Map<CollectionTabId, CollectionSurfaceDef>()}
      />,
    );
    await waitUntil(() => shown.pathname() === "/settings/chat-config");

    expect(shown.pathname()).toBe("/settings/chat-config");
    expect(shown.container.querySelector("[data-ui-test-settings]")).not.toBeNull();
    expect(shown.container.textContent ?? "").not.toMatch(
      /not found|unknown|forbidden|unavailable/i,
    );
  });

  it("renders the locked admin collection surface in place for a non-admin", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      if (url === "/auth/status") {
        return jsonResponse({
          mode: "multi",
          setup_required: false,
          authenticated: true,
          user: { id: 1, username: "ann", role: "user", password_set: true },
        });
      }
      return jsonResponse({ error: `unexpected ${url}` }, 500);
    });
    const usersSurface: CollectionSurfaceDef = {
      id: "users",
      title: "Users",
      render: () => <div data-ui-test-users-render />,
    };
    const surfaces = new Map<CollectionTabId, CollectionSurfaceDef>([["users", usersSurface]]);
    const shown = await show(
      <SettingsCollectionView host={fakeHost()} tab="users" surfaces={surfaces} />,
    );
    await waitUntil(() => shown.container.querySelector("[data-ui-users-absent]") !== null);

    expect(shown.pathname()).toBe("/page");
    const editor = shown.container.querySelector(
      '[data-ui-editor-root][data-ui-surface="editor"]',
    );
    expect(editor?.textContent ?? "").toContain("Admin required");
    expect(shown.container.querySelector("[data-ui-users-absent]")?.textContent).toContain(
      "Account management is for admins only.",
    );
    expect(shown.container.querySelector("[data-ui-test-users-render]")).toBeNull();
    expect(shown.container.querySelector('[data-ui-page="chat-config"]')).toBeNull();
    expect(shown.container.querySelectorAll("[data-ui-action-region]")).toHaveLength(0);
    expect(calls).toContain("/auth/status");
    expect(calls.some((url) => url === "/users" || url.startsWith("/users/"))).toBe(false);
  });

  it("fails closed on a failed auth read but still renders the selection-free page", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error("offline");
    });
    const surfaces = new Map<CollectionTabId, CollectionSurfaceDef>([
      ["connections", fixtureSurface()],
    ]);
    const shown = await show(
      <SettingsCollectionView host={fakeHost()} tab="connections" surfaces={surfaces} />,
    );
    await waitUntil(() => shown.container.querySelector("[data-ui-editor-root]") !== null);

    // No role means no admin row; the profile collection still mounts.
    expect(shown.container.querySelector('[data-ui-nav-item="users"]')).toBeNull();
    expect(shown.container.querySelector('[data-ui-nav-item="connections"]')).not.toBeNull();
    expect(shown.pathname()).toBe("/page");
  });
});
