import { api } from "../api/client";
import type { SeedList, SeedReport, SeedStatus, SeedUpdate } from "../api/types";

/** Human labels for the seed units the server reports. */
export const SEED_LABELS: Record<string, string> = {
  party: "Party structure",
  image: "Image defaults",
  history: "History window",
  generation: "Generation queue",
  party_generation: "Party instructions",
  universe_generation: "Universe instructions",
  image_text: "Image prompt text",
  db: "Reply metadata instruction",
  guided: "Guided guides",
  instruct_grouping: "Instruction grouping",
  party_prefix: "Party message prefix",
  party_suffix: "Party message suffix",
  scroll: "Scroll cache",
  compressor: "Compression",
};

/** Display label for one seed unit (unknown ids stay readable). */
export function seedLabel(id: string): string {
  return SEED_LABELS[id] ?? id;
}

export interface SeedSummary {
  total: number;
  edited: number;
  outdated: number;
}

/** Counts used for the section line and the "reimport outdated" action. */
export function seedSummary(seeds: SeedStatus[]): SeedSummary {
  let edited = 0;
  let outdated = 0;
  for (const seed of seeds) {
    if (seed.status === "edited") edited += 1;
    if (seed.outdated) outdated += 1;
  }
  return { total: seeds.length, edited, outdated };
}

/** One badge word; an outdated origin wins over the edited state. */
export function seedStatusText(seed: SeedStatus): string {
  if (seed.outdated) return "update available";
  if (seed.status === "edited") return "edited";
  if (seed.status === "missing") return "not seeded";
  return "seeded";
}

/** Renders one diff value for review; the server supplies both sides. */
export function seedValueText(value: unknown): string {
  if (value === undefined || value === null) return "(not set)";
  if (typeof value === "string") return value.length > 0 ? value : "(empty)";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value, null, 2);
}

/** One field's server-computed seed state for an editor badge/reset. */
export interface SeedFieldStatus {
  edited: boolean;
  /** Shipped value; the reset target. Absent when no diff carries it. */
  shipped?: unknown;
  /** Current profile value; absent when the leaf is unset. */
  current?: unknown;
}

/**
 * Reads one leaf's provenance from the seed list. The browser only consumes
 * the server-computed diff and edited list; it never builds a config path.
 */
export function seedFieldStatus(
  seeds: SeedStatus[],
  unit: string,
  field: string,
): SeedFieldStatus {
  const seed = seeds.find((item) => item.id === unit);
  const diff = seed?.diff?.find((item) => item.field === field);
  return {
    edited: seed?.edited_fields?.includes(field) ?? false,
    shipped: diff?.shipped,
    current: diff?.current,
  };
}

/** Loads the profile seed provenance and update prompt. */
export async function loadSeedUpdate(): Promise<SeedList> {
  return api.profile.seeds();
}

/** Loads only the provenance rows (settings screen). */
export async function loadSeeds(): Promise<SeedStatus[]> {
  const { seeds } = await loadSeedUpdate();
  return seeds;
}

/** Records the profile's skip decision for the current shipped version. */
export async function skipSeedUpdate(): Promise<SeedList> {
  return api.profile.skipSeeds();
}

/** Scoped reimport: resets exactly these units, never the profile. */
export async function reimportSeeds(
  ids: string[],
  accept = true,
): Promise<{ report: SeedReport; seeds: SeedStatus[]; update: SeedUpdate }> {
  return api.profile.reimportSeeds(ids, accept ? "accept" : "skip");
}

/** Per-field reset: writes only these nested leaves of one unit. */
export async function resetSeedFields(
  unit: string,
  fields: string[],
  accept = true,
): Promise<{ report: SeedReport; seeds: SeedStatus[]; update: SeedUpdate }> {
  return api.profile.reimportSeeds([unit], accept ? "accept" : "skip", {
    [unit]: fields,
  });
}
