// Master-window health polling: keepalive, server reachability, provider
// health, and the debug-config subscription that gates them.
import { api } from "../api/client";
import { store } from "./store";
import { logLine } from "./log";
import { debugConfig, loadDebugConfig, subscribeDebugConfig } from "./debug";
import { errorMessage } from "../api/errors";

export interface HealthMonitorOptions {
  /** Child windows never run the master health monitor. */
  isChildWindow: () => boolean;
}

export class HealthMonitor {
  private readonly isChildWindow: () => boolean;
  private unsubscribeDebug?: () => void;
  private key = "";
  private lastServer: "unknown" | "ok" | "down" = "unknown";
  private keepaliveTimer?: ReturnType<typeof setInterval>;
  private serverTimer?: ReturnType<typeof setInterval>;
  private providerTimer?: ReturnType<typeof setInterval>;

  constructor(options: HealthMonitorOptions) {
    this.isChildWindow = options.isChildWindow;
  }

  async init(): Promise<void> {
    await loadDebugConfig();
    this.unsubscribeDebug = subscribeDebugConfig((cfg) => {
      store.setConnectionChecks(cfg.connectionChecks);
      this.key = "";
      this.sync();
    });
  }

  /** Starts polling for the current chat/connection, if checks are on. */
  sync(): void {
    if (this.isChildWindow()) return;
    const key = `${store.activeChatId ?? 0}:${store.chatInfo?.connection_id ?? 0}`;
    if (key === this.key) return;
    this.key = key;
    this.stop();
    if (!store.activeChatId) {
      store.setApiHealthState(false, null);
      return;
    }
    store.setNetworkOnline(navigator.onLine);
    if (!debugConfig().connectionChecks) {
      store.setApiHealthState(false, null);
      return;
    }
    void this.keepalive();
    void this.checkServer();
    void this.checkProvider();
    this.keepaliveTimer = setInterval(() => void this.keepalive(), 60_000);
    this.serverTimer = setInterval(() => void this.checkServer(), 30_000);
    this.providerTimer = setInterval(() => void this.checkProvider(), 300_000);
  }

  /** One-off connectivity checks (online/offline transitions). */
  checkNow(): void {
    void this.checkServer();
    void this.checkProvider();
  }

  stop(): void {
    if (this.keepaliveTimer) clearInterval(this.keepaliveTimer);
    if (this.serverTimer) clearInterval(this.serverTimer);
    if (this.providerTimer) clearInterval(this.providerTimer);
    this.keepaliveTimer = undefined;
    this.serverTimer = undefined;
    this.providerTimer = undefined;
  }

  dispose(): void {
    this.stop();
    this.unsubscribeDebug?.();
    this.unsubscribeDebug = undefined;
  }

  private async keepalive(): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) return;
    try {
      const res = await api.chats.keepalive(chatId);
      store.setLastKeepalive(res.last_activity);
    } catch {
      // The server/network status readout already communicates failures.
    }
  }

  private async checkServer(): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    let next: "ok" | "down" = "down";
    try {
      const res = await fetch("/healthz", { signal: controller.signal });
      next = res.ok ? "ok" : "down";
    } catch {
      next = "down";
    } finally {
      clearTimeout(timer);
    }
    store.setServerHealth(next);
    if (next !== this.lastServer) {
      this.lastServer = next;
      logLine(next === "ok" ? "info" : "warn", "health", `server ${next}`);
    }
  }

  private async checkProvider(): Promise<void> {
    const connectionId = Number(store.chatInfo?.connection_id ?? 0);
    if (!connectionId) {
      store.setApiHealthState(false, null);
      return;
    }
    store.setApiHealthState(true);
    try {
      const health = await api.connections.health(connectionId);
      store.setApiHealthState(false, health);
      logLine(
        health.ok ? "debug" : "warn",
        "health",
        `provider ${health.ok ? "ok" : health.reachable ? "reachable" : "unreachable"} (${health.latency_ms ?? 0}ms)`,
        store.activeChatId ?? undefined,
      );
    } catch (err) {
      store.setApiHealthState(false, null);
      logLine(
        "warn",
        "health",
        `provider check failed: ${errorMessage(err)}`,
        store.activeChatId ?? undefined,
      );
    }
  }
}
