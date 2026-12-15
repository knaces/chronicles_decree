// @vitest-environment happy-dom
// The P4A guard adapter over the real `ModalsProvider`: each row of plan 4.7 is
// driven through the seam its host calls, so a missing path fails a test rather
// than a review.

import { act, createElement as h } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { ModalsProvider, modals, useModals } from "@mantine/modals";
import { createBrowserHistory } from "@tanstack/react-router";
import type { RouterHistory } from "@tanstack/react-router";
import { createRowStore } from "../host/ui-state-row";
import type {
  QueuedWrite,
  Row,
  RowAddress,
  UIStateClient,
  WriteSink,
} from "../host/ui-state-client";
import type { HostContext } from "../host/host-boot";
import { mountRouter } from "../host/router";
import type { AppRouter, MountedRouter } from "../host/router";
import type { HostSync } from "../host/sync";
import { switchUi } from "../host/ui-switch";
import { overlayStack } from "../shell/overlay-stack";
import {
  assertCanLeave,
  assertCanLeaveAll,
  clearTabGuards,
  registerDirtyPredicate,
  registerSaveHandler,
} from "../shell/tabs/dirty-guard";
import { createTabRegistry } from "../shell/tabs/registry";
import type { RailsRow, TabRegistry } from "../shell/tabs/registry";
import { fakeRows, memoryStorage } from "../test/rows";
import {
  EDITOR_CLOSE_PATHS,
  handlePopoutCloseRequest,
  handlePopoutUserClose,
  installEditorLeaveGuard,
  isLeaving,
  requestLeave,
  requestLeaveAll,
  requestNavigation,
  requestSwitch,
  setLeaving,
} from "./leave-guard";
import type { EditorClosePath } from "./leave-guard";
import {
  disposeUnloadGuard,
  installDirtyCountUnloadGuard,
  refreshUnloadGuard,
  unloadListenerCount,
} from "./unload-guard";

const SURFACES = ["u:main", "u:other", "u:third"];

function ModalCountProbe(): ReactElement {
  const { modals: open } = useModals();
  return h("span", { id: "modal-count" }, String(open.length));
}

interface Mounted {
  container: HTMLDivElement;
  root: Root;
}

async function mount(): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(h(MantineProvider, null, h(ModalsProvider, null, h(ModalCountProbe))));
  });
  return { container, root };
}

async function unmount(view: Mounted): Promise<void> {
  await act(async () => {
    view.root.unmount();
  });
  view.container.remove();
}

function modalCount(): number {
  return Number(document.getElementById("modal-count")?.textContent ?? "-1");
}

// The newest surface wins: a closed Mantine modal keeps its content mounted
// until the exit transition ends, so a just-closed sheet can still match first.
function findButton(label: string): HTMLButtonElement | null {
  const matches = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).filter(
    (button) => (button.textContent ?? "").trim() === label,
  );
  return matches.length > 0 ? matches[matches.length - 1] : null;
}

async function click(label: string): Promise<void> {
  const button = findButton(label);
  if (!button) throw new Error(`button "${label}" missing`);
  await act(async () => {
    button.click();
  });
}

/** Lets the guard lock open the sheet and React commit it. */
async function settleSheet(): Promise<void> {
  await act(async () => {});
}

interface Registry {
  registry: TabRegistry;
}

function setupRegistry(): Registry {
  const client = {
    queue(_address: RowAddress, _write: QueuedWrite, _sink: WriteSink): void {},
    async flush(): Promise<void> {},
  };
  const store = createRowStore<RailsRow>({
    uiId: "react",
    namespace: "tabs",
    key: "rails",
    client: client as unknown as UIStateClient,
    storage: memoryStorage(),
  });
  const row: Row = {
    namespace: "tabs",
    key: "rails",
    scope: "ui",
    revision: 1,
    schemaVersion: 1,
    updatedAt: 1,
    bytes: 1,
    value: {
      rails: {
        left: { order: ["u:main"], active: "u:main", pinned: [] },
        right: { order: [], active: null, pinned: [] },
      },
    },
  };
  store.applyRemote(row);
  return { registry: createTabRegistry({ store }) };
}

let view: Mounted | null = null;
let restoreGuard: (() => void) | null = null;

beforeEach(async () => {
  view = await mount();
  // This suite has no router in most tests, so the router blocker is a
  // documented no-op and says so once per install. Keep exactly that line out
  // of the output without hiding any other warning.
  const realWarn = console.warn;
  vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
    if (args[0] === "host/router: registerNavigationBlocker ran before a router existed") return;
    realWarn(...args);
  });
  restoreGuard = installEditorLeaveGuard();
});

afterEach(async () => {
  restoreGuard?.();
  restoreGuard = null;
  await act(async () => {
    modals.closeAll();
  });
  overlayStack.clear();
  setLeaving(false);
  disposeUnloadGuard();
  for (const id of SURFACES) clearTabGuards(id);
  if (view) await unmount(view);
  view = null;
  vi.restoreAllMocks();
});

/** One case per row of plan 4.7: sheet vs direct, through the row's seam. */
async function runClosePath(path: EditorClosePath): Promise<void> {
  const perform = vi.fn();

  switch (path.entry) {
    case "requestLeave": {
      registerDirtyPredicate("u:main", () => true, { title: "Chat settings" });
      const decision = requestLeave("u:main", perform);
      await settleSheet();
      expect(modalCount()).toBe(1);
      expect(document.body.textContent).toContain("Chat settings");
      // Row 2 is the Escape entry: Escape means Stay, so no close runs.
      if (path.n === 2) {
        await click("Stay");
        await expect(decision).resolves.toBe(false);
        expect(perform).not.toHaveBeenCalled();
      } else {
        await click("Discard");
        await expect(decision).resolves.toBe(true);
        expect(perform).toHaveBeenCalledTimes(1);
      }
      return;
    }

    case "requestNavigation": {
      registerDirtyPredicate("u:main", () => true);
      const decision = requestNavigation(perform);
      await settleSheet();
      expect(modalCount()).toBe(1);
      await click("Discard");
      await expect(decision).resolves.toBe(true);
      expect(perform).toHaveBeenCalledTimes(1);
      return;
    }

    case "assertCanLeave": {
      const { registry } = setupRegistry();
      registerDirtyPredicate("u:main", () => true);
      const host = path.n === 7 ? "window" : "popout";
      const operation =
        path.n === 6 ? registry.close("u:main") : registry.move("u:main", host);
      await settleSheet();
      expect(modalCount()).toBe(1);
      await click("Discard");
      await act(async () => {
        await operation;
      });
      if (path.n === 6) {
        expect(registry.isOpen("u:main")).toBe(false);
      } else {
        expect(registry.snapshot().hosts["u:main"]).toBe(host);
      }
      return;
    }

    case "handlePopoutUserClose":
    case "handlePopoutCloseRequest": {
      registerDirtyPredicate("u:main", () => true);
      const decision =
        path.entry === "handlePopoutUserClose"
          ? handlePopoutUserClose("u:main")
          : handlePopoutCloseRequest("u:main");
      await settleSheet();
      expect(modalCount()).toBe(1);
      await click("Discard");
      await expect(decision).resolves.toBe("closed");
      return;
    }

    case "assertCanLeaveAll": {
      registerDirtyPredicate("u:main", () => true, { title: "Chat settings" });
      registerDirtyPredicate("u:other", () => true, { title: "Appearance" });
      if (path.n === 11) {
        // switchUi awaits the guard; false keeps the current UI.
        const assign = vi.fn();
        const decision = switchUi("classic", { guard: () => assertCanLeaveAll(), assign });
        await settleSheet();
        expect(modalCount()).toBe(1);
        expect(document.body.textContent).toContain("Appearance");
        await click("Discard all");
        await expect(decision).resolves.toBe(true);
        expect(assign).toHaveBeenCalledWith("/classic/");
        return;
      }
      const decision = requestLeaveAll(perform);
      await settleSheet();
      expect(modalCount()).toBe(1);
      await click("Discard all");
      await expect(decision).resolves.toBe(true);
      expect(perform).toHaveBeenCalledTimes(1);
      return;
    }

    case "installDirtyCountUnloadGuard": {
      registerDirtyPredicate("u:main", () => true);
      const dispose = installDirtyCountUnloadGuard();
      refreshUnloadGuard();
      // Not a sheet: the browser owns the prompt, and it only exists while dirty.
      expect(unloadListenerCount()).toBe(1);
      expect(modalCount()).toBe(0);
      dispose();
      return;
    }

    case "requestSwitch": {
      registerDirtyPredicate("u:main", () => true);
      const select = vi.fn();
      const decision = requestSwitch("u:main", "next-key", select);
      await settleSheet();
      expect(modalCount()).toBe(1);
      await click("Discard");
      await expect(decision).resolves.toBe("switch");
      expect(select).toHaveBeenCalledWith("next-key");
      return;
    }

    default: {
      // Path 15: a successful delete closes with `force` and never asks.
      const { registry } = setupRegistry();
      registerDirtyPredicate("u:main", () => true);
      await act(async () => {
        await registry.close("u:main", { force: true });
      });
      expect(modalCount()).toBe(0);
      expect(registry.isOpen("u:main")).toBe(false);
      return;
    }
  }
}

describe("close paths (plan 4.7)", () => {
  it("lists each of the 15 paths exactly once", () => {
    expect(EDITOR_CLOSE_PATHS).toHaveLength(15);
    expect(new Set(EDITOR_CLOSE_PATHS.map((path) => path.n)).size).toBe(15);
    expect(new Set(EDITOR_CLOSE_PATHS.map((path) => path.id)).size).toBe(15);
  });

  for (const path of EDITOR_CLOSE_PATHS) {
    it(`${path.n}. ${path.label} (${path.entry})`, async () => {
      await runClosePath(path);
    });
  }
});

describe("guard lock", () => {
  it("opens one sheet for concurrent requests and shares the decision", async () => {
    registerDirtyPredicate("u:main", () => true);
    const firstPerform = vi.fn();
    const secondPerform = vi.fn();

    const first = requestLeave("u:main", firstPerform);
    const second = requestLeave("u:main", secondPerform);
    await settleSheet();
    expect(modalCount()).toBe(1);

    await click("Discard");
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(true);
    expect(firstPerform).toHaveBeenCalledTimes(1);
    expect(secondPerform).toHaveBeenCalledTimes(1);
    expect(modalCount()).toBe(0);
  });

  it("closes clean surfaces without a sheet", async () => {
    const perform = vi.fn();
    await expect(requestLeave("u:main", perform)).resolves.toBe(true);
    expect(perform).toHaveBeenCalledTimes(1);
    expect(modalCount()).toBe(0);
  });
});

describe("guard states", () => {
  it("disables the sheet while a save is pending", async () => {
    let release: () => void = () => {};
    registerDirtyPredicate("u:main", () => true);
    registerSaveHandler("u:main", () => {
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    });
    const perform = vi.fn();

    const decision = requestLeave("u:main", perform);
    await settleSheet();
    await click("Save");

    expect(modalCount()).toBe(1);
    expect(document.querySelector("[data-ui-dialog-pending]")).not.toBeNull();
    expect(findButton("Discard")?.disabled).toBe(true);
    expect(findButton("Stay")?.disabled).toBe(true);
    expect(perform).not.toHaveBeenCalled();

    await act(async () => {
      release();
    });
    await expect(decision).resolves.toBe(true);
    expect(perform).toHaveBeenCalledTimes(1);
  });

  it("disables Save and offers Review when the surface cannot save", async () => {
    const onReview = vi.fn();
    registerDirtyPredicate("u:main", () => true, {
      title: "Chat settings",
      canSave: () => false,
      saveReason: () => "Fix 2 fields to save",
      onReview,
    });
    registerSaveHandler("u:main", async () => {});
    const perform = vi.fn();

    const decision = requestLeave("u:main", perform);
    await settleSheet();

    expect(findButton("Save")?.disabled).toBe(true);
    expect(document.querySelector("[data-ui-dialog-save-reason]")?.textContent).toContain(
      "Fix 2 fields to save",
    );

    await click("Review");
    await expect(decision).resolves.toBe(false);
    expect(onReview).toHaveBeenCalledTimes(1);
    expect(perform).not.toHaveBeenCalled();
  });

  it("keeps the surface when the save fails", async () => {
    registerDirtyPredicate("u:main", () => true);
    registerSaveHandler("u:main", async () => {
      throw new Error("write refused");
    });
    const perform = vi.fn();

    const decision = requestLeave("u:main", perform);
    await settleSheet();
    await click("Save");

    expect(modalCount()).toBe(1);
    expect(document.querySelector("[data-ui-dialog-error]")).not.toBeNull();
    expect(perform).not.toHaveBeenCalled();

    await click("Stay");
    await expect(decision).resolves.toBe(false);
    expect(perform).not.toHaveBeenCalled();
  });

  it("does not reopen the sheet when the surface unregisters during its close", async () => {
    registerDirtyPredicate("u:main", () => true);
    const seen: boolean[] = [];
    const perform = async () => {
      seen.push(isLeaving());
      clearTabGuards("u:main");
      registerDirtyPredicate("u:other", () => true);
      seen.push(await assertCanLeave("u:other"));
    };

    const decision = requestLeave("u:main", perform);
    await settleSheet();
    await click("Discard");

    await expect(decision).resolves.toBe(true);
    expect(seen).toEqual([true, true]);
    expect(modalCount()).toBe(0);
  });

  it("performs directly while leaving is set", async () => {
    registerDirtyPredicate("u:main", () => true);
    setLeaving(true);
    const perform = vi.fn();

    await expect(requestLeave("u:main", perform)).resolves.toBe(true);
    expect(perform).toHaveBeenCalledTimes(1);
    expect(modalCount()).toBe(0);
  });
});

describe("multi-dirty", () => {
  it("shows one labelled sheet and stops Save all at the first failing surface", async () => {
    let settingsDirty = true;
    registerDirtyPredicate("u:main", () => settingsDirty, { title: "Chat settings" });
    registerDirtyPredicate("u:other", () => true, { title: "Appearance" });
    registerDirtyPredicate("u:third", () => true, { title: "Generation" });
    registerSaveHandler("u:main", async () => {
      settingsDirty = false;
    });
    registerSaveHandler("u:other", async () => {
      throw new Error("write refused");
    });
    const thirdSave = vi.fn(async () => {});
    registerSaveHandler("u:third", thirdSave);
    const perform = vi.fn();

    const decision = requestLeaveAll(perform);
    await settleSheet();

    expect(modalCount()).toBe(1);
    expect(document.body.textContent).toContain("Chat settings");
    expect(document.body.textContent).toContain("Appearance");
    expect(document.body.textContent).toContain("Generation");
    // One vocabulary, distinct labels: this sheet acts on every dirty surface.
    expect(findButton("Save all")).not.toBeNull();
    expect(findButton("Discard all")).not.toBeNull();
    expect(findButton("Stay")).not.toBeNull();
    expect(findButton("Save")).toBeNull();
    expect(findButton("Discard")).toBeNull();

    await click("Save all");
    expect(modalCount()).toBe(1);
    expect(document.querySelector("[data-ui-dialog-multi-failed]")?.textContent).toContain(
      "Appearance",
    );
    expect(thirdSave).not.toHaveBeenCalled();
    expect(perform).not.toHaveBeenCalled();

    await click("Discard all");
    await expect(decision).resolves.toBe(true);
    expect(perform).toHaveBeenCalledTimes(1);
  });
});

describe("requestSwitch", () => {
  it("keeps the old selection on Stay", async () => {
    registerDirtyPredicate("u:main", () => true);
    const select = vi.fn();

    const decision = requestSwitch("u:main", "next-key", select);
    await settleSheet();
    await click("Stay");

    await expect(decision).resolves.toBe("stay");
    expect(select).not.toHaveBeenCalled();
  });
});

/** Lets async navigation settle (history microtasks + a React commit). */
async function flush(times = 3): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

/**
 * The browser-history surface `createBrowserHistory` touches, with a `pop`
 * helper that fires the real `popstate` listener. `go` restores the index the
 * way a browser rolls back a blocked pop; happy-dom's own `history.back()`
 * navigates the whole frame, so Back / Forward is driven through this stub.
 */
function fakeWindow(start: string): {
  location: { pathname: string; search: string; hash: string; href: string };
  history: Record<string, unknown>;
  addEventListener(type: string, fn: () => void): void;
  removeEventListener(type: string, fn: () => void): void;
  document: { baseURI: string };
  pop(delta: number): void;
} {
  const origin = "http://localhost";
  const entries: { href: string; state: unknown }[] = [
    { href: `${origin}${start}`, state: { __TSR_index: 0 } },
  ];
  let index = 0;
  const listeners = new Map<string, Set<() => void>>();
  const current = (): string => entries[index]?.href ?? `${origin}/`;
  const resolve = (url?: string): string => (url ? `${origin}${url}` : current());
  const notifyPop = (): void => {
    for (const listener of [...(listeners.get("popstate") ?? [])]) void listener();
  };

  return {
    location: {
      get pathname() {
        return new URL(current()).pathname;
      },
      get search() {
        return new URL(current()).search;
      },
      get hash() {
        return new URL(current()).hash;
      },
      get href() {
        return current();
      },
    },
    history: {
      get state() {
        return entries[index]?.state;
      },
      get length() {
        return entries.length;
      },
      pushState(state: unknown, _unused: string, url?: string) {
        entries.length = index + 1;
        entries.push({ href: resolve(url), state });
        index = entries.length - 1;
      },
      replaceState(state: unknown, _unused: string, url?: string) {
        entries[index] = { href: resolve(url), state };
      },
      back() {},
      forward() {},
      go(delta: number) {
        index = Math.min(Math.max(index + delta, 0), entries.length - 1);
        queueMicrotask(notifyPop);
      },
    },
    addEventListener(type, fn) {
      const set = listeners.get(type) ?? new Set<() => void>();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    document: { baseURI: `${origin}/` },
    pop(delta) {
      index = Math.min(Math.max(index + delta, 0), entries.length - 1);
      notifyPop();
    },
  };
}

describe("router navigation (plan 4.7 paths 3/4/5)", () => {
  let routed: { mounted: MountedRouter; container: HTMLDivElement } | null = null;

  function routerHost(): HostContext {
    return {
      uiId: "react",
      client: {} as UIStateClient,
      rows: fakeRows(),
      sync: { subscribe: () => () => {}, close: () => {} } as unknown as HostSync,
      profileName: "Ann",
      chatId: null,
      read: async () => {},
    };
  }

  /** The app installs the guard after `mountRouter`; the test does the same. */
  async function mountRouted(start: string, history?: RouterHistory): Promise<AppRouter> {
    if (!history) window.history.replaceState(null, "", start);
    const container = document.createElement("div");
    document.body.appendChild(container);
    let mounted!: MountedRouter;
    await act(async () => {
      mounted = mountRouter(container, routerHost(), { basepath: "/react", history });
    });
    await flush();
    routed = { mounted, container };
    restoreGuard?.();
    restoreGuard = installEditorLeaveGuard();
    return mounted.router;
  }

  afterEach(async () => {
    if (!routed) return;
    const entry = routed;
    routed = null;
    await act(async () => {
      entry.mounted.unmount();
    });
    entry.container.remove();
    window.history.replaceState(null, "", "/");
  });

  it("opens the sheet for a router push and Stay keeps the url", async () => {
    const router = await mountRouted("/react/chat/5");
    registerDirtyPredicate("u:main", () => true, { title: "Chat settings" });

    void router.navigate({ to: "/chat/7" });
    await settleSheet();

    expect(modalCount()).toBe(1);
    expect(document.body.textContent).toContain("Chat settings");
    await click("Stay");
    await flush();

    expect(window.location.pathname).toBe("/react/chat/5");
    expect(router.state.location.pathname).toBe("/chat/5");
    expect(modalCount()).toBe(0);
  });

  it("navigates on Discard", async () => {
    const router = await mountRouted("/react/chat/5");
    registerDirtyPredicate("u:main", () => true);

    void router.navigate({ to: "/chat/7" });
    await settleSheet();
    expect(modalCount()).toBe(1);
    await click("Discard");
    await flush();

    expect(window.location.pathname).toBe("/react/chat/7");
    expect(router.state.location.pathname).toBe("/chat/7");
  });

  it("navigates immediately with no dirty surface", async () => {
    const router = await mountRouted("/react/chat/5");

    void router.navigate({ to: "/chat/7" });
    await flush();

    expect(modalCount()).toBe(0);
    expect(window.location.pathname).toBe("/react/chat/7");
    expect(router.state.location.pathname).toBe("/chat/7");
  });

  it("blocks the popstate path that browser Back uses", async () => {
    const win = fakeWindow("/react/chat/5");
    const router = await mountRouted("/react/chat/5", createBrowserHistory({ window: win }));

    void router.navigate({ to: "/chat/7" });
    await flush();
    expect(win.location.pathname).toBe("/react/chat/7");

    registerDirtyPredicate("u:main", () => true);
    win.pop(-1);
    await settleSheet();
    expect(modalCount()).toBe(1);
    await click("Stay");
    await flush();

    // Blocked: the pop is rolled back and the route holds.
    expect(win.location.pathname).toBe("/react/chat/7");
    expect(router.state.location.pathname).toBe("/chat/7");

    clearTabGuards("u:main");
    win.pop(-1);
    await flush();
    expect(win.location.pathname).toBe("/react/chat/5");
    expect(router.state.location.pathname).toBe("/chat/5");
  });
});

describe("install without a router", () => {
  it("installs a no-op blocker and returns a working disposer", async () => {
    // The file-level install already ran with no router in the document.
    const dispose = installEditorLeaveGuard();
    expect(typeof dispose).toBe("function");

    // The install must not break the multi-surface path it also serves.
    registerDirtyPredicate("u:main", () => true, { title: "Chat settings" });
    registerDirtyPredicate("u:other", () => true, { title: "Appearance" });
    const decision = assertCanLeaveAll();
    await settleSheet();
    expect(modalCount()).toBe(1);
    await click("Discard all");
    await expect(decision).resolves.toBe(true);

    expect(() => dispose()).not.toThrow();
    expect(() => dispose()).not.toThrow();
  });
});
