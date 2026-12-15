// @vitest-environment happy-dom
// The composite connections navigator (ui-collections-guided.md 6.2, 11.2):
// three panels, 56/56/60 heights, typed keys, the compact section Select, the
// session-only cache grouping, and virtualization above the collection
// threshold.

import type { ReactElement } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Mock } from "vitest";
import type { API, CacheGroup, Connection, SecretInfo } from "../../../api/entities";
import { flush, waitUntil } from "../../../test/wait-for";
import { ConnectionsNavigator } from "./navigator";

const SURFACE = "settings:connections";

// A full-suite run shares the CPU, and the shared `waitUntil` budget is 10 s;
// the per-file budget keeps a genuine hang reportable at 20 s, not 5 s.
vi.setConfig({ testTimeout: 20_000 });

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status < 400,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

interface Fixtures {
  secrets?: SecretInfo[];
  apis?: API[];
  connections?: Connection[];
  groups?: CacheGroup[];
  groupsStatus?: number;
  providers?: unknown[];
}

interface Server {
  fetch: Mock;
}

function stubServer(fixtures: Fixtures): Server {
  const fetchMock = vi.fn(async (url: string) => {
    if (url === "/secrets") return jsonResponse({ secrets: fixtures.secrets ?? [] });
    if (url === "/apis") return jsonResponse({ apis: fixtures.apis ?? [] });
    if (url === "/connections") return jsonResponse({ connections: fixtures.connections ?? [] });
    if (url === "/connections/cache-groups") {
      return fixtures.groupsStatus === undefined
        ? jsonResponse({ groups: fixtures.groups ?? [] })
        : jsonResponse({ error: "cache groups unavailable" }, fixtures.groupsStatus);
    }
    if (url === "/user") return jsonResponse({ name: "Ann", config: {}, updated_at: "t" });
    if (url === "/providers") return jsonResponse({ providers: fixtures.providers ?? [] });
    return jsonResponse({ error: `unexpected ${url}` }, 500);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetch: fetchMock };
}

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function mountNavigator(options: {
  fixtures: Fixtures;
  compact?: boolean;
  onSelect?: (key: string) => void;
}): Promise<Mounted> {
  const onSelect = options.onSelect ?? (() => {});
  function Harness(): ReactElement {
    return (
      <ConnectionsNavigator
        surfaceId={SURFACE}
        selection={null}
        onSelect={onSelect}
        {...(options.compact === undefined ? {} : { compact: options.compact })}
      />
    );
  }
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <MantineProvider>
        <QueryClientProvider client={client}>
          <Harness />
        </QueryClientProvider>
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
      client.clear();
      container.remove();
    },
  };
}

const APIS: API[] = [
  { id: 3, name: "OpenRouter", connection: "https://openrouter.ai/api/v1", protocol: "openrouter" },
];
const CONNECTIONS: Connection[] = [
  {
    id: 1,
    type: "chat",
    name: "Claude",
    api_id: 3,
    config: { model: "anthropic/claude" },
  },
  {
    id: 2,
    type: "chat",
    name: "Claude reasoning",
    api_id: 3,
    config: { model: "anthropic/claude" },
  },
];
const SECRETS: SecretInfo[] = [
  { name: "openai", account: "work" },
  { name: "bare", account: "" },
];
const GROUPS: CacheGroup[] = [
  {
    key: "g1",
    endpoint: "https://openrouter.ai/api/v1",
    provider: "anthropic",
    model: "anthropic/claude",
    variants: [
      { key: "v1", label: "standard", connections: [{ id: 1, name: "Claude", type: "chat" }] },
      {
        key: "v2",
        label: "reasoning",
        connections: [{ id: 2, name: "Claude reasoning", type: "chat" }],
      },
    ],
  },
];

function connections(count: number): Connection[] {
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    type: "chat" as const,
    name: `Connection ${index + 1}`,
    api_id: 3,
    config: { model: `model-${index}` },
  }));
}

let view: Mounted | null = null;

afterEach(async () => {
  if (view) {
    await view.unmount();
    view = null;
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

async function show(options: Parameters<typeof mountNavigator>[0]): Promise<Mounted> {
  stubServer(options.fixtures);
  view = await mountNavigator(options);
  return view;
}

describe("connections navigator", () => {
  it("shows the three panels with 56/56/60 rows", async () => {
    const shown = await show({ fixtures: { secrets: SECRETS, apis: APIS, connections: CONNECTIONS, groups: GROUPS } });
    await waitUntil(() => shown.container.querySelectorAll("[data-ui-connection-row]").length === 2);

    expect(shown.container.querySelector('[data-ui-panel="secrets"]')).not.toBeNull();
    expect(shown.container.querySelector('[data-ui-panel="apis"]')).not.toBeNull();
    expect(shown.container.querySelector('[data-ui-panel="connections"]')).not.toBeNull();

    const secretRow = shown.container.querySelector<HTMLElement>(
      '[data-ui-panel="secrets"] [data-ui-collection-row]',
    );
    const apiRow = shown.container.querySelector<HTMLElement>(
      '[data-ui-panel="apis"] [data-ui-collection-row]',
    );
    const connectionRow = shown.container.querySelector<HTMLElement>(
      "[data-ui-connection-row]",
    );
    expect(secretRow?.style.height).toBe("56px");
    expect(apiRow?.style.height).toBe("56px");
    expect(connectionRow?.style.height).toBe("60px");
    expect(connectionRow?.style.minHeight).toBe("60px");
  });

  it("emits typed keys for rows and create rows", async () => {
    const onSelect = vi.fn();
    const shown = await show({
      fixtures: { secrets: SECRETS, apis: APIS, connections: CONNECTIONS, groups: GROUPS },
      onSelect,
    });
    await waitUntil(() => shown.container.querySelectorAll("[data-ui-connection-row]").length === 2);

    const click = async (selector: string): Promise<void> => {
      const node = shown.container.querySelector<HTMLElement>(selector);
      if (!node) throw new Error(`missing ${selector}`);
      await act(async () => {
        node.click();
      });
    };

    await click('[data-ui-panel="secrets"] [data-ui-row-key="openai"]');
    expect(onSelect).toHaveBeenLastCalledWith("secret:openai");
    await click('[data-ui-panel="secrets"] [data-ui-row-key="new"]');
    expect(onSelect).toHaveBeenLastCalledWith("secret:new");
    await click('[data-ui-panel="apis"] [data-ui-row-key="3"]');
    expect(onSelect).toHaveBeenLastCalledWith("api:3");
    await click('[data-ui-panel="connections"] [data-ui-row-key="1"]');
    expect(onSelect).toHaveBeenLastCalledWith("connection:1");
    await click('[data-ui-panel="connections"] [data-ui-row-key="new"]');
    expect(onSelect).toHaveBeenLastCalledWith("connection:new");
  });

  it("groups connection rows under cache headers and selects a member as a connection", async () => {
    const onSelect = vi.fn();
    const shown = await show({
      fixtures: { secrets: SECRETS, apis: APIS, connections: CONNECTIONS, groups: GROUPS },
      onSelect,
    });
    await waitUntil(() => shown.container.querySelectorAll("[data-ui-connection-row]").length === 2);

    const toggle = shown.container.querySelector<HTMLElement>("[data-ui-cache-toggle]");
    expect(toggle?.textContent).toBe("Cache (1)");
    await act(async () => {
      toggle?.click();
    });
    await flush();

    const header = shown.container.querySelector<HTMLElement>("[data-ui-cache-header]");
    expect(header).not.toBeNull();
    expect(header?.style.height).toBe("60px");
    expect(shown.container.textContent).toContain("anthropic/claude");
    expect(shown.container.textContent).toContain("reasoning");

    const member = shown.container.querySelector<HTMLElement>('[data-ui-row-key="2"]');
    await act(async () => {
      member?.click();
    });
    expect(onSelect).toHaveBeenLastCalledWith("connection:2");
  });

  it("keeps the list ungrouped and shows the inline error when cache groups fail", async () => {
    const shown = await show({
      fixtures: {
        secrets: SECRETS,
        apis: APIS,
        connections: CONNECTIONS,
        groupsStatus: 500,
      },
    });
    await waitUntil(() => shown.container.querySelectorAll("[data-ui-connection-row]").length === 2);
    await waitUntil(() => shown.container.textContent?.includes("Cache groups unavailable") === true);

    const toggle = shown.container.querySelector<HTMLElement>("[data-ui-cache-toggle]");
    expect(toggle?.textContent).toBe("Cache (0)");
    await act(async () => {
      toggle?.click();
    });
    await flush();
    expect(shown.container.querySelector("[data-ui-cache-header]")).toBeNull();
    expect(shown.container.textContent).toContain("Cache groups unavailable");
    expect(shown.container.querySelectorAll("[data-ui-connection-row]")).toHaveLength(2);
  });

  it("collapses to one section Select and one panel when compact", async () => {
    const shown = await show({
      fixtures: { secrets: SECRETS, apis: APIS, connections: CONNECTIONS, groups: GROUPS },
      compact: true,
    });
    await waitUntil(() => shown.container.querySelectorAll("[data-ui-panel]").length === 1);

    expect(shown.container.querySelectorAll("[data-ui-panel]")).toHaveLength(1);
    expect(shown.container.querySelector("[data-ui-section-select]")).not.toBeNull();
    expect(shown.container.querySelector('[data-ui-panel="connections"]')).not.toBeNull();
  });

  it("virtualizes above the collection threshold", async () => {
    const small = await show({
      fixtures: { secrets: [], apis: APIS, connections: connections(1), groups: [] },
    });
    await waitUntil(() => small.container.querySelector('[data-ui-panel="connections"]') !== null);
    expect(small.container.querySelector("[data-ui-panel-virtual]")).toBeNull();
    await small.unmount();
    view = null;

    const empty = await show({ fixtures: { secrets: [], apis: [], connections: [], groups: [] } });
    await waitUntil(() => empty.container.querySelector('[data-ui-panel="secrets"]') !== null);
    expect(empty.container.querySelector("[data-ui-panel-virtual]")).toBeNull();
    expect(empty.container.textContent).toContain("No secrets yet");
    await empty.unmount();
    view = null;

    // 50 connection rows plus the pinned New row is 51 slots: the threshold is
    // a row count, and the New row is a row.
    const half = await show({
      fixtures: { secrets: [], apis: APIS, connections: connections(50), groups: [] },
    });
    await waitUntil(() => half.container.querySelector("[data-ui-panel-virtual]") !== null);
    await half.unmount();
    view = null;

    const many = await show({
      fixtures: { secrets: [], apis: APIS, connections: connections(500), groups: [] },
    });
    await waitUntil(() => many.container.querySelector("[data-ui-panel-virtual]") !== null);
    expect(many.container.querySelector('[data-ui-panel="connections"] [data-ui-panel-virtual]')).not.toBeNull();
  });
});

