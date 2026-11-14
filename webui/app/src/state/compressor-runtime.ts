// Master-window compressor wiring: leader-elected worker, config, and
// active-chat mirroring.
import { api } from "../api/client";
import { store } from "./store";
import {
  CompressorController,
  type CompressorConfig,
  type WorkerLike,
} from "./compressor";
import { loadCompressorConfig, saveCompressorConfig } from "./config";

export class CompressorRuntime {
  private controller: CompressorController;
  private lastChatId: number | null = null;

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
      putCompressed: (chatId, turnId, text) => api.chats.putCompressed(chatId, turnId, text),
      onStatus: (status, backlog) => store.setCompressor(status, backlog),
    });
  }

  async init(): Promise<void> {
    const cfg = await loadCompressorConfig();
    store.setCompressorConfig(cfg);
    this.controller.setConfig(cfg);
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

  /** Stops for a hidden tab so the leader lock is never held there. */
  pause(): void {
    this.controller.stopLoop();
    this.lastChatId = null;
  }

  async toggle(): Promise<void> {
    await this.apply({ ...store.compressorConfig, enabled: !store.compressorConfig.enabled });
  }

  async setRate(rate: number): Promise<void> {
    await this.apply({ ...store.compressorConfig, rate });
  }

  async apply(cfg: CompressorConfig): Promise<void> {
    store.setCompressorConfig(cfg);
    this.controller.setConfig(cfg);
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
    this.controller.dispose();
  }
}
