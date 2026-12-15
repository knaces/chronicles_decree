// Guided validation and fit guards (ui-collections-guided.md 5.7). Pure: no
// DOM, no Lit, no transport. The output cap comes from the server preview, never
// a local reserve, so the fit guard and the provider request share one number.

import type { UniverseCard } from "../../api/entities";
import { guidedTakenNames } from "./sources";

/** Exact locale integer, e.g. `1536` -> `1,536`; never abbreviated. */
function formatCount(value: number): string {
  return (Number.isFinite(value) ? value : 0).toLocaleString();
}

/** Rejects an empty or duplicate scenario name before adding it to the card. */
export function scenarioNameError(card: UniverseCard, name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "scenario name is required";
  if (guidedTakenNames(card).includes(trimmed)) {
    return `scenario name "${trimmed}" is already used in this universe`;
  }
  return null;
}

/**
 * True when the payload plus the selected connection's configured output cap
 * fits the window. 0 means the connection leaves the cap to the provider, so
 * only a payload with no room at all is rejected.
 */
export function fitsGuidedContext(
  tokens: number,
  contextSize: number,
  outputCap = 0,
): boolean {
  if (contextSize <= 0) return true;
  if (outputCap > 0) return tokens + outputCap <= contextSize;
  return tokens < contextSize;
}

/** One guard label; the cap comes from the server, never a local reserve. */
export function guidedFitWarning(outputCap: number): string {
  if (outputCap > 0) {
    return `payload + ${formatCount(outputCap)} output exceeds the window`;
  }
  return "payload leaves no room for the provider-owned output cap in this window";
}
