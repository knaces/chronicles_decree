// Card regex rules (ui-collections-guided.md 6.7; Lit
// `settings/regex-rules-editor.ts` pure half). The card owns the rule set in its
// draft; this module owns ids, target sides, import-normalization, and the
// shared validation so the profile Regex page can import the same rules later.
// Pure: no React, no transport.

import type { RegexRule, RegexRuleSet, RegexTarget } from "../../../api/entities";
import { errorMessage } from "./payload";

/** The two ordered rule sections a card carries. */
export type RegexSide = "from_provider" | "to_provider";

/** One target checkbox (label plus its request/reply meaning). */
export interface RegexTargetOption {
  key: RegexTarget;
  label: string;
  meta: string;
}

/** Targets that rewrite generated messages before they are saved. */
export const FROM_TARGETS: RegexTargetOption[] = [
  { key: "to_user_response", label: "ToUserResponse", meta: "universe reply to the user" },
  { key: "to_party_response", label: "ToPartyResponse", meta: "universe reply to a party message" },
  { key: "to_party_generation", label: "ToPartyGeneration", meta: "party generated turn" },
];

/** Targets that patch the provider request; never stored on the card. */
export const TO_TARGETS: RegexTargetOption[] = [
  { key: "user_message", label: "UserMessage", meta: "request to the universe for a user message" },
  { key: "party_message", label: "PartyMessage", meta: "request to the universe for a party message" },
  {
    key: "party_generation_request",
    label: "PartyGenerationRequest",
    meta: "request for a party LLM turn",
  },
];

const FROM_VALUES = new Set(FROM_TARGETS.map((option) => option.key));
const TO_VALUES = new Set(TO_TARGETS.map((option) => option.key));

/** The four regex flags the editor offers; unknown saved flags still render. */
export const REGEX_FLAGS = [
  { key: "i", label: "i (ignore case)" },
  { key: "m", label: "m (multiline)" },
  { key: "s", label: "s (dotall)" },
  { key: "U", label: "U (ungreedy)" },
] as const;

/** Stable-ish id for a new rule (the server treats it as opaque). */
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
    rules.map((rule) => (rule.id ? rule : { ...rule, id: newRuleId([...ids, rule.name ?? ""]) }));
  return {
    from_provider: assign(set.from_provider ?? []),
    to_provider: assign(set.to_provider ?? []),
  };
}

/** One empty rule on the given side, enabled with a fresh id. */
export function blankRule(side: RegexSide, existing: string[] = []): RegexRule {
  return {
    id: newRuleId(existing),
    name: "",
    note: "",
    find: "",
    replace: "",
    targets: side === "from_provider" ? [FROM_TARGETS[0].key] : [TO_TARGETS[0].key],
    enabled: true,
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

function ruleLabel(rule: RegexRule, index: number): string {
  return rule.name?.trim() || rule.id || `rule ${index + 1}`;
}

/** Shared validation for profile and card rule sets; "" means valid. */
export function validateRegexRules(set: RegexRuleSet): string {
  const sides: {
    side: RegexSide;
    rules: RegexRule[];
    allowed: Set<RegexTarget>;
  }[] = [
    { side: "from_provider", rules: set.from_provider ?? [], allowed: FROM_VALUES },
    { side: "to_provider", rules: set.to_provider ?? [], allowed: TO_VALUES },
  ];
  for (const { side, rules, allowed } of sides) {
    for (const [index, rule] of rules.entries()) {
      const label = ruleLabel(rule, index);
      if (!rule.find?.trim()) return `${side} ${label}: find is required`;
      const targets = rule.targets ?? [];
      if (targets.length === 0) return `${side} ${label}: choose at least one target`;
      if (targets.some((target) => !allowed.has(target))) {
        return `${side} ${label}: target belongs to the other section`;
      }
      const older = rule.older_than ?? -1;
      if (older < -1) return `${side} ${label}: older_than must be -1 or greater`;
      if (side === "to_provider") {
        if (!rule.instruction && !rule.lore && !rule.scenario && !rule.history) {
          return `${side} ${label}: choose at least one block group`;
        }
        if (older !== -1 && !rule.history) {
          return `${side} ${label}: older_than requires the history group`;
        }
      } else {
        const begin = (rule.boundary_begin ?? "").trim();
        const end = (rule.boundary_end ?? "").trim();
        if (!!begin !== !!end) return `${side} ${label}: set both boundaries or neither`;
      }
      try {
        new RegExp(rule.find, (rule.flags ?? "").replace(/U/g, ""));
      } catch (error) {
        return `${side} ${label}: ${errorMessage(error)}`;
      }
    }
  }
  return "";
}
