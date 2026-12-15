// @vitest-environment happy-dom
// Guided window (ui-collections-guided.md 5.5, 9.1-9.5): one P2 window per
// host+kind, the stepper gating, the single filled Finish, the frozen retry
// body, and Finish inserting through the host binding without a server write.
// The window layer is the app-level one, mounted with an injected manager and
// tab registry exactly as `ShellLayout` mounts it; the launcher is bound to that
// host, so no page mounts a layer and `openGuided` is route-independent.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { AppProviders } from "../design/mantine-provider";
import type { TabDef, TabHost, TabRegistry, TabRegistrySnapshot } from "../shell/tabs/registry";
import type { WindowManager } from "../windows/window-manager";
import type { Geometry } from "../windows/window-geometry";
import type {
  OverlayEntryLike,
  OverlayStackLike,
  WindowLayerContext,
} from "../windows/window-host";
import { WindowLayer } from "../windows/window-host";
import { surfaceDefFor } from "../windows/window-surface";
import { sizeFor } from "../surfaces/sizes";
import { guidedHostFor, registerGuidedHost } from "./hosts";
import type { GuidedHostBinding } from "./hosts";
import { guidedLauncherAvailable, openGuided, useGuidedLauncherAvailable } from "./open";
import { guidedStore } from "./store";
import { guidedSessionKey } from "./types";
import { flush, waitUntil } from "../test/wait-for";
// Static import so the app-level body chunk is part of this file's collected
// graph: the tab def's lazy edge then resolves from the module cache instead of
// paying an on-demand transform while the suite shares the worker.
import "../surfaces/bodies/guided";

// A full-suite run shares the CPU, and the shared `waitUntil` budget is 10 s;
// the per-file budget keeps a genuine hang reportable at 20 s, not 5 s.
vi.setConfig({ testTimeout: 20_000 });

const SURFACE = "library:universes";
const ENTITY = "Ashfall";
const HOST_KEY = `${SURFACE}#${ENTITY}`;
const SCENARIO_KEY = guidedSessionKey(SURFACE, ENTITY, "scenario");
const UNIVERSE_KEY = guidedSessionKey(SURFACE, ENTITY, "universe");
const GREETING_KEY = guidedSessionKey(SURFACE, ENTITY, "greeting");
const GUIDED_SIZE = sizeFor("guided").defaultSize;

const CONTEXT = {
  universe: { name: "Ashfall", lorebook: {}, characters: [], scenarios: [] },
};

const UNIVERSE_RESULT = {
  kind: "universe",
  universe: { name: "Ashfall", note: "fog", instructions: [], post_instructions: [] },
};

/** A universe draft body: the one kind that needs no host context to run. */
function universeHandler(path: string): Reply | undefined {
  if (path !== "/guided/card") return undefined;
  return { body: UNIVERSE_RESULT };
}

interface Recorded {
  path: string;
  method: string;
  body?: unknown;
}

type Reply = { status?: number; body: unknown };

function stubApi(handler: (path: string, method: string) => Reply): { calls: Recorded[] } {
  const calls: Recorded[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: { method?: string; body?: string }) => {
    const path = String(url);
    const method = init?.method ?? "GET";
    calls.push({
      path,
      method,
      ...(init?.body === undefined ? {} : { body: JSON.parse(init.body) as unknown }),
    });
    const reply = handler(path, method);
    const status = reply.status ?? 200;
    return {
      ok: status < 400,
      status,
      json: async () => reply.body,
      text: async () => JSON.stringify(reply.body),
    } as unknown as Response;
  });
  return { calls };
}

function baseHandler(overrides: (path: string, method: string) => Reply | undefined) {
  return (path: string, method: string): Reply => {
    const custom = overrides(path, method);
    if (custom) return custom;
    if (path === "/connections") {
      return {
        body: { connections: [{ id: 7, name: "Local GPT", type: "chat", api_id: 1 }] },
      };
    }
    if (path === "/guided") return { body: { scopes: [] } };
    if (path === "/guided/preview") {
      return {
        body: { tokens: 120, encoding: "cl100k", context_size: 8192, output_cap: 1024, sections: [] },
      };
    }
    return { status: 404, body: { error: `unexpected ${path}` } };
  };
}

const EMPTY_TABS_SNAPSHOT: TabRegistrySnapshot = {
  rails: {
    left: { order: [], active: null, pinned: [] },
    right: { order: [], active: null, pinned: [] },
  },
  hosts: {},
  visited: [],
};

function fakeManager(initial: string[] = []) {
  let state = {
    open: [...initial],
    host: Object.fromEntries(initial.map((key) => [key, "window" as const])) as Record<
      string,
      "window" | "popout"
    >,
  };
  const listeners = new Set<() => void>();
  const geometries = new Map<string, Geometry>();
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };
  const manager: WindowManager = {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => state,
    open: (key) => {
      if (state.open.includes(key)) return "focused";
      state = { open: [...state.open, key], host: { ...state.host, [key]: "window" } };
      notify();
      return "opened";
    },
    close: async (key) => {
      state = { open: state.open.filter((entry) => entry !== key), host: {} };
      notify();
    },
    dock: async () => {},
    expand: async () => {},
    popout: () => "rejected",
    focusPopout: () => {},
    restore: () => {},
    // Mirrors the real manager: a key with no stored rectangle takes the
    // surface def's `defaultSize`. The launcher never sets one by hand.
    geometryOf: (key) => {
      if (!state.open.includes(key)) return undefined;
      const stored = geometries.get(key);
      if (stored) return stored;
      const size = surfaceDefFor(key)?.defaultSize ?? { width: 480, height: 360 };
      return { x: 16, y: 16, width: size.width, height: size.height, collapsed: false };
    },
    setGeometry: (key, next) => {
      geometries.set(key, next);
    },
    boundsChanged: () => {},
    focus: () => {},
    closeAll: () => {},
    dispose: () => {},
  };
  return { manager, geometries };
}

function fakeTabs() {
  const definitions = new Map<string, TabDef>();
  const hosts: Record<string, TabHost> = {};
  const registry: TabRegistry = {
    register: (def) => {
      definitions.set(def.id, def);
      return () => {
        definitions.delete(def.id);
      };
    },
    defs: () => [...definitions.values()],
    def: (id) => definitions.get(id),
    snapshot: () => ({ ...EMPTY_TABS_SNAPSHOT, hosts: { ...hosts } }),
    subscribe: () => () => {},
    open: (id, host) => {
      hosts[id] = host ?? "window";
    },
    activate: () => {},
    close: async (id) => {
      delete hosts[id];
    },
    move: async () => {},
    rekeyRailTabs: () => {},
    isOpen: (id) => hosts[id] !== undefined,
    hasVisited: () => false,
  };
  return { registry };
}

function fakeOverlay() {
  const entries = new Map<string, OverlayEntryLike>();
  let next = 0;
  const overlay: OverlayStackLike = {
    push: (entry) => {
      next += 1;
      const id = `entry-${next}`;
      entries.set(id, entry);
      return id;
    },
    remove: (id) => {
      entries.delete(id);
    },
    bind: () => () => {},
  };
  return overlay;
}

function fakeHost(): WindowLayerContext {
  return { rows: new Map() };
}

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

function mount(element: ReactElement): Mounted {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(<AppProviders>{element}</AppProviders>);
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

function click(element: Element | null | undefined): void {
  expect(element).not.toBeNull();
  element?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
}

let view: Mounted | null = null;
let releases: Array<() => void> = [];

afterEach(async () => {
  if (view) {
    await view.unmount();
    view = null;
  }
  for (const release of releases) release();
  releases = [];
  for (const key of [SCENARIO_KEY, UNIVERSE_KEY, GREETING_KEY]) guidedStore.reset(key);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function bind(overrides: Partial<GuidedHostBinding> = {}): GuidedHostBinding {
  return {
    key: HOST_KEY,
    kind: "scenario",
    context: CONTEXT,
    apply: () => {},
    ...overrides,
  };
}

/**
 * Mounts the app-level layer, which publishes the document port itself, then
 * opens one guided window through the launcher. No library page is mounted.
 */
async function openWindow(
  kind: "universe" | "scenario" | "greeting" | "character",
  manager = fakeManager(),
): Promise<{ manager: WindowManager; geometries: Map<string, Geometry> }> {
  const tabs = fakeTabs();
  view = mount(
    <WindowLayer
      context={fakeHost()}
      tabs={tabs.registry}
      manager={manager.manager}
      overlay={fakeOverlay()}
    />,
  );
  await flush(4);
  await act(async () => {
    expect(openGuided({ hostSurfaceId: SURFACE, hostEntityKey: ENTITY, kind })).toBe(true);
  });
  await waitUntil(() => view?.container.querySelector("[data-guided-footer]") !== null);
  return { manager: manager.manager, geometries: manager.geometries };
}

function seedInputs(sessionKey: string, patch: { brief?: string; count?: number }): Promise<void> {
  return act(async () => {
    guidedStore.setInputs(sessionKey, { connectionId: "7", ...patch });
  });
}

/** Reads the launcher availability exactly as the library surfaces do. */
function AvailabilityProbe(): ReactElement {
  const available = useGuidedLauncherAvailable();
  return <span data-ui-guided-available={available ? "true" : "false"} />;
}

describe("guided window", () => {
  it("publishes the document port and enables the guided entry point after mount", async () => {
    const tabs = fakeTabs();
    const manager = fakeManager();
    expect(guidedLauncherAvailable()).toBe(false);

    view = mount(
      <>
        <AvailabilityProbe />
        <WindowLayer
          context={fakeHost()}
          tabs={tabs.registry}
          manager={manager.manager}
          overlay={fakeOverlay()}
        />
      </>,
    );
    await waitUntil(
      () => view?.container.querySelector('[data-ui-guided-available="true"]') !== null,
    );
    expect(guidedLauncherAvailable()).toBe(true);

    await view.unmount();
    view = null;
    expect(guidedLauncherAvailable()).toBe(false);
  });
  it("opens one window at the surface def's default size with one filled Finish", async () => {
    stubApi(baseHandler(() => undefined));
    const { manager, geometries } = await openWindow("universe");

    const id = "guided:universe:Ashfall";
    // The manager's def path owns the size; the launcher writes no geometry.
    expect(geometries.has(id)).toBe(false);
    expect(manager.geometryOf(id)).toMatchObject({
      width: GUIDED_SIZE.width,
      height: GUIDED_SIZE.height,
    });

    const footer = view?.container.querySelector("[data-guided-footer]");
    const labels = [...(footer?.querySelectorAll("[data-guided-action]") ?? [])].map(
      (button) => button.textContent,
    );
    expect(labels).toEqual(["Back", "Next", "Finish", "Cancel"]);

    const filled = view?.container.querySelectorAll('[data-variant="filled"]') ?? [];
    expect(filled).toHaveLength(1);
    expect(filled[0]?.getAttribute("data-guided-action")).toBe("finish");

    const steps = [...(view?.container.querySelectorAll("[data-guided-step]") ?? [])].map(
      (step) => step.getAttribute("data-guided-step"),
    );
    expect(steps).toEqual(["universe", "scenario", "greeting"]);
    expect(view?.container.querySelector("[data-guided-status]")?.textContent).toBe(
      "0 running / 0 done",
    );

    const back = view?.container.querySelector<HTMLButtonElement>('[data-guided-action="back"]');
    const next = view?.container.querySelector<HTMLButtonElement>('[data-guided-action="next"]');
    const finish = view?.container.querySelector<HTMLButtonElement>('[data-guided-action="finish"]');
    expect(back?.disabled).toBe(true);
    expect(next?.disabled).toBe(true);
    expect(finish?.disabled).toBe(true);
  });

  it("gates Next on an accepted result and enables Back on the later step", async () => {
    stubApi(baseHandler(universeHandler));
    await openWindow("universe");
    await seedInputs(UNIVERSE_KEY, { brief: "fog bound harbor" });

    const next = () =>
      view?.container.querySelector<HTMLButtonElement>('[data-guided-action="next"]');
    expect(next()?.disabled).toBe(true);

    await act(async () => {
      click(view?.container.querySelector("[data-guided-generate]"));
    });
    await waitUntil(
      () => view?.container.querySelectorAll('[data-guided-status="done"]').length === 1,
    );
    expect(next()?.disabled).toBe(true);

    await act(async () => {
      click(view?.container.querySelector("[data-guided-accept]"));
    });
    await flush(4);
    expect(view?.container.querySelector("[data-guided-accepted]")).not.toBeNull();
    expect(next()?.disabled).toBe(false);

    await act(async () => {
      click(next());
    });
    await flush(4);
    expect(view?.container.querySelector('[data-guided-inputs="scenario"]')).not.toBeNull();
    expect(
      view?.container.querySelector<HTMLButtonElement>('[data-guided-action="back"]')?.disabled,
    ).toBe(false);
    expect(view?.container.querySelector("[data-guided-host-changed]")).not.toBeNull();
  });

  it("applies every accepted result on Finish, closes, and writes nothing", async () => {
    let seq = 0;
    const api = stubApi(
      baseHandler((path) => {
        if (path !== "/guided/card") return undefined;
        seq += 1;
        return { body: { kind: "scenario", scenario: { name: `draft_${seq}` } } };
      }),
    );
    const apply = vi.fn();
    releases.push(registerGuidedHost(bind({ apply })));
    const { manager } = await openWindow("scenario");
    await seedInputs(SCENARIO_KEY, { brief: "fog harbor", count: 2 });

    await act(async () => {
      click(view?.container.querySelector("[data-guided-generate]"));
    });
    await waitUntil(
      () => view?.container.querySelectorAll('[data-guided-status="done"]').length === 2,
    );
    for (const button of view?.container.querySelectorAll("[data-guided-accept]") ?? []) {
      await act(async () => {
        click(button);
      });
    }
    await flush(4);

    const writes = () => api.calls.filter((call) => call.method !== "GET").length;
    const writesBefore = writes();
    await act(async () => {
      click(view?.container.querySelector('[data-guided-action="finish"]'));
    });
    await flush(4);

    expect(apply).toHaveBeenCalledTimes(2);
    expect(apply.mock.calls[0]?.[0]).toMatchObject({ scenario: { name: "draft_1" } });
    expect(apply.mock.calls[1]?.[0]).toMatchObject({ scenario: { name: "draft_2" } });
    expect(manager.snapshot().open).toEqual([]);
    expect(writes()).toBe(writesBefore);
  });

  it("keeps the request log when the window closes and reopens", async () => {
    stubApi(baseHandler(universeHandler));
    const { manager } = await openWindow("universe");
    await seedInputs(UNIVERSE_KEY, { brief: "fog bound harbor" });

    await act(async () => {
      click(view?.container.querySelector("[data-guided-generate]"));
    });
    await waitUntil(
      () => view?.container.querySelectorAll('[data-guided-status="done"]').length === 1,
    );
    expect(view?.container.querySelector("[data-guided-session-note]")?.textContent).toContain(
      "Requests live in this tab.",
    );

    const id = "guided:universe:Ashfall";
    await act(async () => {
      await manager.close(id);
    });
    await flush(4);
    expect(view?.container.querySelector("[data-guided-card]")).toBeNull();
    expect(guidedStore.getState()[UNIVERSE_KEY]?.byKind.universe.requests).toHaveLength(1);

    await act(async () => {
      expect(openGuided({ hostSurfaceId: SURFACE, hostEntityKey: ENTITY, kind: "universe" })).toBe(
        true,
      );
    });
    await flush(4);
    expect(view?.container.querySelectorAll("[data-guided-card]")).toHaveLength(1);
  });

  it("re-POSTs the frozen body on Retry, never the edited brief", async () => {
    let cardCalls = 0;
    const api = stubApi(
      baseHandler((path) => {
        if (path !== "/guided/card") return undefined;
        cardCalls += 1;
        if (cardCalls === 1) return { status: 500, body: { error: "provider down" } };
        return { body: UNIVERSE_RESULT };
      }),
    );
    await openWindow("universe");
    await seedInputs(UNIVERSE_KEY, { brief: "one" });

    await act(async () => {
      click(view?.container.querySelector("[data-guided-generate]"));
    });
    await waitUntil(() => view?.container.querySelector("[data-guided-retry]") !== null);
    expect(view?.container.querySelector("[data-guided-error]")?.textContent).toContain(
      "provider down",
    );

    await seedInputs(UNIVERSE_KEY, { brief: "two" });
    await act(async () => {
      click(view?.container.querySelector("[data-guided-retry]"));
    });
    await waitUntil(
      () => view?.container.querySelectorAll('[data-guided-status="done"]').length === 1,
    );

    const cardCallsRecorded = api.calls.filter((call) => call.path === "/guided/card");
    expect(cardCallsRecorded).toHaveLength(2);
    expect(cardCallsRecorded[1]?.body).toMatchObject({ input: "one" });
  });

  it("blocks greeting generation without an accepted scenario", async () => {
    stubApi(baseHandler(() => undefined));
    await openWindow("greeting");
    await seedInputs(GREETING_KEY, {});

    const generate = view?.container.querySelector<HTMLButtonElement>("[data-guided-generate]");
    expect(generate?.disabled).toBe(true);
    expect(view?.container.querySelector("[data-guided-generate-reason]")?.textContent).toBe(
      "Accept a scenario in this window before drafting greetings.",
    );
  });

  it("disables Finish with the host reason when the binding is gone", async () => {
    stubApi(baseHandler(universeHandler));
    await openWindow("universe");
    expect(guidedHostFor(HOST_KEY)).toBeUndefined();
    await seedInputs(UNIVERSE_KEY, { brief: "fog bound harbor" });

    await act(async () => {
      click(view?.container.querySelector("[data-guided-generate]"));
    });
    await waitUntil(
      () => view?.container.querySelectorAll('[data-guided-status="done"]').length === 1,
    );
    await act(async () => {
      click(view?.container.querySelector("[data-guided-accept]"));
    });
    await flush(4);

    const finish = view?.container.querySelector<HTMLButtonElement>('[data-guided-action="finish"]');
    expect(finish?.disabled).toBe(true);
    expect(view?.container.querySelector("[data-guided-host-changed]")?.textContent).toBe(
      "Host changed; reopen from the editor",
    );
  });

  it("keeps one instance per host+kind", async () => {
    stubApi(baseHandler(() => undefined));
    const { manager } = await openWindow("scenario");

    await act(async () => {
      expect(openGuided({ hostSurfaceId: SURFACE, hostEntityKey: ENTITY, kind: "scenario" })).toBe(
        true,
      );
    });
    await flush(4);

    expect(manager.snapshot().open).toEqual(["guided:scenario:Ashfall"]);
    expect(view?.container.querySelectorAll('[data-ui-surface="window:guided:scenario:Ashfall"]'))
      .toHaveLength(1);
  });

  it("closes on Cancel without a confirm when there is nothing to discard", async () => {
    stubApi(baseHandler(() => undefined));
    const { manager } = await openWindow("universe");

    await act(async () => {
      click(view?.container.querySelector('[data-guided-action="cancel"]'));
    });
    await waitUntil(() => manager.snapshot().open.length === 0);

    expect(manager.snapshot().open).toEqual([]);
    expect(document.querySelector('[data-ui-confirm-input]')).toBeNull();
  });

  it("confirms Cancel when requests exist, then resets only this session", async () => {
    stubApi(baseHandler(universeHandler));
    const { manager } = await openWindow("universe");
    await seedInputs(UNIVERSE_KEY, { brief: "fog bound harbor" });

    await act(async () => {
      click(view?.container.querySelector("[data-guided-generate]"));
    });
    await waitUntil(
      () => view?.container.querySelectorAll('[data-guided-status="done"]').length === 1,
    );

    await act(async () => {
      click(view?.container.querySelector('[data-guided-action="cancel"]'));
    });
    await waitUntil(() =>
      [...document.querySelectorAll("button")].some(
        (button) => button.textContent === "Discard requests",
      ),
    );
    // Nothing is cleared until the confirm is answered.
    expect(guidedStore.getState()[UNIVERSE_KEY]?.byKind.universe.requests).toHaveLength(1);

    const discard = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Discard requests",
    );
    await act(async () => {
      click(discard);
    });
    await waitUntil(() => manager.snapshot().open.length === 0);

    expect(manager.snapshot().open).toEqual([]);
    expect(guidedStore.getState()[UNIVERSE_KEY]?.byKind.universe.requests).toEqual([]);
  });
});
