// The Regex channel (ui-remaining-surfaces.md 13 P5.5 D-5a-8, contract row 14).
// Chat regex has no route of its own: the effective rules are the card's
// (`GET /universes/{universe}` `regex`) followed by the profile's
// (`GET /user` `config.regex`), and this chat owns only the disable list
// (`session.regex_disabled`). Rule editing stays in Settings - Regex (profile)
// and the universe editor (card); toggling here never changes a stored rule.
//
// Value = `{disabled: string[]}` -- the whole array, never a delta. Enabled is
// `!id || !disabled.includes(id)`, so a rule without an id cannot be toggled and
// the tab shows the "save the rule to assign an id" badge instead (D-5a-8).
//
// Save is the shell's one Save: `{regex_disabled: [...disabled]}` through
// `PATCH /chats/{id}`, then the session row is invalidated (C-13). Every toggle
// is a draft edit, so the legacy immediate PATCH is retired (D-166).

import type { QueryClient } from "@tanstack/react-query";
import type { RegexRule, RegexRuleSet } from "../../../api/entities";
import type { DraftChannel } from "../../../editor/draft-controller";
import { invalidateChatSettings, patchChatSettings } from "../../../chat/data/chat-settings";
import { getChatQueryClient } from "../../../chat/data/query-client";
import { loadChatSettingsSession } from "../chat-settings-queries";
import { asRecord } from "./sparse";

/** The one channel id of this tab (`regex.<path>` is a form path). */
export const REGEX_CHANNEL = "regex";

export type RegexSide = "from_provider" | "to_provider";

export type RegexSource = "card" | "profile";

export interface RegexRow {
  side: RegexSide;
  source: RegexSource;
  rule: RegexRule;
}

export interface RegexSideInfo {
  id: RegexSide;
  /** What the side does to the saved turn (the legacy group badge). */
  effect: string;
  /** `from_provider` rewrites the saved message; the tab marks it. */
  destructive: boolean;
}

/** Render order: both `from_provider` rules, then both `to_provider` rules. */
export const REGEX_SIDES: readonly RegexSideInfo[] = [
  { id: "from_provider", effect: "rewrites the saved message", destructive: true },
  { id: "to_provider", effect: "request patching", destructive: false },
];

function ruleList(value: unknown): RegexRule[] {
  if (!Array.isArray(value)) return [];
  const rules: RegexRule[] = [];
  for (const entry of value) {
    if (asRecord(entry) !== null) rules.push(entry as RegexRule);
  }
  return rules;
}

/** One stored rule set, normalized so a junk side reads as no rules. */
export function regexSetFrom(raw: unknown): RegexRuleSet {
  const source = asRecord(raw);
  return {
    from_provider: ruleList(source?.from_provider),
    to_provider: ruleList(source?.to_provider),
  };
}

/** `user.config.regex`: the profile layer of the effective rule list. */
export function profileRegexSet(user: unknown): RegexRuleSet {
  const config = asRecord(asRecord(user)?.config);
  return regexSetFrom(config?.regex);
}

/**
 * The effective rows, merged card first then profile, grouped by side. The
 * source badge is what tells the two layers apart once they are merged.
 */
export function regexRows(card: RegexRuleSet, profile: RegexRuleSet): RegexRow[] {
  const rows: RegexRow[] = [];
  for (const side of REGEX_SIDES) {
    for (const rule of card[side.id] ?? []) rows.push({ side: side.id, source: "card", rule });
    for (const rule of profile[side.id] ?? []) {
      rows.push({ side: side.id, source: "profile", rule });
    }
  }
  return rows;
}

/** The chat's disable list: unique ids, in the stored order. */
export interface RegexValue {
  disabled: string[];
}

export function regexValueFrom(session: unknown): RegexValue {
  const row = asRecord(session);
  const raw = row?.regex_disabled;
  const disabled: string[] = [];
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (typeof entry === "string" && entry !== "" && !disabled.includes(entry)) {
        disabled.push(entry);
      }
    }
  }
  return { disabled };
}

/** Enabled for this chat: an id-less rule cannot be disabled (and cannot toggle). */
export function ruleEnabled(disabled: readonly string[], id: string | undefined): boolean {
  return id === undefined || id === "" || !disabled.includes(id);
}

/** One toggle as a draft edit: the whole array is rebuilt, never a delta. */
export function toggleRule(
  value: RegexValue,
  id: string,
  enabled: boolean,
): RegexValue {
  const next = new Set(value.disabled);
  if (enabled) next.delete(id);
  else next.add(id);
  return { disabled: [...next] };
}

/** One Regex channel per chat; the read shares the session key the chat caches. */
export function regexChannel(
  chatId: number,
  options: { client?: QueryClient } = {},
): DraftChannel<RegexValue> {
  const client = options.client ?? getChatQueryClient();

  return {
    id: REGEX_CHANNEL,
    async load() {
      return { value: regexValueFrom(await loadChatSettingsSession(chatId)), token: "" };
    },
    async writer(next) {
      // The disable list is the only chat-scope regex field on the wire.
      await patchChatSettings(chatId, { regex_disabled: [...next.disabled] });
      await invalidateChatSettings(client, chatId);
      return { value: { disabled: [...next.disabled] }, token: "" };
    },
  };
}
