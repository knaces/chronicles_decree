import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./store", () => ({
  store: {
    activeChatId: 3 as number | null,
    load: vi.fn(async () => true),
    clearChat: vi.fn(),
  },
}));

vi.mock("./drafts", () => ({ commitIfDirty: vi.fn(async () => {}) }));
vi.mock("../router", () => ({
  routeForChat: (id: number) => `/?chat=${id}`,
  routeForLanding: () => "/",
}));

import { ChatNavigator } from "./navigation";
import { store } from "./store";
import { commitIfDirty } from "./drafts";

describe("chat navigation", () => {
  let pushState: ReturnType<typeof vi.fn>;
  let replaceState: ReturnType<typeof vi.fn>;
  let clearChat: ReturnType<typeof vi.fn>;
  let load: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    pushState = vi.fn();
    replaceState = vi.fn();
    vi.stubGlobal("history", { pushState, replaceState });
    vi.stubGlobal("localStorage", {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    });
    load = vi.mocked(store.load);
    load.mockReset();
    load.mockResolvedValue(true);
    clearChat = vi.mocked(store.clearChat);
    clearChat.mockReset();
    store.activeChatId = 3;
    vi.mocked(commitIfDirty).mockReset();
    vi.mocked(commitIfDirty).mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("opens a chat and pushes history only in the master window", async () => {
    const onLoaded = vi.fn();
    const attach = vi.fn();
    const navigator = new ChatNavigator({
      isMaster: () => true,
      onLoaded,
      onCleared: vi.fn(),
      attach,
    });

    await navigator.open(5, true);
    expect(load).toHaveBeenCalledWith(5);
    expect(onLoaded).toHaveBeenCalledWith(5);
    expect(attach).toHaveBeenCalledWith(5);
    expect(pushState).toHaveBeenCalledWith({ chat: 5 }, "", "/?chat=5");
    expect(localStorage.setItem).toHaveBeenCalledWith("chronicles.lastChat", "5");
  });

  it("does not write history in a child window", async () => {
    const navigator = new ChatNavigator({
      isMaster: () => false,
      onLoaded: vi.fn(),
      onCleared: vi.fn(),
      attach: vi.fn(),
    });
    await navigator.open(5, true);
    expect(pushState).not.toHaveBeenCalled();
  });

  it("ignores a superseded open", async () => {
    load.mockResolvedValue(false);
    const onLoaded = vi.fn();
    const attach = vi.fn();
    const navigator = new ChatNavigator({
      isMaster: () => true,
      onLoaded,
      onCleared: vi.fn(),
      attach,
    });
    await navigator.open(5, true);
    expect(onLoaded).not.toHaveBeenCalled();
    expect(attach).not.toHaveBeenCalled();
    expect(pushState).not.toHaveBeenCalled();
    expect(localStorage.setItem).not.toHaveBeenCalled();
  });

  it("clears the chat and falls back to landing when loading fails", async () => {
    load.mockRejectedValue(new Error("missing"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const onCleared = vi.fn();
    const navigator = new ChatNavigator({
      isMaster: () => true,
      onLoaded: vi.fn(),
      onCleared,
      attach: vi.fn(),
    });
    await navigator.open(9, true);
    expect(clearChat).toHaveBeenCalled();
    expect(onCleared).toHaveBeenCalled();
    expect(replaceState).toHaveBeenCalledWith({}, "", "/");
    errorSpy.mockRestore();
  });

  it("restores the remembered chat on bootstrap", async () => {
    vi.mocked(localStorage.getItem).mockReturnValue("7");
    const navigator = new ChatNavigator({
      isMaster: () => false,
      onLoaded: vi.fn(),
      onCleared: vi.fn(),
      attach: vi.fn(),
    });
    await expect(navigator.bootstrap()).resolves.toBe(7);
    expect(load).toHaveBeenCalledWith(7);
  });
});
