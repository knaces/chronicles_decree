// Master-window compressor wiring: leader-elected worker, config, and
// active-chat mirroring.
import { api } from "../api/client";
import { store } from "./store";
import {
  CompressorController,
  effectiveCompressorConfig,
  type CompressorConfig,
  type WorkerLike,
} from "./compressor";
import { loadCompressorConfig, saveCompressorConfig } from "./config";
import { setCompressorPoke } from "./generation";

export class CompressorRuntime {
  private controller: CompressorController;
  private lastChatId: number | null = null;
  private applied = "";
  private unsubscribe?: () => void;

  constructor() {
    this.controller = new CompressorController({
      createWorker: () => {
        try {
          return new Worker(new URL("../workers/compressor.ts", import.meta.url), {
            type: "module",
          }) as unknown as WorkerLike;
        } catch {
          return null;
        }
      },
      requestLock: (name, run) => {
        if (navigator.locks?.request) {
          return navigator.locks.request(name, () => run()).then(() => undefined);
        }
        return run(); // no Web Locks: assume this window is the only one
      },
      fetchTurns: async (chatId) => (await api.chats.turns(chatId)).turns,
      putCompressed: (chatId, turnId, source, text) =>
        api.chats.putCompressed(chatId, turnId, source, text),
      onStatus: (status, backlog) => store.setCompressor(status, backlog),
      onError: (message) => store.setCompressorError(message),
      onProgress: (progress, file) => store.setCompressorProgress(progress, file),
      onFallback: (fallback) => store.setCompressorFallback(fallback),
    });
    setCompressorPoke(() => this.controller.poke());
    this.unsubscribe = store.subscribe(() => this.refresh());
  }

  /** Effective config: profile settings overlaid with the chat override. */
  private refresh(): void {
    const cfg = effectiveCompressorConfig(store.compressorConfig, store.chatInfo?.compressor);
    const key = JSON.stringify(cfg);
    if (key === this.applied) return;
    this.applied = key;
    this.controller.setConfig(cfg);
    // A config change can enable/disable compression mid-chat: restart the
    // loop on the active chat (leader election makes this idempotent).
    if (store.activeChatId === null) return;
    this.lastChatId = null;
    if (cfg.enabled) this.sync();
    else this.controller.stopLoop();
  }

  async init(): Promise<void> {
    const cfg = await loadCompressorConfig();
    store.setCompressorConfig(cfg);
    this.applied = ""; // force the effective (chat-override) config
    this.refresh();
    this.sync();
  }

  /** Mirrors the store's active chat into the compressor loop. */
  sync(): void {
    const chatId = store.activeChatId;
    if (chatId === this.lastChatId) return;
    this.lastChatId = chatId;
    if (chatId === null) {
      this.controller.stopLoop();
      return;
    }
    this.controller.start(chatId);
  }

  poke(): void {
    this.controller.poke();
  }

  /** Restarts the loop after an unavailable/error state (model retry). */
  retry(): void {
    this.controller.stopLoop();
    this.lastChatId = null;
    const cfg = effectiveCompressorConfig(store.compressorConfig, store.chatInfo?.compressor);
    if (cfg.enabled) this.sync();
  }

  /** Stops for a hidden tab so the leader lock is never held there. */
  pause(): void {
    this.controller.stopLoop();
    this.lastChatId = null;
  }

  async toggle(): Promise<void> {
    await this.apply({ ...store.compressorConfig, enabled: !store.compressorConfig.enabled });
  }

  async setRate(rate: number): Promise<void> {
    // A manual rate is the Custom arm; the simple profiles own their rate.
    await this.apply({ ...store.compressorConfig, profile: "custom", rate });
  }

  async apply(cfg: CompressorConfig): Promise<void> {
    store.setCompressorConfig(cfg);
    if (cfg.enabled) {
      this.lastChatId = null; // force a fresh start
      this.sync();
    } else {
      this.controller.stopLoop();
      this.lastChatId = null;
    }
    await saveCompressorConfig(cfg);
  }

  dispose(): void {
    this.unsubscribe?.();
    this.controller.dispose();
  }
}
