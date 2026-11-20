// Compressor config persistence: user.config.compressor (server) with a
// localStorage mirror for instant boot / offline.
import {
  type CompressorConfig,
  compressorConfigFromDefaults,
  defaultCompressorConfig,
  normalizeCompressorConfig,
} from "./compressor";
import type { CompressionDefaults } from "../api/types";
import { api } from "../api/client";
import { loadProfile, saveUserConfig } from "./profile";
import { compressionKeep } from "./scroll";

const LS_KEY = "chronicles.compressor";

let defaultsTask: Promise<CompressionDefaults | undefined> | null = null;

/** One cached GET /defaults; the file is the shipped compression default. */
function loadCompressionDefaults(): Promise<CompressionDefaults | undefined> {
  if (!defaultsTask) {
    defaultsTask = api.defaults
      .get()
      .then((defaults) => defaults.app?.compression)
      .catch(() => {
        defaultsTask = null;
        return undefined;
      });
  }
  return defaultsTask;
}

export async function loadCompressorConfig(): Promise<CompressorConfig> {
  try {
    const [profile, fileDefaults] = await Promise.all([loadProfile(), loadCompressionDefaults()]);
    const base = compressorConfigFromDefaults(fileDefaults);
    const cfg = normalizeCompressorConfig(profile.config["compressor"], base);
    // The Scroll budget level is the single compression topic: Off disables
    // the worker, and High/Middle/Low set the keep rate.
    const scroll = profile.config["scroll"] as
      | { budget?: { compression?: string } }
      | undefined;
    const level = scroll?.budget?.compression;
    if (level) {
      const keep = compressionKeep(level);
      if (keep <= 0) cfg.enabled = false;
      else cfg.rate = keep;
    }
    localStorage.setItem(LS_KEY, JSON.stringify(cfg));
    return cfg;
  } catch {
    try {
      const mirror = localStorage.getItem(LS_KEY);
      return normalizeCompressorConfig(mirror ? JSON.parse(mirror) : undefined);
    } catch {
      return { ...defaultCompressorConfig };
    }
  }
}

export async function saveCompressorConfig(cfg: CompressorConfig): Promise<void> {
  localStorage.setItem(LS_KEY, JSON.stringify(cfg));
  try {
    await saveUserConfig({ compressor: cfg });
  } catch {
    // server unreachable: localStorage mirror is the fallback
  }
}
