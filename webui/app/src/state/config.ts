// Compressor config persistence: user.config.compressor (server) with a
// localStorage mirror for instant boot / offline.
import {
  type CompressorConfig,
  defaultCompressorConfig,
  normalizeCompressorConfig,
} from "./compressor";
import { loadProfile, saveUserConfig } from "./profile";
import { loadEffectiveConfig } from "./effective";

const LS_KEY = "chronicles.compressor";

export async function loadCompressorConfig(): Promise<CompressorConfig> {
  try {
    const [profile, effective] = await Promise.all([loadProfile(), loadEffectiveConfig()]);
    // The seeded profile unit is the owner. Code defaults cover a pre-seed
    // profile or an unset key; the browser never reads defaults/configs.
    const cfg = normalizeCompressorConfig(profile.config["compressor"]);
    // The Scroll budget level is the single compression topic: Off disables
    // the worker, and High/Middle/Low set the keep rate. The server resolves
    // that mapping; the browser only applies the effective values.
    const level = effective.compression.level;
    if (level) {
      if (effective.compression.keep_rate <= 0) cfg.enabled = false;
      else cfg.rate = effective.compression.keep_rate;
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
