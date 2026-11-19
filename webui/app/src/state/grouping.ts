// Instruction grouping (paired delimiters) helpers: the effective config
// is the profile object over the shipped defaults, key by key. An empty
// string is a real value (removes that delimiter), an absent key inherits.
import type { InstructGrouping } from "../api/types";

const KEYS: (keyof InstructGrouping)[] = [
  "instruct_system_header",
  "instruct_system_footer",
  "instruct_scenario_header",
  "instruct_scenario_footer",
  "instruct_static_header",
  "instruct_static_footer",
  "instruct_volatile_header",
  "instruct_volatile_footer",
];

/** Normalizes an unknown config/blob value into a grouping object. */
export function normalizeInstructGrouping(raw: unknown): InstructGrouping {
  const out: InstructGrouping = {};
  if (!raw || typeof raw !== "object") return out;
  const stored = raw as Record<string, unknown>;
  for (const key of KEYS) {
    if (typeof stored[key] === "string") out[key] = stored[key] as string;
  }
  return out;
}

/**
 * Effective grouping: defaults overlaid with the profile object. Key
 * presence wins (including empty strings); absent keys inherit.
 */
export function effectiveInstructGrouping(
  base: InstructGrouping | undefined,
  stored: unknown,
): InstructGrouping {
  return { ...normalizeInstructGrouping(base), ...normalizeInstructGrouping(stored) };
}
