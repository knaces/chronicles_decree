// @vitest-environment happy-dom
// Party rail panel (ui-remaining-surfaces.md 9.1, Phase 2 P5.2a): the roster is
// one `['chat', id, 'party']` query, every command is the server route with the
// whole row body, every success invalidates that key, a failed write stays
// inline and leaves the roster alone, removal confirms with the member name, and
// the D-17 rekey moves the rail tab onto the new chat before it paints.

import { act, useSyncExternalStore } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { ModalsProvider, modals } from "@mantine/modals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PartyMemberRow } from "../../chat/data/wire";
import { chatKeys } from "../../chat/data/keys";
import { createRowStore } from "../../host/ui-state-row";
import { createTabRegistry } from "../../shell/tabs/registry";
import type { TabRegistry } from "../../shell/tabs/registry";
import { adoptSurfaceTabs } from "../../surfaces/open";
import { rebindRailTabs } from "../../shell/tabs/rebind";
import { overlayStack } from "../../shell/overlay-stack";
import { createFakeChatServer } from "../../test/chat-server";
import type { FakeChatServer } from "../../test/chat-server";
import { flush, waitUntil } from "../../test/wait-for";
import PartyPanel from "./party-panel";
import { openSurface } from "../open";

// The entry point is the one opener; record its arguments and keep every other
// export (the tab registry helpers) real.
vi.mock("../open", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../open")>();
  return { ...actual, openSurface: vi.fn(async () => "opened" as const) };
});

vi.setConfig({ testTimeout: 20_000 });

const NO_CLIENT = {
  get: async () => undefined,
  queue: () => {},
  flush: async () => {},
} as unknown as Parameters<typeof createRowStore>[0]["client"];

function partyRow(overrides: Partial<PartyMemberRow> & { id: number }): PartyMemberRow {
  return { persona: 0, ...overrides };
}

function defaultParty(): PartyMemberRow[] {
  return [
    partyRow({ id: 0, persona: 0 }),
    partyRow({
      id: 3,
      persona: 7,
      config: { enabled: true, state: { present: true, last_spoke_turn: 4 }, custom: "keep-me" },
    }),
    partyRow({ id: 5, persona: 8, config: { enabled: false, state: { present: false } } }),
  ];
}

const CHARACTERS = {
  characters: [
    { id: 7, name: "7L7_Mira" },
    { id: 8, name: "7L7_Asha" },
    { id: 9, name: "7L7_Kesh" },
  ],
};

function connect(server: FakeChatServer): void {
  server.route("/characters", () => ({ body: CHARACTERS }));
}

interface Mounted {
  container: HTMLDivElement;
  render(next: ReactElement): Promise<void>;
  unmount(): Promise<void>;
}

async function mount(element: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(element);
  });
  return {
    container,
    async render(next) {
      await act(async () => {
        root.render(next);
      });
    },
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function panelTree(client: QueryClient, windowKey: string): ReactElement {
  return (
    <MantineProvider>
      <ModalsProvider>
        <QueryClientProvider client={client}>
          <PartyPanel windowKey={windowKey} kind="party" />
        </QueryClientProvider>
      </ModalsProvider>
    </MantineProvider>
  );
}

function menuItem(label: string): HTMLElement | null {
  const labels = Array.from(document.querySelectorAll<HTMLElement>("[data-menu-item-label]"));
  const hit = labels.find((node) => (node.textContent ?? "").trim() === label);
  return hit?.closest<HTMLElement>("[data-menu-item]") ?? null;
}

function button(label: string): HTMLButtonElement | null {
  const matches = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).filter(
    (node) => (node.textContent ?? "").trim() === label,
  );
  return matches.length > 0 ? matches[matches.length - 1] : null;
}

/** A button inside the open dialog, so a lingering menu item cannot match. */
function dialogButton(label: string): HTMLButtonElement | null {
  const dialog = document.querySelector('[role="dialog"]');
  const matches = Array.from(dialog?.querySelectorAll<HTMLButtonElement>("button") ?? []).filter(
    (node) => (node.textContent ?? "").trim() === label,
  );
  return matches.length > 0 ? matches[matches.length - 1] : null;
}

async function click(node: HTMLElement | null): Promise<void> {
  if (!node) throw new Error("click target missing");
  await act(async () => {
    node.click();
  });
  await flush();
}

let server: FakeChatServer;
let client: QueryClient;

beforeEach(() => {
  server = createFakeChatServer();
  server.route("/chats/1/party", () => ({ body: { party: defaultParty() } }));
  connect(server);
  vi.stubGlobal("fetch", server.fetch);
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
});

afterEach(async () => {
  await act(async () => {
    modals.closeAll();
  });
  client.clear();
  vi.unstubAllGlobals();
  overlayStack.clear();
  document.body.innerHTML = "";
});

describe("party panel roster", () => {
  it("renders the query roster with persona names and the ready boundary", async () => {
    const view = await mount(panelTree(client, "party@chat:1"));
    try {
      await waitUntil(
        () => view.container.querySelector('[data-ui-ready="surface"]') !== null,
      );
      expect(view.container.querySelector('[data-ui-surface="party"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-party-row="user"]')).not.toBeNull();
      const names = Array.from(
        view.container.querySelectorAll<HTMLElement>("[data-ui-party-roster] > *"),
      ).map((node) => (node.textContent ?? "").trim());
      expect(names.join("|")).toContain("7L7_Mira");
      expect(names.join("|")).toContain("7L7_Asha");
      // The user row carries no kebab; a member row does.
      expect(view.container.querySelector('[data-ui-party-row="user"] [data-ui-party-kebab]')).toBeNull();
      expect(view.container.querySelector('[data-ui-party-kebab="3"]')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("shows the loading skeleton, the empty state, and the error with retry", async () => {
    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.route("/chats/2/party", async () => {
      await gate;
      return { body: { party: [partyRow({ id: 0 })] } };
    });
    const loading = await mount(panelTree(client, "party@chat:2"));
    try {
      expect(loading.container.querySelector('[data-ui-state="loading"]')).not.toBeNull();
      await act(async () => {
        release?.();
      });
      await waitUntil(() => loading.container.querySelector('[data-ui-state="empty"]') !== null);
      expect(loading.container.querySelector('[data-ui-party-add]')).not.toBeNull();
    } finally {
      await loading.unmount();
    }

    server.route("/chats/3/party", () => ({
      status: 500,
      body: { error: "roster unavailable", code: "boom" },
    }));
    const failing = await mount(panelTree(client, "party@chat:3"));
    try {
      await waitUntil(() => failing.container.querySelector('[data-ui-state="error"]') !== null);
      const reads = () =>
        server.requests.filter((request) => request.path === "/chats/3/party").length;
      expect(reads()).toBe(1);
      await click(button("Retry"));
      await waitUntil(() => reads() === 2);
    } finally {
      await failing.unmount();
    }
  });
});

describe("party panel writes", () => {
  it("disables a member through PUT and invalidates the party key", async () => {
    server.route("/chats/1/party/3", () => ({ status: 204 }));
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const view = await mount(panelTree(client, "party@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-party-kebab="3"]') !== null);
      await click(view.container.querySelector('[data-ui-party-kebab="3"]'));
      await click(menuItem("Disable"));
      await waitUntil(() =>
        server.requests.some(
          (request) => request.path === "/chats/1/party/3" && request.method === "PUT",
        ),
      );
      const put = server.requests.find(
        (request) => request.path === "/chats/1/party/3" && request.method === "PUT",
      );
      expect(put?.body).toEqual({
        persona: 7,
        config: {
          enabled: false,
          // Server-owned runtime and an unknown key survive the round trip.
          state: { present: true, last_spoke_turn: 4 },
          custom: "keep-me",
        },
      });
      await waitUntil(() =>
        invalidate.mock.calls.some(
          ([arg]) =>
            JSON.stringify((arg as { queryKey?: unknown }).queryKey) ===
            JSON.stringify(chatKeys.party(1)),
        ),
      );
    } finally {
      await view.unmount();
    }
  });

  it("moves a member offstage by writing only state.present", async () => {
    server.route("/chats/1/party/3", () => ({ status: 204 }));
    const view = await mount(panelTree(client, "party@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-party-kebab="3"]') !== null);
      await click(view.container.querySelector('[data-ui-party-kebab="3"]'));
      await click(menuItem("Move offstage"));
      await waitUntil(() =>
        server.requests.some(
          (request) => request.path === "/chats/1/party/3" && request.method === "PUT",
        ),
      );
      const put = server.requests.find(
        (request) => request.path === "/chats/1/party/3" && request.method === "PUT",
      );
      expect(put?.body).toEqual({
        persona: 7,
        config: {
          enabled: true,
          state: { present: false, last_spoke_turn: 4 },
          custom: "keep-me",
        },
      });
    } finally {
      await view.unmount();
    }
  });

  it("reports a failed write inline and leaves the roster unchanged", async () => {
    server.route("/chats/1/party/3", () => ({
      status: 500,
      body: { error: "party write refused", code: "boom" },
    }));
    const view = await mount(panelTree(client, "party@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-party-kebab="3"]') !== null);
      const readsBefore = server.requests.filter(
        (request) => request.path === "/chats/1/party" && request.method === "GET",
      ).length;
      await click(view.container.querySelector('[data-ui-party-kebab="3"]'));
      await click(menuItem("Disable"));
      await waitUntil(() => view.container.querySelector('[data-ui-party-error="3"]') !== null);
      expect(
        view.container.querySelector('[data-ui-party-error="3"]')?.textContent,
      ).toContain("party write refused");
      // No invalidate on failure: the roster still shows the server value.
      const readsAfter = server.requests.filter(
        (request) => request.path === "/chats/1/party" && request.method === "GET",
      ).length;
      expect(readsAfter).toBe(readsBefore);
      expect(
        view.container.querySelector('[data-ui-party-row="3"] [data-ui-party-badge="presence"]')
          ?.textContent,
      ).toBe("present");
    } finally {
      await view.unmount();
    }
  });

  it("confirms removal with the member name and sends DELETE", async () => {
    server.route("/chats/1/party/3", () => ({ status: 204 }));
    const view = await mount(panelTree(client, "party@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-party-kebab="3"]') !== null);
      await click(view.container.querySelector('[data-ui-party-kebab="3"]'));
      await click(menuItem("Remove"));
      await waitUntil(() =>
        (document.querySelector('[role="dialog"]')?.textContent ?? "").includes("7L7_Mira"),
      );
      await click(dialogButton("Remove"));
      await waitUntil(() =>
        server.requests.some(
          (request) => request.path === "/chats/1/party/3" && request.method === "DELETE",
        ),
      );
      // The user row is never targeted by a roster removal.
      expect(
        server.requests.some(
          (request) => request.path === "/chats/1/party/0" && request.method === "DELETE",
        ),
      ).toBe(false);
    } finally {
      await view.unmount();
    }
  });

  it("opens the member dialog from Edit config", async () => {
    const view = await mount(panelTree(client, "party@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-party-kebab="3"]') !== null);
      await click(view.container.querySelector('[data-ui-party-kebab="3"]'));
      await click(menuItem("Edit config"));
      await waitUntil(
        () => document.querySelector('[data-ui-party-dialog="member"]') !== null,
      );
    } finally {
      await view.unmount();
    }
  });

  it("adds a member through POST with the persona id only", async () => {
    server.route("/chats/1/party", (request) =>
      request.method === "POST"
        ? { status: 201, body: { id: 12, persona: 9 } }
        : { body: { party: defaultParty() } },
    );
    const view = await mount(panelTree(client, "party@chat:1"));
    try {
      await waitUntil(() => view.container.querySelector("[data-ui-party-add]") !== null);
      await click(view.container.querySelector("[data-ui-party-add]"));
      await waitUntil(() => document.querySelector('[data-ui-party-dialog="add"]') !== null);
      await waitUntil(
        () => document.querySelector('[data-ui-party-option="9"]') !== null,
      );
      await click(document.querySelector('[data-ui-party-option="9"]'));
      await waitUntil(() =>
        server.requests.some(
          (request) => request.path === "/chats/1/party" && request.method === "POST",
        ),
      );
      const post = server.requests.find(
        (request) => request.path === "/chats/1/party" && request.method === "POST",
      );
      // The server assigns the row id and owns the default config.
      expect(post?.body).toEqual({ persona: 9 });
    } finally {
      await view.unmount();
    }
  });
});

describe("party user row persona picker", () => {
  async function openUserOptions(container: HTMLElement): Promise<void> {
    await waitUntil(
      () => container.querySelector('[data-ui-party-row="user"] [data-ui-party-user-persona]') !== null,
    );
    const input = container.querySelector<HTMLInputElement>('[data-ui-party-row="user"] input');
    if (!input) throw new Error("user persona input missing");
    await act(async () => {
      input.focus();
      input.click();
    });
    await flush();
  }

  it("picks a persona for user row 0, preserves its raw config, and invalidates the party key", async () => {
    server.route("/chats/1/party", () => ({
      body: {
        party: [
          partyRow({
            id: 0,
            persona: 0,
            config: {
              enabled: true,
              state: { present: false, last_spoke_turn: 2 },
              custom: "user-keep",
            },
          }),
          partyRow({ id: 3, persona: 7, config: { enabled: true } }),
        ],
      },
    }));
    server.route("/chats/1/party/0", (request) =>
      request.method === "PUT" ? { status: 204 } : { body: {} },
    );
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const view = await mount(panelTree(client, "party@chat:1"));
    try {
      await openUserOptions(view.container);
      const partyReads = () =>
        server.requests.filter(
          (request) => request.path === "/chats/1/party" && request.method === "GET",
        ).length;
      // Reading the profile list for the picker never adds a second roster GET.
      expect(partyReads()).toBe(1);
      await waitUntil(
        () => view.container.querySelector('[data-ui-party-user-option="9"]') !== null,
      );
      await click(view.container.querySelector('[data-ui-party-user-option="9"]'));
      await waitUntil(() =>
        server.requests.some(
          (request) => request.path === "/chats/1/party/0" && request.method === "PUT",
        ),
      );
      const put = server.requests.find(
        (request) => request.path === "/chats/1/party/0" && request.method === "PUT",
      );
      expect(put?.body).toEqual({
        persona: 9,
        config: {
          enabled: true,
          // Server-owned runtime and an unknown key survive the round trip.
          state: { present: false, last_spoke_turn: 2 },
          custom: "user-keep",
        },
      });
      await waitUntil(() =>
        invalidate.mock.calls.some(
          ([arg]) =>
            JSON.stringify((arg as { queryKey?: unknown }).queryKey) ===
            JSON.stringify(chatKeys.party(1)),
        ),
      );
    } finally {
      invalidate.mockRestore();
      await view.unmount();
    }
  });

  it("reports a failed user persona write inline and leaves the row alone", async () => {
    server.route("/chats/1/party/0", () => ({
      status: 500,
      body: { error: "persona write refused", code: "boom" },
    }));
    const view = await mount(panelTree(client, "party@chat:1"));
    try {
      await openUserOptions(view.container);
      await waitUntil(
        () => view.container.querySelector('[data-ui-party-user-option="9"]') !== null,
      );
      await click(view.container.querySelector('[data-ui-party-user-option="9"]'));
      await waitUntil(
        () => view.container.querySelector('[data-ui-party-user-error="true"]') !== null,
      );
      expect(
        view.container.querySelector('[data-ui-party-user-error="true"]')?.textContent,
      ).toContain("persona write refused");
      expect(view.container.querySelector('[data-ui-party-row="user"]')?.textContent).toContain(
        "You",
      );
      expect(
        view.container.querySelector('[data-ui-party-row="user"] [data-ui-party-kebab]'),
      ).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("shows a missing persona on the user row with the picker still available", async () => {
    server.route("/chats/1/party", () => ({
      body: {
        party: [
          partyRow({ id: 0, persona: 404 }),
          partyRow({ id: 3, persona: 7, config: { enabled: true } }),
        ],
      },
    }));
    const view = await mount(panelTree(client, "party@chat:1"));
    try {
      await waitUntil(
        () => view.container.querySelector('[data-ui-party-row="user"] input') !== null,
      );
      const userRow = view.container.querySelector('[data-ui-party-row="user"]');
      expect(userRow?.textContent).toContain("Missing persona");
      expect(userRow?.querySelector('[data-ui-party-badge="missing-persona"]')).not.toBeNull();
      const input = userRow?.querySelector<HTMLInputElement>("input");
      expect(input?.disabled).toBe(false);
    } finally {
      await view.unmount();
    }
  });
});

describe("party panel entry point", () => {
  it("opens chat settings at the party tab from the header action", async () => {
    const view = await mount(panelTree(client, "party@chat:1"));
    try {
      await waitUntil(
        () => view.container.querySelector('[data-ui-ready="surface"]') !== null,
      );
      vi.mocked(openSurface).mockClear();
      await click(view.container.querySelector("[data-ui-party-settings]"));
      expect(vi.mocked(openSurface)).toHaveBeenCalledWith(
        { kind: "chat-settings", chatId: 1, tab: "party" },
        "window",
      );
    } finally {
      await view.unmount();
    }
  });
});

describe("party panel chat switch (D-17)", () => {
  function railsStore(value: unknown) {
    const store = createRowStore({
      uiId: "test-ui",
      namespace: "tabs",
      key: "rails",
      client: NO_CLIENT,
    });
    store.set(value);
    return store;
  }

  function RailProbe({ tabs }: { tabs: TabRegistry }): ReactElement {
    // The registry is the rail's only host writer; subscribe so a rekey renders.
    const snapshot = useSyncExternalStore(tabs.subscribe, tabs.snapshot);
    const key = snapshot.rails.left.active;
    const def = key === null ? undefined : tabs.def(key);
    return <div data-ui-rail-probe={key ?? "none"}>{def?.render() ?? null}</div>;
  }

  it("rekeys the rail tab and the panel then shows the new chat's roster", async () => {
    server.route("/chats/1/party", () => ({ body: { party: defaultParty() } }));
    server.route("/chats/2/party", () => ({
      body: {
        party: [
          partyRow({ id: 0 }),
          partyRow({ id: 9, persona: 8, config: { enabled: true } }),
        ],
      },
    }));
    const tabs = createTabRegistry({
      store: railsStore({
        rails: {
          left: { order: ["party@chat:1"], active: "party@chat:1", pinned: [] },
          right: { order: [], active: null, pinned: [] },
        },
        seeded: true,
      }),
    });
    adoptSurfaceTabs(tabs);
    const view = await mount(panelTree(client, "party@chat:1"));
    let probe: Mounted | null = null;
    try {
      await waitUntil(
        () => view.container.querySelector('[data-ui-party-kebab="3"]') !== null,
      );
      probe = await mount(
        <MantineProvider>
          <ModalsProvider>
            <QueryClientProvider client={client}>
              <RailProbe tabs={tabs} />
            </QueryClientProvider>
          </ModalsProvider>
        </MantineProvider>,
      );
      await waitUntil(() => probe?.container.querySelector('[data-ui-party-kebab="3"]') !== null);

      let moved: string[] = [];
      await act(async () => {
        moved = rebindRailTabs(tabs, { from: 1, to: 2 });
      });
      expect(moved).toEqual(["party@chat:2"]);
      expect(tabs.snapshot().rails.left.order).toEqual(["party@chat:2"]);

      await flush();
      expect(probe.container.querySelector('[data-ui-party-kebab="3"]')).toBeNull();
      expect(probe.container.querySelector('[data-ui-party-kebab="9"]')).not.toBeNull();
    } finally {
      if (probe !== null) await probe.unmount();
      await view.unmount();
    }
  });
});
