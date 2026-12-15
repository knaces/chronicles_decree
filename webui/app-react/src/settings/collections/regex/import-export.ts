// Regex import and export (ui-collections-guided.md 6.4, 8.1). Both are
// commands: a file is validated before it is written, and the write is the same
// single `PATCH /user` the editor uses. There is no server export route for
// profile rules, so the export is a client-side JSON download of the persisted
// set.

import type { RegexRule, RegexRuleSet } from "../../../api/entities";
import {
  allRuleIds,
  newRuleId,
  normalizeRuleSet,
  validateRegexRules,
  withRuleIds,
  writeRegexRuleSet,
} from "./rules";
import type { RegexRuleSetEntry } from "./rules";

/** The downloaded file name. */
export const REGEX_EXPORT_FILE = "regex-rules.json";

/** Replace the whole set, or append the imported rules to it. */
export type RegexImportMode = "replace" | "merge";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The persisted set as one pretty JSON object with both sections. */
export function regexExportJson(set: RegexRuleSet): string {
  return JSON.stringify(
    {
      from_provider: set.from_provider ?? [],
      to_provider: set.to_provider ?? [],
    },
    null,
    2,
  );
}

/**
 * Parses one import file: an object with `from_provider`/`to_provider` arrays, or
 * a bare array treated as from-provider rules. The set must pass the editor's own
 * validation, so a file can never write a rule the form would refuse.
 */
export function parseRegexImport(text: string): RegexRuleSet {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new Error("That file is not valid JSON.");
  }
  const source = Array.isArray(parsed) ? { from_provider: parsed } : parsed;
  if (!isRecord(source)) throw new Error("That file is not a regex rule set.");
  const from = source.from_provider;
  const to = source.to_provider;
  if (from !== undefined && !Array.isArray(from)) {
    throw new Error("from_provider must be an array of rules.");
  }
  if (to !== undefined && !Array.isArray(to)) {
    throw new Error("to_provider must be an array of rules.");
  }
  const raw: RegexRuleSet = normalizeRuleSet({ from_provider: from, to_provider: to });
  for (const rule of [...(raw.from_provider ?? []), ...(raw.to_provider ?? [])]) {
    if (!isRecord(rule) || typeof rule.find !== "string") {
      throw new Error("Every imported rule needs a find pattern.");
    }
  }
  const set = withRuleIds(raw);
  const invalid = validateRegexRules(set);
  if (invalid !== "") throw new Error(invalid);
  return set;
}

function uniqueId(existing: readonly string[]): string {
  return newRuleId([...existing]);
}

/** The next set for one import: replace, or append with ids made unique. */
export function mergeRegexRuleSets(
  base: RegexRuleSet,
  incoming: RegexRuleSet,
  mode: RegexImportMode,
): RegexRuleSet {
  const normalized = withRuleIds(incoming);
  if (mode === "replace") return normalized;
  const ids = allRuleIds(base);
  const add = (rules: RegexRule[], taken: string[]): RegexRule[] => {
    const appended: RegexRule[] = [];
    for (const rule of rules) {
      const id = rule.id === undefined || taken.includes(rule.id) ? uniqueId(taken) : rule.id;
      taken.push(id);
      appended.push({ ...rule, id });
    }
    return appended;
  };
  const fromIds = [...ids];
  const from = add(normalized.from_provider ?? [], fromIds);
  const to = add(normalized.to_provider ?? [], fromIds);
  return {
    from_provider: [...(base.from_provider ?? []), ...from],
    to_provider: [...(base.to_provider ?? []), ...to],
  };
}

/** Writes one imported set through the command writer (one PATCH). */
export function importRegexRules(
  surfaceId: string,
  text: string,
  mode: RegexImportMode,
): Promise<RegexRuleSetEntry | null> {
  const incoming = parseRegexImport(text);
  return writeRegexRuleSet(surfaceId, (current) => mergeRegexRuleSets(current, incoming, mode));
}

/** Hands one text file to the browser; guarded where the DOM cannot make a URL. */
export function downloadRegexText(filename: string, text: string): void {
  if (typeof document === "undefined" || typeof URL.createObjectURL !== "function") return;
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/** One export command: the persisted set as JSON, named once. */
export function exportRegexRules(set: RegexRuleSet): void {
  downloadRegexText(REGEX_EXPORT_FILE, regexExportJson(set));
}
