// Regex row vocabulary (ui-collections-guided.md 6.4). Pure: no React, no store,
// no transport. The host selection is the plan's `rx:<side>:<id>` key, while the
// base list can only highlight a two-segment key (`parseSelectionKey`), so the
// list gets a projected key whose id is `<side>|<id>`. Both projections are pure
// and total, so the surface never hand-splits a string.

import type { RegexRule, RegexTarget } from "../../../api/entities";
import type { FilterChip } from "../../../collections/collection-list";
import type { CollectionSelection } from "../../../collections/selection";
import type { RegexSide } from "../../../collections/types";
import { REGEX_BLOCK_GROUPS, targetSideOf } from "./rules";

/** Title + meta + note excerpt: the fixed two-line row. */
export const REGEX_ROW_HEIGHT = 64;

/** The typed selection kind; the host key is `rx:<side>:<id>`. */
export const REGEX_KIND = "rx";

/** The create row's id inside one section. */
export const REGEX_NEW_ID = "new";

/** The list's sort modes; `name` is a view-only order. */
export type RegexSort = "order" | "name";

/** The sort menu. */
export const REGEX_SORTS: readonly { id: RegexSort; label: string }[] = [
  { id: "order", label: "Run order" },
  { id: "name", label: "Name" },
];

/** The rail and detail label of one section. */
export function sideLabel(side: RegexSide): string {
  return side === "from_provider" ? "From provider" : "To provider";
}

/** The host key `rx:<side>:<id>`; `new` is the section's create row. */
export function regexSelectionKey(side: RegexSide, id: string): string {
  return `${REGEX_KIND}:${side}:${id}`;
}

/** One parsed host key. */
export interface ParsedRegexSelection {
  side: RegexSide;
  id: string;
}

function asSide(value: string): RegexSide | null {
  return value === "from_provider" || value === "to_provider" ? value : null;
}

/** Splits a host key; rejects any other kind, side, or empty id. */
export function parseRegexSelection(selection: CollectionSelection): ParsedRegexSelection | null {
  if (selection === null) return null;
  const prefix = `${REGEX_KIND}:`;
  if (!selection.startsWith(prefix)) return null;
  const rest = selection.slice(prefix.length);
  const split = rest.indexOf(":");
  if (split <= 0) return null;
  const side = asSide(rest.slice(0, split));
  const id = rest.slice(split + 1);
  if (side === null || id === "") return null;
  return { side, id };
}

/** True only for one section's create row. */
export function isRegexNewSelection(selection: CollectionSelection): boolean {
  return parseRegexSelection(selection)?.id === REGEX_NEW_ID;
}

/** The list row id the base list uses: `<side>|<id>` (no extra colon). */
export function regexRowId(side: RegexSide, id: string): string {
  return `${side}|${id}`;
}

/** Splits a list row id back into its section and rule id. */
export function parseRegexRowId(rowId: string): ParsedRegexSelection | null {
  const split = rowId.indexOf("|");
  if (split <= 0) return null;
  const side = asSide(rowId.slice(0, split));
  const id = rowId.slice(split + 1);
  if (side === null || id === "") return null;
  return { side, id };
}

/** The base list's two-segment projection of the host key. */
export function regexListSelection(selection: CollectionSelection): CollectionSelection {
  const parsed = parseRegexSelection(selection);
  return parsed === null ? null : `${REGEX_KIND}:${regexRowId(parsed.side, parsed.id)}`;
}

/** A list key (`rx:<side>|<id>`) back to the host key. */
export function regexSelectionFromList(key: string): string | null {
  const prefix = `${REGEX_KIND}:`;
  if (!key.startsWith(prefix)) return null;
  const parsed = parseRegexRowId(key.slice(prefix.length));
  return parsed === null ? null : regexSelectionKey(parsed.side, parsed.id);
}

/** The section a rule belongs to, derived from its targets. */
export function ruleSideOf(rule: RegexRule, fallback: RegexSide): RegexSide {
  const first = (rule.targets ?? [])[0];
  if (first === undefined) return fallback;
  return targetSideOf(first) ?? fallback;
}

/** The to-provider block groups a rule carries, in the stored order. */
export function ruleBlockGroups(rule: RegexRule): string[] {
  const groups: string[] = [];
  for (const group of REGEX_BLOCK_GROUPS) {
    if (group.key === "instruction" && rule.instruction) groups.push(group.label);
    if (group.key === "lore" && rule.lore) groups.push(group.label);
    if (group.key === "scenario" && rule.scenario) groups.push(group.label);
    if (group.key === "history" && rule.history) groups.push(group.label);
  }
  return groups;
}

/** The row title: the name, else the id, else the section fallback. */
export function ruleTitle(rule: RegexRule, side: RegexSide): string {
  return rule.name?.trim() || rule.id || `${sideLabel(side)} rule`;
}

/** The note excerpt shown under the title; one line, at most 80 characters. */
export function ruleNoteExcerpt(rule: RegexRule): string | undefined {
  const note = (rule.note ?? "").trim().replace(/\s+/g, " ");
  if (note === "") return undefined;
  return note.length <= 80 ? note : `${note.slice(0, 79)}...`;
}

/** The row meta: the target count, the section risk, and block groups. */
export function ruleMeta(rule: RegexRule, side: RegexSide): string {
  const parts: string[] = [];
  const targets = rule.targets?.length ?? 0;
  parts.push(`${targets} ${targets === 1 ? "target" : "targets"}`);
  if (side === "from_provider") parts.push("destructive");
  else {
    const groups = ruleBlockGroups(rule);
    parts.push(groups.length === 0 ? "no block group" : groups.join(" + "));
  }
  const note = ruleNoteExcerpt(rule);
  if (note !== undefined) parts.push(note);
  return parts.join(" / ");
}

/** The row badges: the off marker and the dirty marker, never a false "on". */
export function ruleBadges(rule: RegexRule, dirty: boolean): string[] {
  const badges: string[] = [];
  if (rule.enabled === false) badges.push("off");
  if (dirty) badges.push("unsaved");
  return badges;
}

/** One rule's search match: name, note, find. */
export function ruleMatches(rule: RegexRule, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === "") return true;
  return [rule.name ?? "", rule.note ?? "", rule.find].some((value) =>
    value.toLowerCase().includes(needle),
  );
}

const ENABLED_PREFIX = "state:";
const TARGET_PREFIX = "target:";
const GROUP_PREFIX = "group:";

/** The filter chips: state, targets, and block groups, all id-namespaced. */
export function regexFilterChips(
  rules: readonly RegexRule[],
  side: RegexSide,
  active: readonly string[],
): FilterChip[] {
  const chip = (id: string, label: string, count: number): FilterChip => {
    const entry: FilterChip = { id, label, count };
    if (active.includes(id)) entry.active = true;
    return entry;
  };
  const enabled = rules.filter((rule) => rule.enabled !== false).length;
  const disabled = rules.length - enabled;
  const chips: FilterChip[] = [
    chip(`${ENABLED_PREFIX}on`, "Enabled", enabled),
    chip(`${ENABLED_PREFIX}off`, "Disabled", disabled),
  ];
  const targets = new Map<RegexTarget, number>();
  for (const rule of rules) {
    for (const target of rule.targets ?? []) {
      targets.set(target, (targets.get(target) ?? 0) + 1);
    }
  }
  for (const [target, count] of targets) {
    chips.push(chip(`${TARGET_PREFIX}${target}`, target, count));
  }
  if (side === "to_provider") {
    for (const group of REGEX_BLOCK_GROUPS) {
      const count = rules.filter((rule) => rule[group.key as keyof RegexRule] === true).length;
      if (count > 0) chips.push(chip(`${GROUP_PREFIX}${group.key}`, group.label, count));
    }
  }
  return chips;
}

/** Query, state, target, and group filters, all conjunctive. */
export function filterRegexRules(
  rules: readonly RegexRule[],
  query: string,
  active: readonly string[],
): RegexRule[] {
  const states = new Set(
    active.filter((id) => id.startsWith(ENABLED_PREFIX)).map((id) => id.slice(ENABLED_PREFIX.length)),
  );
  const targets = new Set(
    active
      .filter((id) => id.startsWith(TARGET_PREFIX))
      .map((id) => id.slice(TARGET_PREFIX.length)),
  );
  const groups = new Set(
    active.filter((id) => id.startsWith(GROUP_PREFIX)).map((id) => id.slice(GROUP_PREFIX.length)),
  );
  return rules.filter((rule) => {
    if (!ruleMatches(rule, query)) return false;
    if (states.size > 0) {
      const state = rule.enabled === false ? "off" : "on";
      if (!states.has(state)) return false;
    }
    if (targets.size > 0) {
      if (!(rule.targets ?? []).some((target) => targets.has(target))) return false;
    }
    if (groups.size > 0) {
      const has = REGEX_BLOCK_GROUPS.some(
        (group) => groups.has(group.key) && rule[group.key as keyof RegexRule] === true,
      );
      if (!has) return false;
    }
    return true;
  });
}

/** One sort, never mutating the input; `order` keeps the stored array order. */
export function sortRegexRules(
  rules: readonly RegexRule[],
  side: RegexSide,
  sort: RegexSort,
): RegexRule[] {
  if (sort === "order") return [...rules];
  return [...rules].sort((a, b) =>
    ruleTitle(a, side).localeCompare(ruleTitle(b, side)),
  );
}
