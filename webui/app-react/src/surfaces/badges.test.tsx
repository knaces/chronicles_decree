// @vitest-environment happy-dom
// Surface badge registry (ui-remaining-surfaces.md section 6, Phase 2 P5.2a):
// the rail's one badge slot renders the kind's registered body, resolves the tab
// id through the instance parser, and shows the party roster length without
// counting the pinned user row.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PartyMemberRow } from "../chat/data/wire";
import { jobStore } from "../jobs/job-store";
import { createFakeChatServer } from "../test/chat-server";
import type { FakeChatServer } from "../test/chat-server";
import { fakeJobView } from "../test/job-fixtures";
import { waitUntil } from "../test/wait-for";
import {
  SurfaceBadgeSlot,
  badgeBodyFor,
  clearSurfaceBadges,
  registerSurfaceBadge,
} from "./badges";

function row(id: number, persona: number): PartyMemberRow {
  return { id, persona };
}

async function mount(element: ReactElement): Promise<{
  container: HTMLDivElement;
  unmount(): Promise<void>;
}> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(element);
  });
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

let server: FakeChatServer;
let client: QueryClient;

beforeEach(() => {
  server = createFakeChatServer();
  vi.stubGlobal("fetch", server.fetch);
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
});

function resetJobs(): void {
  for (const id of [...jobStore.getState().order]) jobStore.remove(id);
}

async function seedJobs(views: Parameters<typeof fakeJobView>[0][]): Promise<void> {
  await act(async () => {
    jobStore.mergeSnapshot(views.map((overrides) => fakeJobView(overrides)));
  });
}

afterEach(() => {
  resetJobs();
  client.clear();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("party badge", () => {
  it("counts members only, never the pinned user row", async () => {
    server.route("/characters", () => ({ body: { characters: [] } }));
    server.route("/chats/1/party", () => ({
      body: { party: [row(0, 0), row(3, 7), row(5, 8)] },
    }));
    const view = await mount(
      <QueryClientProvider client={client}>
        <SurfaceBadgeSlot tabId="party@chat:1" />
      </QueryClientProvider>,
    );
    try {
      await waitUntil(
        () => view.container.querySelector('[data-ui-badge="party"]') !== null,
      );
      expect(view.container.querySelector('[data-ui-badge="party"]')?.textContent).toBe("2");
    } finally {
      await view.unmount();
    }
  });

  it("renders nothing for a roster with no members", async () => {
    server.route("/characters", () => ({ body: { characters: [] } }));
    server.route("/chats/2/party", () => ({ body: { party: [row(0, 0)] } }));
    const view = await mount(
      <QueryClientProvider client={client}>
        <SurfaceBadgeSlot tabId="party@chat:2" />
      </QueryClientProvider>,
    );
    try {
      // The query settles without a badge: no count, no DOM element.
      await waitUntil(() => server.requests.some((request) => request.path === "/chats/2/party"));
      await act(async () => {
        await Promise.resolve();
      });
      expect(view.container.querySelector('[data-ui-badge="party"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("ignores a tab id that is not a surface instance", async () => {
    const view = await mount(
      <QueryClientProvider client={client}>
        <SurfaceBadgeSlot tabId="a" />
      </QueryClientProvider>,
    );
    try {
      expect(view.container.querySelector("[data-ui-badge]")).toBeNull();
      expect(server.requests).toHaveLength(0);
    } finally {
      await view.unmount();
    }
  });
});

describe("lore badge", () => {
  it("counts the chat's attached books", async () => {
    server.route("/chats/1", () => ({ body: { lorebook_refs: ["UserA", "UserB"] } }));
    const view = await mount(
      <QueryClientProvider client={client}>
        <SurfaceBadgeSlot tabId="lore@chat:1" />
      </QueryClientProvider>,
    );
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-badge="lore"]') !== null);
      expect(view.container.querySelector('[data-ui-badge="lore"]')?.textContent).toBe("2");
    } finally {
      await view.unmount();
    }
  });
});

describe("queue badge", () => {
  it("counts queued plus paused records only", async () => {
    await seedJobs([
      { id: "q", chat_id: 1, state: "queued", phase: "queued" },
      { id: "run", chat_id: 1, state: "running", phase: "streaming" },
      { id: "paused", chat_id: 1, state: "running", phase: "streaming", retry_after: 4 },
      { id: "done", chat_id: 1, state: "done", phase: "done" },
    ]);
    const view = await mount(<SurfaceBadgeSlot tabId="queue@chat:1" />);
    try {
      await waitUntil(() => view.container.querySelector('[data-ui-badge="queue"]') !== null);
      expect(view.container.querySelector('[data-ui-badge="queue"]')?.textContent).toBe("2");
    } finally {
      await view.unmount();
    }
  });
});

describe("notifications badge", () => {
  it("counts active plus terminal-undismissed records", async () => {
    await seedJobs([
      { id: "live", chat_id: 1, state: "running", phase: "streaming" },
      { id: "t1", chat_id: 1, state: "done", phase: "done" },
      { id: "t2", chat_id: 1, state: "done", phase: "done" },
      { id: "other", chat_id: 2, state: "done", phase: "done" },
    ]);
    await act(async () => {
      jobStore.dismiss("t2");
    });
    const view = await mount(<SurfaceBadgeSlot tabId="notifications@chat:1" />);
    try {
      await waitUntil(
        () => view.container.querySelector('[data-ui-badge="notifications"]') !== null,
      );
      expect(
        view.container.querySelector('[data-ui-badge="notifications"]')?.textContent,
      ).toBe("2");
    } finally {
      await view.unmount();
    }
  });
});

describe("badge registry", () => {
  it("registers one body per kind and clears it", () => {
    const body = () => null;
    const dispose = registerSurfaceBadge("lore", body);
    expect(badgeBodyFor("lore")).toBe(body);
    dispose();
    expect(badgeBodyFor("lore")).toBeUndefined();

    registerSurfaceBadge("lore", body);
    clearSurfaceBadges();
    expect(badgeBodyFor("lore")).toBeUndefined();
    expect(badgeBodyFor("party")).toBeUndefined();
  });
});
