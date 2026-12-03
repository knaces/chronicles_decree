// Compressor config persistence: user.config.compressor (server) with a
// localStorage mirror for instant boot / offline.
import {
  type CompressorConfig,
  defaultCompressorConfig,
  normalizeCompressorConfig,
} from "./compressor";
import { loadProfile, saveUserConfig } from "./profile";

const LS_KEY = "chronicles.compressor";

export async function loadCompressorConfig(): Promise<CompressorConfig> {
  try {
    const profile = await loadProfile();
    // The seeded profile unit is the owner. Code defaults cover a pre-seed
    // profile or an unset key; the browser never reads defaults/configs.
    const cfg = normalizeCompressorConfig(profile.config["compressor"]);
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
