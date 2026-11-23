// Per-profile history pull settings. Stored in user.config.history with a
// localStorage mirror so the chat opens instantly while /user loads.
import type { HistoryConfig } from "../api/types";
import { clampNumber } from "./numbers";
import { createPreferenceStore } from "./preference-store";

export type { HistoryConfig } from "../api/types";

const LS_KEY = "chronicles.history";

export const defaultHistoryConfig: HistoryConfig = {
  main_turns: 200,
  older_turns: 100,
  main_images: 50,
  older_images: 50,
  default_filter: "all",
};

export const HISTORY_FILTERS = ["all", "user", "assistant", "party", "universe"] as const;

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  return Math.floor(clampNumber(value, min, max, fallback));
}

/** Normalizes a user-config blob into bounded pull settings. */
export function normalizeHistoryConfig(raw: unknown): HistoryConfig {
  const cfg = { ...defaultHistoryConfig };
  if (!raw || typeof raw !== "object") return cfg;
  const r = raw as Record<string, unknown>;
  cfg.main_turns = clampInt(r.main_turns, cfg.main_turns, 50, 500);
  cfg.older_turns = clampInt(r.older_turns, cfg.older_turns, 25, 500);
  cfg.main_images = clampInt(r.main_images, cfg.main_images, 10, 200);
  cfg.older_images = clampInt(r.older_images, cfg.older_images, 10, 200);
  if (typeof r.default_filter === "string" && (HISTORY_FILTERS as readonly string[]).includes(r.default_filter)) {
    cfg.default_filter = r.default_filter as HistoryConfig["default_filter"];
  }
  return cfg;
}

const store = createPreferenceStore<HistoryConfig>({
  key: LS_KEY,
  domain: "history",
  defaults: defaultHistoryConfig,
  normalize: normalizeHistoryConfig,
  applyWhenEmpty: true,
  // Settings → History reports a failed save; the other preference stores
  // keep the local value silently.
  throwOnError: true,
});

export async function loadHistoryConfig(): Promise<HistoryConfig> {
  return store.load();
}

export async function saveHistoryConfig(cfg: HistoryConfig): Promise<void> {
  await store.save(cfg);
}
