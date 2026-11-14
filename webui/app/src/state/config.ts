// Compressor config persistence: user.config.compressor (server) with a
// localStorage mirror for instant boot / offline.
import { api } from "../api/client";
import {
  type CompressorConfig,
  defaultCompressorConfig,
  normalizeCompressorConfig,
} from "./compressor";

const LS_KEY = "chronicles.compressor";

export async function loadCompressorConfig(): Promise<CompressorConfig> {
  try {
    const user = await api.user.get();
    const raw = (user.config as Record<string, unknown> | undefined)?.["compressor"];
    const cfg = normalizeCompressorConfig(raw);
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

/** Shallow-merges a config patch over the existing user config. */
export function mergeConfig(
  existing: Record<string, unknown> | undefined,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  return { ...(existing ?? {}), ...patch };
}

/**
 * Saves a partial user config, preserving unrelated keys (compressor,
 * unknown future settings). Resolves to the merged config.
 */
export async function saveUserConfig(
  patch: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const user = await api.user.get();
  // A fresh profile has no name yet; the server requires one on update.
  // "User" is the documented default identity (also used by macros).
  const name = user.name || "User";
  const config = mergeConfig(user.config as Record<string, unknown> | undefined, patch);
  await api.user.put({ name, note: user.note, config });
  return config;
}