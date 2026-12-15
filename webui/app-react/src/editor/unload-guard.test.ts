import { afterEach, describe, expect, it, vi } from "vitest";
import { clearTabGuards, registerDirtyPredicate } from "../shell/tabs/dirty-guard";
import { setLeaving } from "./leave-guard";
import {
  disposeUnloadGuard,
  installDirtyCountUnloadGuard,
  installUnloadGuard,
  refreshUnloadGuard,
  unloadListenerCount,
} from "./unload-guard";

type Listener = (event: { preventDefault(): void; returnValue?: string }) => void;

function fakeWindow(): {
  target: Pick<Window, "addEventListener" | "removeEventListener">;
  addEventListener: ReturnType<typeof vi.fn>;
  removeEventListener: ReturnType<typeof vi.fn>;
  listeners: Set<Listener>;
} {
  const listeners = new Set<Listener>();
  const addEventListener = vi.fn((type: string, listener: Listener) => {
    if (type === "beforeunload") listeners.add(listener);
  });
  const removeEventListener = vi.fn((type: string, listener: Listener) => {
    if (type === "beforeunload") listeners.delete(listener);
  });
  const target = {
    addEventListener,
    removeEventListener,
  } as unknown as Pick<Window, "addEventListener" | "removeEventListener">;
  return { target, addEventListener, removeEventListener, listeners };
}

afterEach(() => {
  disposeUnloadGuard();
  setLeaving(false);
  clearTabGuards("u:main");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("installUnloadGuard", () => {
  it("adds and removes one listener across 0 -> 1 -> 0 -> 2 -> 0 transitions", () => {
    let dirty = 0;
    const win = fakeWindow();
    const dispose = installUnloadGuard(() => dirty > 0, win.target);

    expect(win.addEventListener).toHaveBeenCalledTimes(0);
    expect(unloadListenerCount()).toBe(0);

    dirty = 1;
    refreshUnloadGuard();
    expect(win.addEventListener).toHaveBeenCalledTimes(1);
    expect(unloadListenerCount()).toBe(1);

    // Still dirty is not a new transition.
    refreshUnloadGuard();
    expect(win.addEventListener).toHaveBeenCalledTimes(1);

    dirty = 0;
    refreshUnloadGuard();
    expect(win.removeEventListener).toHaveBeenCalledTimes(1);
    expect(unloadListenerCount()).toBe(0);

    dirty = 2;
    refreshUnloadGuard();
    expect(win.addEventListener).toHaveBeenCalledTimes(2);
    expect(unloadListenerCount()).toBe(1);

    dirty = 0;
    refreshUnloadGuard();
    expect(win.removeEventListener).toHaveBeenCalledTimes(2);

    dispose();
    expect(win.removeEventListener).toHaveBeenCalledTimes(2);
    expect(win.listeners.size).toBe(0);
  });

  it("already arms at install when the predicate starts dirty", () => {
    const win = fakeWindow();
    const dispose = installUnloadGuard(() => true, win.target);

    expect(unloadListenerCount()).toBe(1);
    expect(win.listeners.size).toBe(1);

    dispose();
    expect(win.listeners.size).toBe(0);
    expect(unloadListenerCount()).toBe(0);
  });

  it("sets returnValue and calls preventDefault and nothing else", () => {
    const win = fakeWindow();
    const dispose = installUnloadGuard(() => true, win.target);
    const event = { preventDefault: vi.fn(), returnValue: "keep me" };

    for (const listener of win.listeners) listener(event);

    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(event.returnValue).toBe("");
    dispose();
  });

  it("treats a throwing predicate as dirty", () => {
    const win = fakeWindow();
    const dispose = installUnloadGuard(() => {
      throw new Error("predicate exploded");
    }, win.target);

    expect(unloadListenerCount()).toBe(1);
    dispose();
  });

  it("is suppressed while leaving", () => {
    const win = fakeWindow();
    const dispose = installUnloadGuard(() => true, win.target);
    expect(unloadListenerCount()).toBe(1);

    setLeaving(true);
    refreshUnloadGuard();
    expect(unloadListenerCount()).toBe(0);

    setLeaving(false);
    refreshUnloadGuard();
    expect(unloadListenerCount()).toBe(1);
    dispose();
  });
});

describe("installDirtyCountUnloadGuard", () => {
  it("shares one listener across repeated mounts and follows the registry", () => {
    const win = fakeWindow();
    vi.stubGlobal("window", win.target);

    const first = installDirtyCountUnloadGuard();
    const second = installDirtyCountUnloadGuard();
    expect(second).toBe(first);
    expect(unloadListenerCount()).toBe(0);

    registerDirtyPredicate("u:main", () => true);
    refreshUnloadGuard();
    expect(win.addEventListener).toHaveBeenCalledTimes(1);
    expect(unloadListenerCount()).toBe(1);

    clearTabGuards("u:main");
    refreshUnloadGuard();
    expect(win.removeEventListener).toHaveBeenCalledTimes(1);
    expect(unloadListenerCount()).toBe(0);

    first();
    second();
    expect(unloadListenerCount()).toBe(0);
  });

  it("installs a fresh listener after dispose", () => {
    const win = fakeWindow();
    vi.stubGlobal("window", win.target);

    const first = installDirtyCountUnloadGuard();
    first();
    const second = installDirtyCountUnloadGuard();
    expect(second).not.toBe(first);

    registerDirtyPredicate("u:main", () => true);
    refreshUnloadGuard();
    expect(unloadListenerCount()).toBe(1);
    second();
  });
});
