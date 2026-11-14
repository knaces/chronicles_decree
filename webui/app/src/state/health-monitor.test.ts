import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatInfo } from "../api/types";

const hoisted = vi.hoisted(() => ({ connectionChecks: true }));

vi.mock("../api/client", () => ({
  api: {
    chats: { keepalive: vi.fn(async () => ({ last_activity: 1 })) },
    connections: { health: vi.fn(async () => null) },
  },
}));

vi.mock("./debug", () => ({
  debugConfig: () => ({ connectionChecks: hoisted.connectionChecks }),
  loadDebugConfig: vi.fn(async () => {}),
  subscribeDebugConfig: vi.fn(() => () => {}),
}));

import { HealthMonitor } from "./health-monitor";
import { store } from "./store";

describe("health monitor", () => {
  let monitor: HealthMonitor;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true })));
    hoisted.connectionChecks = true;
    store.activeChatId = 1;
    store.chatInfo = { connection_id: 1 } as ChatInfo;
    store.setConnectionChecks(true);
    monitor = new HealthMonitor({ isChildWindow: () => false });
  });

  afterEach(() => {
    monitor.stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("skips polling in child windows", () => {
    monitor = new HealthMonitor({ isChildWindow: () => true });
    monitor.sync();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not poll when connection checks are disabled", () => {
    hoisted.connectionChecks = false;
    monitor.sync();
    expect(vi.getTimerCount()).toBe(0);
    expect(store.apiHealthChecking).toBe(false);
  });

  it("starts one timer set per chat/connection and stops them", async () => {
    monitor.sync();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(3);
    monitor.sync();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(3);
    monitor.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("restarts timers when the active chat changes", async () => {
    monitor.sync();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(3);
    store.activeChatId = 2;
    store.chatInfo = { connection_id: 2 } as ChatInfo;
    monitor.sync();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(3);
  });
});
