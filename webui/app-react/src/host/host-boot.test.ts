import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearTab, peekTab } from "../surfaces/instance-tab";
import { HostBootHalted, bootstrapHost } from "./host-boot";
import { CATALOG } from "./ui-state-catalog";
import { createRowMirror, mirrorKey } from "./ui-state-mirror";

const LIMITS = { rowsPerUI: 65536, bytesPerUI: 8 << 20, bytesPerProfile: 64 << 20 };

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    get length() {
      return data.size;
    },
    key(index: number): string | null {
      return [...data.keys()][index] ?? null;
    },
    getItem(key: string): string | null {
      return data.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      data.set(key, value);
    },
    removeItem(key: string): void {
      data.delete(key);
    },
  };
}

interface BootCall {
  method: string;
  url: string;
  body?: Record<string, unknown>;
  init?: { cache?: string; headers?: Record<string, string> };
}

type Reply = { status: number; body?: unknown };

function bootFetch(handler: (call: BootCall) => Reply) {
  const calls: BootCall[] = [];
  const fetchFn = async (
    url: string,
    init?: { method?: string; headers?: Record<string, string>; body?: string; cache?: string },
  ) => {
    const call: BootCall = {
      method: init?.method ?? "GET",
      url,
      body: init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined,
      init,
    };
    calls.push(call);
    const reply = handler(call);
    return { ok: reply.status >= 200 && reply.status < 300, status: reply.status, json: async () => reply.body };
  };
  return { calls, fetchFn };
}

function baseRoute(call: BootCall): Reply {
  if (call.url.endsWith("/ui.json")) return { status: 404 };
  if (call.url === "/user") return { status: 200, body: { name: "Ann" } };
  if (call.url === "/ui-state/read") {
    return { status: 200, body: { ui: "react", limits: LIMITS, rows: [] } };
  }
  return { status: 404 };
}

function fakeDocument() {
  const root = { innerHTML: "", querySelector: () => null };
  return {
    root,
    document: {
      getElementById: (id: string) => (id === "root" ? root : null),
    },
  };
}

beforeEach(() => {
  vi.stubGlobal("localStorage", memoryStorage());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("bootstrapHost", () => {
  it("mounts a metadata-less UI and issues zero writes", async () => {
    const { calls, fetchFn } = bootFetch(baseRoute);
    const { document, root } = fakeDocument();
    const history = { replaceState: vi.fn() };
    const mount = vi.fn();

    const context = await bootstrapHost({
      baseUrl: "/react/",
      href: "https://host.test/react/",
      fetch: fetchFn,
      document,
      history,
      mount,
    });
    try {
      expect(context.uiId).toBe("react");
      expect(context.profileName).toBe("Ann");
      expect(context.chatId).toBeNull();
      expect(context.rows.size).toBe(CATALOG.length);
      expect(root.innerHTML).toContain('data-ui-surface="host"');
      expect(root.innerHTML).toContain("scaffold ready");
      expect(mount).toHaveBeenCalledWith(context);

      expect(calls.filter((call) => call.method === "PUT")).toHaveLength(0);
      expect(calls.filter((call) => call.method === "DELETE")).toHaveLength(0);
      expect(calls.find((call) => call.url === "/react/ui.json")?.init?.cache).toBe("no-cache");
      expect(calls.find((call) => call.url === "/ui-state/read")?.body).toEqual({
        ui: "react",
        scopes: ["ui"],
        select: {
          theme: ["active"],
          layout: ["shell"],
          tabs: ["rails"],
          windows: ["registry", "popouts"],
          prefs: ["safeMode", "dockCollapsed", "imagesCollapsed", "lastChatId"],
        },
      });
    } finally {
      context.sync.close();
    }
  });

  it("normalizes a legacy ?chat= url before the read", async () => {
    const { calls, fetchFn } = bootFetch(baseRoute);
    const { document } = fakeDocument();
    const replaceState = vi.fn();

    const context = await bootstrapHost({
      baseUrl: "/react/",
      href: "https://host.test/react/?chat=5",
      fetch: fetchFn,
      document,
      history: { replaceState },
    });
    try {
      expect(replaceState).toHaveBeenCalledTimes(1);
      expect(replaceState).toHaveBeenCalledWith(null, "", "/react/chat/5");
      expect(context.chatId).toBe("5");
      const read = calls.find((call) => call.url === "/ui-state/read");
      expect(read?.body?.scopes).toEqual(["ui", "chat:5"]);
    } finally {
      context.sync.close();
    }
  });

  it("renders the version gate and halts on an apiVersion mismatch", async () => {
    const { calls, fetchFn } = bootFetch((call) => {
      if (call.url === "/react/ui.json") {
        return { status: 200, body: { name: "Chronicles Decree", version: "0.9.3", apiVersion: 1 } };
      }
      if (call.url === "/ui-version") return { status: 200, body: { apiVersion: 2, version: "0.10.0" } };
      return { status: 404 };
    });
    const { document, root } = fakeDocument();

    await expect(
      bootstrapHost({
        baseUrl: "/react/",
        href: "https://host.test/react/",
        fetch: fetchFn,
        document,
        history: { replaceState: vi.fn() },
      }),
    ).rejects.toBeInstanceOf(HostBootHalted);

    expect(root.innerHTML).toContain('data-ui-gate="version"');
    expect(root.innerHTML).toContain('data-ui-version="1"');
    expect(root.innerHTML).toContain("0.10.0");
    expect(calls.some((call) => call.url === "/user")).toBe(false);
  });

  it("never reads or writes user.config", async () => {
    let configReads = 0;
    const userBody: Record<string, unknown> = { name: "Ann" };
    Object.defineProperty(userBody, "config", {
      enumerable: true,
      get() {
        configReads += 1;
        throw new Error("user.config must not be read");
      },
    });

    const { calls, fetchFn } = bootFetch((call) => {
      if (call.url === "/user") return { status: 200, body: userBody };
      return baseRoute(call);
    });
    const { document } = fakeDocument();

    const context = await bootstrapHost({
      baseUrl: "/react/",
      href: "https://host.test/react/",
      fetch: fetchFn,
      document,
      history: { replaceState: vi.fn() },
    });
    try {
      expect(configReads).toBe(0);
      expect(context.profileName).toBe("Ann");
      expect(calls.filter((call) => call.method === "PUT")).toHaveLength(0);
    } finally {
      context.sync.close();
    }
  });

  it("keeps a pending mirror value over the boot read", async () => {
    vi.useFakeTimers();
    const storage = memoryStorage();
    createRowMirror({
      uiId: "react",
      namespace: "theme",
      key: "active",
      scope: "ui",
      storage,
      profileName: "Ann",
    }).write({ value: { activeId: "local", themes: [] }, revision: 5, schemaVersion: 1, pending: true });
    vi.stubGlobal("localStorage", storage);

    const { fetchFn } = bootFetch((call) => {
      if (call.url === "/ui-state/read") {
        return {
          status: 200,
          body: {
            ui: "react",
            limits: LIMITS,
            rows: [
              {
                namespace: "theme",
                key: "active",
                scope: "ui",
                revision: 9,
                schemaVersion: 1,
                updatedAt: 100,
                bytes: 10,
                value: { activeId: "server", themes: [] },
              },
            ],
          },
        };
      }
      return baseRoute(call);
    });
    const { document } = fakeDocument();

    const context = await bootstrapHost({
      baseUrl: "/react/",
      href: "https://host.test/react/",
      fetch: fetchFn,
      document,
      history: { replaceState: vi.fn() },
    });
    try {
      const store = context.rows.get("theme/active@ui");
      expect(store?.getState().value).toEqual({ activeId: "local", themes: [] });
      expect(store?.getState().pending).toBe(true);
      expect(storage.getItem(mirrorKey("react", "theme", "active", "ui"))).not.toBeNull();
    } finally {
      context.client.dispose();
      context.sync.close();
    }
  });

  /** A stand-in for `globalThis`'s pagehide target. */
  function pagehideTarget() {
    const listeners: Array<() => void> = [];
    return {
      listeners,
      events: {
        addEventListener: (type: string, listener: () => void) => {
          if (type === "pagehide") listeners.push(listener);
        },
      },
    };
  }

  it("posts POPOUT_CLOSED from a popout document on pagehide", async () => {
    const { fetchFn } = bootFetch(baseRoute);
    const { document } = fakeDocument();
    const { events, listeners } = pagehideTarget();

    const context = await bootstrapHost({
      baseUrl: "/react/",
      href: "https://host.test/react/window/party?chat=5&tab=log",
      fetch: fetchFn,
      document,
      events,
    });
    try {
      // The key is the one the master's registry opened: kind + chat + tab.
      expect(listeners).toHaveLength(1);
      const publish = vi.spyOn(context.sync, "publishPopoutClosed");
      listeners[0]?.();
      expect(publish).toHaveBeenCalledWith("party:5:log");
    } finally {
      context.client.dispose();
      context.sync.close();
    }
  });

  it("keeps the tab out of the key when the popout has no chat", async () => {
    const { fetchFn } = bootFetch(baseRoute);
    const { document } = fakeDocument();
    const { events, listeners } = pagehideTarget();

    const context = await bootstrapHost({
      baseUrl: "/react/",
      href: "https://host.test/react/window/settings?tab=debug",
      fetch: fetchFn,
      document,
      events,
    });
    try {
      const publish = vi.spyOn(context.sync, "publishPopoutClosed");
      listeners[0]?.();
      expect(publish).toHaveBeenCalledWith("settings");
    } finally {
      context.client.dispose();
      context.sync.close();
    }
  });

  it("installs no close emitter in a master document", async () => {
    const { fetchFn } = bootFetch(baseRoute);
    const { document } = fakeDocument();
    const { events, listeners } = pagehideTarget();

    const context = await bootstrapHost({
      baseUrl: "/react/",
      href: "https://host.test/react/chat/5",
      fetch: fetchFn,
      document,
      events,
    });
    try {
      expect(listeners).toHaveLength(0);
    } finally {
      context.client.dispose();
      context.sync.close();
    }
  });

  /** One boot in a popout document; the caller disposes the returned context. */
  async function bootPopout(href: string) {
    const { fetchFn } = bootFetch(baseRoute);
    return bootstrapHost({
      baseUrl: "/react/",
      href,
      fetch: fetchFn,
      document: fakeDocument().document,
      events: pagehideTarget().events,
    });
  }

  it("seeds the chat-settings tab store from a popout document's ?tab", async () => {
    const key = "chat-settings@chat:12";
    const context = await bootPopout(
      "https://host.test/react/window/chat-settings?chat=12&tab=regex",
    );
    try {
      // The same instance key the master's `openSurface` wrote, with the tab it
      // recorded projected back through the URL.
      expect(peekTab(key)).toBe("regex");
    } finally {
      context.client.dispose();
      context.sync.close();
      clearTab(key);
    }
  });

  it("normalizes an unknown popout tab to general", async () => {
    const key = "chat-settings@chat:12";
    const context = await bootPopout(
      "https://host.test/react/window/chat-settings?chat=12&tab=notes",
    );
    try {
      expect(peekTab(key)).toBe("general");
    } finally {
      context.client.dispose();
      context.sync.close();
      clearTab(key);
    }
  });

  it("seeds no tab outside a chat-settings popout", async () => {
    const key = "chat-settings@chat:12";
    const master = await bootPopout("https://host.test/react/chat/12?tab=regex");
    try {
      expect(peekTab(key)).toBeUndefined();
    } finally {
      master.client.dispose();
      master.sync.close();
    }
    const party = await bootPopout("https://host.test/react/window/party?chat=12&tab=log");
    try {
      expect(peekTab("party@chat:12")).toBeUndefined();
      expect(peekTab(key)).toBeUndefined();
    } finally {
      party.client.dispose();
      party.sync.close();
    }
  });

  it("seeds the rails once on the first chat boot and never again", async () => {
    const { fetchFn } = bootFetch(baseRoute);
    const boot = (): Promise<Awaited<ReturnType<typeof bootstrapHost>>> =>
      bootstrapHost({
        baseUrl: "/react/",
        href: "https://host.test/react/chat/5",
        fetch: fetchFn,
        document: fakeDocument().document,
        history: { replaceState: vi.fn() },
      });

    const first = await boot();
    const seeded = first.rows.get("tabs/rails@ui")?.getState().value as {
      seeded?: boolean;
      rails: { left: { order: string[] }; right: { order: string[] } };
    };
    expect(seeded.seeded).toBe(true);
    expect(seeded.rails.left.order[0]).toBe("party@chat:5");
    expect(seeded.rails.right.order).toEqual(["notifications@chat:5", "media@chat:5"]);
    first.client.dispose();
    first.sync.close();

    // A second boot reads the marker (from the mirror here): no re-seed, so the
    // order is identical and nothing is duplicated.
    const second = await boot();
    const reloaded = second.rows.get("tabs/rails@ui")?.getState().value as typeof seeded;
    expect(reloaded.seeded).toBe(true);
    expect(reloaded.rails.left.order).toEqual(seeded.rails.left.order);
    expect(reloaded.rails.left.order).toHaveLength(3);
    second.client.dispose();
    second.sync.close();
  });
});
