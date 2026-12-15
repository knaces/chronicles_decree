import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_POPOUT_SIZE,
  MAX_POPOUTS,
  createPopoutGeometryPort,
  createPopoutRegistry,
  installUnloadGuard,
  popoutKey,
  popoutWindowName,
} from "./popouts";
import type { PopoutWindow } from "./popouts";
import type { RowStore } from "./ui-state-row";
import type { UIStateClient } from "./ui-state-client";
import type { HostSync } from "./sync";

interface FakeHandle extends PopoutWindow {
  focusCalls: number;
  closeCalls: number;
}

function makeHandle(): FakeHandle {
  const handle: FakeHandle = {
    closed: false,
    focusCalls: 0,
    closeCalls: 0,
    focus() {
      handle.focusCalls += 1;
    },
    close() {
      handle.closeCalls += 1;
    },
  };
  return handle;
}

interface OpenCall {
  url: string;
  name: string;
  features: string;
  handle: FakeHandle;
}

function setup(deps: { screenSize?: () => { width: number; height: number }; onCloseRequest?: (key: string) => void } = {}) {
  const opens: OpenCall[] = [];
  const registry = createPopoutRegistry({
    uiId: "react",
    open: (url, name, features) => {
      const handle = makeHandle();
      opens.push({ url, name, features, handle });
      return handle;
    },
    screenSize: deps.screenSize ?? (() => ({ width: 1280, height: 900 })),
    onCloseRequest: deps.onCloseRequest,
  });
  return { opens, registry };
}

function featuresMap(features: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const part of features.split(",")) {
    const [name, value = ""] = part.split("=");
    map[name] = value;
  }
  return map;
}

describe("popoutKey", () => {
  it("serializes one, two, and three parts", () => {
    expect(popoutKey({ kind: "party" })).toBe("party");
    expect(popoutKey({ kind: "party", chatId: 5 })).toBe("party:5");
    expect(popoutKey({ kind: "party", chatId: "abc", tab: "log" })).toBe("party:abc:log");
  });

  it("appends the turn segment after the tab (R-1)", () => {
    expect(popoutKey({ kind: "turn-detail", chatId: 12, turn: 7 })).toBe("turn-detail:12:turn7");
    expect(popoutKey({ kind: "turn-detail", chatId: 12, tab: "log", turn: 7 })).toBe(
      "turn-detail:12:log:turn7",
    );
  });

  it("never appends a tab or a turn without a chat id", () => {
    expect(popoutKey({ kind: "party", tab: "lore" })).toBe("party");
    expect(popoutKey({ kind: "turn-detail", turn: 7 })).toBe("turn-detail");
  });
});

describe("popoutWindowName", () => {
  it("uses the chronicles-<ui>-<key> shape", () => {
    expect(popoutWindowName("react", popoutKey({ kind: "party", chatId: 5, tab: "log" }))).toBe(
      "chronicles-react-party-5-log",
    );
  });

  it("truncates to 60 characters", () => {
    const name = popoutWindowName("react", "k".repeat(80));
    expect(name).toHaveLength(60);
    expect(name.startsWith("chronicles-react-")).toBe(true);
  });
});

describe("open", () => {
  it("builds the popout url and required features", () => {
    const { opens, registry } = setup();
    expect(registry.open({ kind: "party", chatId: 5, tab: "log" })).toBe("opened");
    expect(opens[0].url).toBe("/react/window/party?chat=5&tab=log");
    expect(opens[0].name).toBe("chronicles-react-party-5-log");
    expect(opens[0].features).toContain("popup=yes");
    expect(opens[0].features).not.toContain("noopener");
    expect(featuresMap(opens[0].features)).toMatchObject({
      width: String(DEFAULT_POPOUT_SIZE[0]),
      height: String(DEFAULT_POPOUT_SIZE[1]),
      left: "0",
      top: "0",
    });
  });

  it("focuses the existing handle instead of opening a second window", () => {
    const { opens, registry } = setup();
    expect(registry.open({ kind: "party", chatId: 5 })).toBe("opened");
    expect(registry.open({ kind: "party", chatId: 5 })).toBe("focused");
    expect(opens).toHaveLength(1);
    expect(opens[0].handle.focusCalls).toBe(1);
  });

  it("drops a closed handle and reopens it", () => {
    const { opens, registry } = setup();
    registry.open({ kind: "party" });
    opens[0].handle.closed = true;
    expect(registry.isOpen("party")).toBe(false);
    expect(registry.open({ kind: "party" })).toBe("opened");
    expect(opens).toHaveLength(2);
  });

  it("rejects past the concurrent popout cap", () => {
    const { opens, registry } = setup();
    for (let index = 0; index < MAX_POPOUTS; index += 1) {
      expect(registry.open({ kind: `kind-${index}` })).toBe("opened");
    }
    expect(registry.open({ kind: "kind-overflow" })).toBe("rejected");
    expect(opens).toHaveLength(MAX_POPOUTS);
  });

  it("frees a slot when a capped handle has closed", () => {
    const { opens, registry } = setup();
    for (let index = 0; index < MAX_POPOUTS; index += 1) registry.open({ kind: `kind-${index}` });
    opens[0].handle.closed = true;
    expect(registry.open({ kind: "kind-overflow" })).toBe("opened");
  });

  it("clamps geometry into the screen", () => {
    const { opens, registry } = setup({ screenSize: () => ({ width: 1000, height: 800 }) });
    registry.open({ kind: "party" }, { width: 5000, height: 5000, left: 5000, top: 5000 });
    expect(featuresMap(opens[0].features)).toMatchObject({ width: "1000", height: "800", left: "0", top: "0" });
  });

  it("keeps in-screen geometry and falls back for empty values", () => {
    const { opens, registry } = setup({ screenSize: () => ({ width: 1000, height: 800 }) });
    registry.open({ kind: "one" }, { width: 600, height: 400, left: 100, top: 50 });
    expect(featuresMap(opens[0].features)).toMatchObject({ width: "600", height: "400", left: "100", top: "50" });
    registry.open({ kind: "two" }, { width: 0, height: -10, left: -5, top: -5 });
    expect(featuresMap(opens[1].features)).toMatchObject({
      width: String(DEFAULT_POPOUT_SIZE[0]),
      height: String(DEFAULT_POPOUT_SIZE[1]),
      left: "0",
      top: "0",
    });
  });
});

describe("geometry row", () => {
  const client = {
    get: async () => undefined,
    queue: () => {},
    flush: async () => {},
  } as unknown as UIStateClient;

  function geometrySetup(opts: { open?: boolean } = {}) {
    const opens: OpenCall[] = [];
    const rows = new Map<string, RowStore>();
    const port = createPopoutGeometryPort({
      uiId: "react",
      client,
      rows,
      sync: { subscribe: () => () => {} } as unknown as Pick<HostSync, "subscribe">,
    });
    const registry = createPopoutRegistry({
      uiId: "react",
      open: (url, name, features) => {
        if (opts.open === false) return null;
        const handle = makeHandle();
        opens.push({ url, name, features, handle });
        return handle;
      },
      screenSize: () => ({ width: 1280, height: 900 }),
      geometry: port,
    });
    const stored = () => rows.get("windows/popouts@ui")?.getState().value;
    return { opens, rows, port, registry, stored };
  }

  it("writes the centred default for a first open with no explicit geometry", () => {
    const { opens, registry, stored } = geometrySetup();
    expect(registry.open({ kind: "party", chatId: 5 })).toBe("opened");
    expect(featuresMap(opens[0].features)).toMatchObject({
      width: String(DEFAULT_POPOUT_SIZE[0]),
      height: String(DEFAULT_POPOUT_SIZE[1]),
      left: "0",
      top: "0",
    });
    expect(stored()).toEqual({
      byKey: {
        "party:5": { width: DEFAULT_POPOUT_SIZE[0], height: DEFAULT_POPOUT_SIZE[1], left: 0, top: 0 },
      },
    });
  });

  it("adds only the new key's entry on a second open", () => {
    const { registry, stored } = geometrySetup();
    registry.open({ kind: "party", chatId: 5 }, { width: 600, height: 400, left: 100, top: 50 });
    registry.open({ kind: "media" });
    expect(stored()).toEqual({
      byKey: {
        "party:5": { width: 600, height: 400, left: 100, top: 50 },
        media: { width: DEFAULT_POPOUT_SIZE[0], height: DEFAULT_POPOUT_SIZE[1], left: 0, top: 0 },
      },
    });
  });

  it("lets explicit geometry win and stores the resolved rectangle", () => {
    const { opens, registry, stored } = geometrySetup();
    registry.open({ kind: "party" }, { width: 900, height: 500, left: 120, top: 60 });
    expect(featuresMap(opens[0].features)).toMatchObject({
      width: "900",
      height: "500",
      left: "120",
      top: "60",
    });
    expect(stored()).toEqual({ byKey: { party: { width: 900, height: 500, left: 120, top: 60 } } });
  });

  it("reuses the stored rectangle when a reopened popout passes none", () => {
    const { opens, registry } = geometrySetup();
    registry.open({ kind: "party" }, { width: 600, height: 400, left: 100, top: 50 });
    opens[0].handle.closed = true;
    expect(registry.open({ kind: "party" })).toBe("opened");
    expect(featuresMap(opens[1].features)).toMatchObject({
      width: "600",
      height: "400",
      left: "100",
      top: "50",
    });
  });

  it("writes nothing when the browser refuses the window", () => {
    const { rows, registry } = geometrySetup({ open: false });
    expect(registry.open({ kind: "party" })).toBe("rejected");
    expect(rows.size).toBe(0);
  });
});

describe("lifecycle", () => {
  it("requests a close through the channel and never calls handle.close()", () => {
    const onCloseRequest = vi.fn();
    const { opens, registry } = setup({ onCloseRequest });
    registry.open({ kind: "party", chatId: 5 });
    registry.requestClose("party:5");
    expect(onCloseRequest).toHaveBeenCalledWith("party:5");
    expect(opens[0].handle.closeCalls).toBe(0);
  });

  it("reports closed keys from prune", () => {
    const { opens, registry } = setup();
    registry.open({ kind: "one" });
    registry.open({ kind: "two" });
    opens[1].handle.closed = true;
    expect(registry.keys()).toEqual(["one", "two"]);
    expect(registry.prune()).toEqual(["two"]);
    expect(registry.keys()).toEqual(["one"]);
  });

  it("focus returns false for unknown or closed keys", () => {
    const { opens, registry } = setup();
    expect(registry.focus("missing")).toBe(false);
    registry.open({ kind: "one" });
    opens[0].handle.closed = true;
    expect(registry.focus("one")).toBe(false);
  });
});

describe("installUnloadGuard", () => {
  it("preventDefaults only while dirty and detaches on dispose", () => {
    const listeners: Function[] = [];
    const target = {
      addEventListener: (_type: string, handler: Function) => {
        listeners.push(handler);
      },
      removeEventListener: (_type: string, handler: Function) => {
        listeners.splice(listeners.indexOf(handler), 1);
      },
    };
    let dirty = false;
    const dispose = installUnloadGuard(() => dirty, target);
    expect(listeners).toHaveLength(1);

    const event = { preventDefault: vi.fn() };
    listeners[0](event);
    expect(event.preventDefault).not.toHaveBeenCalled();

    dirty = true;
    listeners[0](event);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);

    dispose();
    expect(listeners).toHaveLength(0);
  });
});
