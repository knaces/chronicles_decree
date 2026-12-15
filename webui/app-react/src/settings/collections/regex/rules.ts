// The regex rule model (ui-collections-guided.md 6.4, 7.2). Ported verbatim
// from `webui/app/src/components/settings/regex-rules-editor.ts`: `newRuleId`,
// `withRuleIds`, `flipTarget`, the section target lists, the two-copy behaviour
// (including the exact field deletions), and the validation messages. The only
// copy change is the cross-section target error, which uses the plan's sentence.
//
// One rule per draft: the channel value is `{ side, rule }` and the writer merges
// that rule into the freshly loaded set, then sends one `PATCH /user` carrying
// both sections and the profile `updated_at` token. The loaded set is cached per
// surface because the channel factory is render-pure while a rule id is assigned
// exactly once (the list's row id and the channel's load must agree).

import type { RegexRule, RegexRuleSet, RegexTarget } from "../../../api/entities";
import { regexPatchBody } from "../../../api/entities";
import type { RegexSide } from "../../../collections/types";
import type { DraftChannel } from "../../../editor/draft-controller";
import { getChannelState, opaqueToken, setChannelState } from "../../../editor/draft-store";
import type { DraftToken } from "../../../editor/draft-store";
import { patchProfile, readProfile } from "../../channels/profile-config";

/** One target option; the copy is the Lit editor's. */
export interface RegexTargetOption {
  key: RegexTarget;
  label: string;
  meta: string;
}

/** Targets on the from-provider side: the generator's own output. */
export const FROM_TARGETS: readonly RegexTargetOption[] = [
  { key: "to_user_response", label: "ToUserResponse", meta: "universe reply to the user" },
  { key: "to_party_response", label: "ToPartyResponse", meta: "universe reply to a party message" },
  { key: "to_party_generation", label: "ToPartyGeneration", meta: "party generated turn" },
];

/** Targets on the to-provider side: the request being assembled. */
export const TO_TARGETS: readonly RegexTargetOption[] = [
  { key: "user_message", label: "UserMessage", meta: "request to the universe for a user message" },
  { key: "party_message", label: "PartyMessage", meta: "request to the universe for a party message" },
  {
    key: "party_generation_request",
    label: "PartyGenerationRequest",
    meta: "request for a party LLM turn",
  },
];

const FROM_VALUES = new Set<RegexTarget>(FROM_TARGETS.map((option) => option.key));
const TO_VALUES = new Set<RegexTarget>(TO_TARGETS.map((option) => option.key));

/** The multi-select flags; an unknown saved flag still renders in the field. */
export const REGEX_FLAGS: readonly { key: string; label: string; meta: string }[] = [
  { key: "i", label: "i", meta: "ignore case" },
  { key: "m", label: "m", meta: "multiline" },
  { key: "s", label: "s", meta: "dot matches newline" },
  { key: "U", label: "U", meta: "ungreedy" },
];

/** The four to-provider block groups, in the stored order. */
export const REGEX_BLOCK_GROUPS: readonly { key: string; label: string }[] = [
  { key: "instruction", label: "instruction" },
  { key: "lore", label: "lore" },
  { key: "scenario", label: "scenario" },
  { key: "history", label: "history" },
];

/** The two sections, in rail order. */
export const REGEX_SIDES: readonly RegexSide[] = ["from_provider", "to_provider"];

/** A section's own target list. */
export function targetOptionsFor(side: RegexSide): readonly RegexTargetOption[] {
  return side === "from_provider" ? FROM_TARGETS : TO_TARGETS;
}

/** The target's section, or null for a value outside both lists. */
export function targetSideOf(target: RegexTarget): RegexSide | null {
  if (FROM_VALUES.has(target)) return "from_provider";
  if (TO_VALUES.has(target)) return "to_provider";
  return null;
}

/** A stable-ish id for a new rule (the server treats it as opaque). */
export function newRuleId(existing: string[] = []): string {
  const used = new Set(existing);
  for (;;) {
    const id = `rx_${Math.random().toString(36).slice(2, 10)}`;
    if (!used.has(id)) return id;
  }
}

/** Ensures every rule has an id (per-chat overrides need one). */
export function withRuleIds(set: RegexRuleSet): RegexRuleSet {
  const all = [...(set.from_provider ?? []), ...(set.to_provider ?? [])];
  const ids = all.map((rule) => rule.id).filter((id): id is string => !!id);
  const assign = (rules: RegexRule[]): RegexRule[] =>
    rules.map((rule) =>
      rule.id ? rule : { ...rule, id: newRuleId([...ids, rule.name ?? ""]) },
    );
  return {
    from_provider: assign(set.from_provider ?? []),
    to_provider: assign(set.to_provider ?? []),
  };
}

/** Maps a target to its analogous target on the other side. */
export function flipTarget(target: RegexTarget): RegexTarget {
  switch (target) {
    case "to_user_response":
      return "user_message";
    case "to_party_response":
      return "party_message";
    case "to_party_generation":
      return "party_generation_request";
    case "user_message":
      return "to_user_response";
    case "party_message":
      return "to_party_response";
    case "party_generation_request":
      return "to_party_generation";
  }
}

/** Normalizes `user.config.regex` into the two-section shape. */
export function normalizeRuleSet(raw: unknown): RegexRuleSet {
  const value = (raw ?? {}) as RegexRuleSet;
  return {
    to_provider: Array.isArray(value.to_provider) ? value.to_provider : [],
    from_provider: Array.isArray(value.from_provider) ? value.from_provider : [],
  };
}

/** Every id in a set; the generator's collision input. */
export function allRuleIds(set: RegexRuleSet): string[] {
  return [...(set.from_provider ?? []), ...(set.to_provider ?? [])]
    .map((rule) => rule.id)
    .filter((id): id is string => !!id);
}

function ruleLabel(rule: RegexRule, index: number): string {
  return rule.name?.trim() || rule.id || `rule ${index + 1}`;
}

/** One field-level problem, shared by the set validator and the draft channel. */
export interface RegexRuleIssue {
  field: string;
  message: string;
}

/** The first problem in one rule, or null; the messages are the Lit copy. */
export function ruleIssue(side: RegexSide, rule: RegexRule): RegexRuleIssue | null {
  if (!rule.find?.trim()) return { field: "find", message: "find is required" };
  const targets = rule.targets ?? [];
  if (targets.length === 0) {
    return { field: "targets", message: "choose at least one target" };
  }
  const allowed = side === "from_provider" ? FROM_VALUES : TO_VALUES;
  if (targets.some((target) => !allowed.has(target))) {
    return {
      field: "targets",
      message:
        "A rule's targets must all be on one side. Copy the rule to the other section instead.",
    };
  }
  const older = rule.older_than ?? -1;
  if (older < -1) {
    return { field: "older_than", message: "older_than must be -1 or greater" };
  }
  if (side === "to_provider") {
    if (!rule.instruction && !rule.lore && !rule.scenario && !rule.history) {
      return { field: "groups", message: "choose at least one block group" };
    }
    if (older !== -1 && !rule.history) {
      return { field: "groups", message: "older_than requires the history group" };
    }
  } else {
    const begin = (rule.boundary_begin ?? "").trim();
    const end = (rule.boundary_end ?? "").trim();
    if (!!begin !== !!end) {
      return { field: "boundaries", message: "set both boundaries or neither" };
    }
  }
  try {
    // U is a Go-only flag; JS just needs a compilable pattern.
    new RegExp(rule.find, (rule.flags ?? "").replace(/U/g, ""));
  } catch (error) {
    return {
      field: "find",
      message: error instanceof Error ? error.message : "the pattern does not compile",
    };
  }
  return null;
}

/** Shared validation for profile and universe rule sets; `""` means valid. */
export function validateRegexRules(set: RegexRuleSet): string {
  const sides: { side: RegexSide; rules: RegexRule[] }[] = [
    { side: "from_provider", rules: set.from_provider ?? [] },
    { side: "to_provider", rules: set.to_provider ?? [] },
  ];
  for (const { side, rules } of sides) {
    for (const [index, rule] of rules.entries()) {
      const issue = ruleIssue(side, rule);
      if (issue) return `${side} ${ruleLabel(rule, index)}: ${issue.message}`;
    }
  }
  return "";
}

/** One draft's field errors, keyed by `rule.<field>` under the channel id. */
export function validateRuleValue(value: unknown): Record<string, string> | null {
  const draft = value as RegexRuleValue | undefined;
  if (draft === undefined) return { "": "The rule did not load." };
  const issue = ruleIssue(draft.side, draft.rule);
  return issue === null ? null : { [`rule.${issue.field}`]: issue.message };
}

/** The one rule-shaped draft value: its section and its editable rule. */
export interface RegexRuleValue {
  side: RegexSide;
  rule: RegexRule;
}

/** The blank rule a New row starts from; the Lit `add` shape exactly. */
export function blankRule(side: RegexSide, existing: readonly string[]): RegexRule {
  return {
    id: newRuleId([...existing]),
    name: "",
    note: "",
    targets: [side === "from_provider" ? "to_user_response" : "user_message"],
    find: "",
    replace: "",
    command: "",
    flags: "",
    capture_once: false,
    ...(side === "from_provider"
      ? { boundary_begin: "", boundary_end: "" }
      : { instruction: true, lore: false, scenario: false, history: false, older_than: -1 }),
    enabled: true,
  };
}

/** One loaded set plus its profile token and the pre-id raw arrays. */
export interface RegexRuleSetEntry {
  raw: RegexRuleSet;
  set: RegexRuleSet;
  token: DraftToken;
}

const cached = new Map<string, RegexRuleSetEntry>();

/** Remembers the set a surface loaded, so a row id survives every render. */
export function cacheRegexRuleSet(surfaceId: string, entry: RegexRuleSetEntry): void {
  cached.set(surfaceId, entry);
}

/** The surface's loaded set, or undefined before its first load. */
export function cachedRegexRuleSet(surfaceId: string): RegexRuleSetEntry | undefined {
  return cached.get(surfaceId);
}

/** Drops one surface's cached set (tests and owner teardown). */
export function clearRegexRuleSetCache(surfaceId?: string): void {
  if (surfaceId === undefined) cached.clear();
  else cached.delete(surfaceId);
}

/** `GET /user`, normalized, ids assigned once, token captured; caches it. */
export async function loadRegexRuleSet(surfaceId: string): Promise<RegexRuleSetEntry> {
  const profile = await readProfile();
  const raw = normalizeRuleSet(profile.config?.regex);
  const entry: RegexRuleSetEntry = {
    raw,
    set: withRuleIds(raw),
    token: opaqueToken(profile.updated_at),
  };
  cacheRegexRuleSet(surfaceId, entry);
  return entry;
}

/**
 * The index of the draft rule in a freshly loaded set. An id match is the normal
 * path; a rule the server stored without an id is matched to the id-less row of
 * the same name, because its id was assigned client-side on load.
 */
export function locateRule(
  rules: readonly RegexRule[],
  rawRules: readonly RegexRule[],
  rule: RegexRule,
): number {
  const byId = rules.findIndex((candidate) => candidate.id && candidate.id === rule.id);
  if (byId >= 0) return byId;
  return rawRules.findIndex(
    (candidate) => candidate.id === undefined && candidate.name === rule.name,
  );
}

/** `${surfaceId}#rx:<side>:<id>`; one channel per selected rule. */
export function regexChannelId(surfaceId: string, side: RegexSide, id: string): string {
  return `${surfaceId}#rx:${side}:${id}`;
}

/**
 * The set a channel loads from. The surface loads it too; whichever runs first
 * caches it, so a preselected row never races the list's own read.
 */
async function entryFor(surfaceId: string): Promise<RegexRuleSetEntry> {
  return cachedRegexRuleSet(surfaceId) ?? loadRegexRuleSet(surfaceId);
}

function soundRuleCopy(value: RegexRuleValue): RegexRuleValue {
  const rule = value.rule;
  return {
    side: value.side,
    rule: {
      ...rule,
      targets: [...(rule.targets ?? [])],
    },
  };
}

/** The channels of one rule selection: the editor, the create row, or none. */
export function regexChannels(
  surfaceId: string,
  side: RegexSide,
  id: string,
  newId = false,
): DraftChannel<unknown>[] {
  const channelId = regexChannelId(surfaceId, side, id);
  if (newId) {
    return [
      {
        id: channelId,
        async load() {
          const entry = await entryFor(surfaceId);
          return {
            value: { side, rule: blankRule(side, allRuleIds(entry.set)) },
            token: entry.token,
          };
        },
        async writer(next: RegexRuleValue, token: DraftToken) {
          const written = await writeRuleValue(surfaceId, next, token, true);
          return written;
        },
        validate: validateRuleValue,
      },
    ];
  }
  return [
    {
      id: channelId,
      async load() {
        const entry = await entryFor(surfaceId);
        const rule = (entry.set[side] ?? []).find((candidate) => candidate.id === id);
        if (!rule) throw new Error("This regex rule no longer exists.");
        return { value: soundRuleCopy({ side, rule }), token: entry.token };
      },
      async writer(next: RegexRuleValue, token: DraftToken) {
        return writeRuleValue(surfaceId, next, token, false);
      },
      validate: validateRuleValue,
    },
  ];
}

/** One rule write: merge into the fresh set, one PATCH with both sections. */
async function writeRuleValue(
  surfaceId: string,
  value: RegexRuleValue,
  token: DraftToken,
  creating: boolean,
): Promise<{ value: RegexRuleValue; token: DraftToken }> {
  const profile = await readProfile();
  const raw = normalizeRuleSet(profile.config?.regex);
  const latest = withRuleIds(raw);
  const rawRules = raw[value.side] ?? [];
  const rules = latest[value.side] ?? [];
  const current = value.rule;
  let merged: RegexRule[];
  let placed: RegexRule;
  if (creating) {
    if (current.id !== undefined && rules.some((rule) => rule.id === current.id)) {
      throw new Error("A rule with this id already exists.");
    }
    merged = [...rules, current];
    placed = current;
  } else {
    const index = locateRule(rules, rawRules, current);
    if (index < 0) {
      throw new Error(
        "This regex rule no longer exists. It was not re-created; reload the list and try again.",
      );
    }
    const existing = rules[index];
    placed = { ...current, id: current.id ?? existing?.id };
    merged = rules.map((rule, position) => (position === index ? placed : rule));
  }
  const nextSet: RegexRuleSet = {
    from_provider: value.side === "from_provider" ? merged : (latest.from_provider ?? []),
    to_provider: value.side === "to_provider" ? merged : (latest.to_provider ?? []),
  };
  const saved = await patchProfile(regexPatchBody(nextSet, token));
  const savedRaw = normalizeRuleSet(saved.config?.regex);
  cacheRegexRuleSet(surfaceId, {
    raw: savedRaw,
    set: withRuleIds(savedRaw),
    token: opaqueToken(saved.updated_at),
  });
  return {
    value: soundRuleCopy({ side: value.side, rule: placed }),
    token: opaqueToken(saved.updated_at),
  };
}

/** One command write: read, mutate, one PATCH, cache the echo. */
export async function writeRegexRuleSet(
  surfaceId: string,
  mutate: (set: RegexRuleSet) => RegexRuleSet | null,
): Promise<RegexRuleSetEntry | null> {
  const profile = await readProfile();
  const raw = normalizeRuleSet(profile.config?.regex);
  const current = withRuleIds(raw);
  const next = mutate(current);
  if (next === null) return null;
  const saved = await patchProfile(
    regexPatchBody(
      {
        from_provider: next.from_provider ?? [],
        to_provider: next.to_provider ?? [],
      },
      opaqueToken(profile.updated_at),
    ),
  );
  const savedRaw = normalizeRuleSet(saved.config?.regex);
  const entry: RegexRuleSetEntry = {
    raw: savedRaw,
    set: withRuleIds(savedRaw),
    token: opaqueToken(saved.updated_at),
  };
  cacheRegexRuleSet(surfaceId, entry);
  return entry;
}

/**
 * Plan 7.1 token adoption: a command that wrote the set hands the reloaded
 * profile token to the open channel, so the next Save cannot 409 against the
 * command's own write. Values and the form baseline do not move.
 */
export function adoptRegexToken(
  surfaceId: string,
  channelId: string,
  token: DraftToken,
): void {
  const state = getChannelState(surfaceId, channelId);
  if (!state) return;
  setChannelState(surfaceId, channelId, { ...state, token: opaqueToken(token) });
}

/** One bulk action over the selected rules; the caller writes it once. */
export type RegexBulkAction = "enable" | "disable" | "delete";

/** A rule reference in a bulk selection. */
export interface RegexRuleRef {
  side: RegexSide;
  id: string;
}

function bulkRules(
  rules: RegexRule[],
  ids: ReadonlySet<string>,
  action: RegexBulkAction,
): RegexRule[] {
  if (ids.size === 0) return rules;
  if (action === "delete") {
    return rules.filter((rule) => rule.id === undefined || !ids.has(rule.id));
  }
  return rules.map((rule) =>
    rule.id !== undefined && ids.has(rule.id) ? { ...rule, enabled: action === "enable" } : rule,
  );
}

/** The next set after one bulk action; both sections are always returned. */
export function applyBulkRuleAction(
  set: RegexRuleSet,
  action: RegexBulkAction,
  refs: readonly RegexRuleRef[],
): RegexRuleSet {
  const from = new Set(refs.filter((ref) => ref.side === "from_provider").map((ref) => ref.id));
  const to = new Set(refs.filter((ref) => ref.side === "to_provider").map((ref) => ref.id));
  return {
    from_provider: bulkRules(set.from_provider ?? [], from, action),
    to_provider: bulkRules(set.to_provider ?? [], to, action),
  };
}

/** The next set after one up/down move, or null when the rule is at that end. */
export function moveRule(
  set: RegexRuleSet,
  side: RegexSide,
  id: string,
  delta: number,
): RegexRuleSet | null {
  const rules = [...(set[side] ?? [])];
  const index = rules.findIndex((rule) => rule.id === id);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= rules.length) return null;
  const swap = rules[index];
  const moved = rules[target];
  if (swap === undefined || moved === undefined) return null;
  rules[index] = moved;
  rules[target] = swap;
  return { ...set, [side]: rules };
}

/** A unique copy name inside one section; the Lit `copyRule` spelling. */
function copyName(rules: readonly RegexRule[], source: RegexRule): string {
  const names = new Set(rules.map((rule) => rule.name));
  let name = `${source.name || "rule"} COPY`;
  for (let index = 2; names.has(name); index += 1) name = `${source.name || "rule"} COPY ${index}`;
  return name;
}

/** One duplicate placed after its source; returns the copied rule's key. */
export function duplicateRule(
  set: RegexRuleSet,
  side: RegexSide,
  id: string,
): { set: RegexRuleSet; side: RegexSide; id: string } | null {
  const rules = [...(set[side] ?? [])];
  const index = rules.findIndex((rule) => rule.id === id);
  const source = rules[index];
  if (index < 0 || source === undefined) return null;
  const copy: RegexRule = {
    ...source,
    id: newRuleId(allRuleIds(set)),
    name: copyName(rules, source),
    targets: [...(source.targets ?? [])],
  };
  rules.splice(index + 1, 0, copy);
  return { set: { ...set, [side]: rules }, side, id: copy.id ?? "" };
}

/**
 * One cross-section copy: same name suffix, flipped targets, and the exact
 * field deletions of the Lit `copyToOther` path.
 */
export function copyRuleToOtherSide(
  set: RegexRuleSet,
  side: RegexSide,
  id: string,
): { set: RegexRuleSet; side: RegexSide; id: string } | null {
  const source = (set[side] ?? []).find((rule) => rule.id === id);
  if (!source) return null;
  const other: RegexSide = side === "from_provider" ? "to_provider" : "from_provider";
  const suffix = other === "from_provider" ? "(from provider)" : "(to provider)";
  const copy: RegexRule = {
    ...source,
    id: newRuleId(allRuleIds(set)),
    name: `${source.name || "rule"} ${suffix}`,
    targets: (source.targets ?? []).map(flipTarget),
  };
  // Fields the other side cannot use.
  if (other === "to_provider") {
    delete copy.boundary_begin;
    delete copy.boundary_end;
    copy.instruction = true;
    copy.lore = false;
    copy.scenario = false;
    copy.history = false;
    copy.older_than = -1;
  } else {
    delete copy.instruction;
    delete copy.lore;
    delete copy.scenario;
    delete copy.history;
    delete copy.older_than;
  }
  return {
    set: { ...set, [other]: [...(set[other] ?? []), copy] },
    side: other,
    id: copy.id ?? "",
  };
}

/** The next selection after deleting one rule: the next row, else the previous. */
export function nextRuleSelection(
  set: RegexRuleSet,
  side: RegexSide,
  deletedId: string,
): string | null {
  const rules = set[side] ?? [];
  const index = rules.findIndex((rule) => rule.id === deletedId);
  if (index < 0) return null;
  const sibling = rules[index + 1] ?? rules[index - 1];
  return sibling?.id === undefined ? null : `rx:${side}:${sibling.id}`;
}
