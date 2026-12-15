// The History channel (ui-remaining-surfaces.md 13 P5.5 D-5a-6, contract row
// 13). Value = the chat's history override keys only (`session.history_overrides`);
// every field shows the profile layer (`session.history_inherited`) as its
// inherited hint. Inheritance is an explicit reset that names the key in
// `clear`, because an empty `default_filter` is not a value the server accepts
// and a blank number is not a zero (C-8).
//
// Five bounded fields, ported from `override-domains.ts` `HISTORY_GROUPS`; the
// bounds are the server's own (`history_settings.go` build validation) and are
// enforced here first so a rejected write never leaves the draft.
//
// Save sends `{history: {...values, clear}}`. History is the one tab whose
// payload the stream renders (the pull window and the inline image rows), so a
// successful save invalidates turns and images as well as the session row.

import type { QueryClient } from "@tanstack/react-query";
import type { DraftChannel } from "../../../editor/draft-controller";
import { invalidateChatSettings, patchChatSettings } from "../../../chat/data/chat-settings";
import { getChatQueryClient } from "../../../chat/data/query-client";
import { loadChatSettingsSession } from "../chat-settings-queries";
import { asRecord, sparseFrom, sparsePayload } from "./sparse";
import type { SparseValue } from "./sparse";

/** The one channel id of this tab (`history.values.<key>` is a form path). */
export const HISTORY_CHANNEL = "history";

export type HistoryKey =
  | "main_turns"
  | "older_turns"
  | "main_images"
  | "older_images"
  | "default_filter";

/** The five override keys, in the tab's field order. */
export const HISTORY_KEYS: readonly HistoryKey[] = [
  "main_turns",
  "older_turns",
  "main_images",
  "older_images",
  "default_filter",
];

/** The server's filter vocabulary (`history_settings.go` `validHistoryFilter`). */
export const HISTORY_FILTER_OPTIONS = [
  { value: "all", label: "all" },
  { value: "user", label: "user turns" },
  { value: "assistant", label: "assistant turns" },
  { value: "party", label: "party origin" },
  { value: "universe", label: "universe origin" },
] as const;

export type HistorySection = "main" | "browser";

export interface HistoryField {
  key: HistoryKey;
  label: string;
  help: string;
  section: HistorySection;
  control: "number" | "select";
  min?: number;
  max?: number;
  step?: number;
  options?: readonly { value: string; label: string }[];
}

/** The one field table (`override-domains.ts` `HISTORY_GROUPS`). */
export const HISTORY_FIELDS: readonly HistoryField[] = [
  {
    key: "main_turns",
    label: "newest turns",
    help: "Turns pulled into the live chat scroller (50-500). The newest window is always unfiltered.",
    section: "main",
    control: "number",
    min: 50,
    max: 500,
    step: 10,
  },
  {
    key: "main_images",
    label: "newest images",
    help: "Image rows pulled into the live chat (10-200).",
    section: "main",
    control: "number",
    min: 10,
    max: 200,
    step: 10,
  },
  {
    key: "older_turns",
    label: "pull amount (turns)",
    help: "Turns per page in the history browser (25-500). Older history never auto-loads into the live chat.",
    section: "browser",
    control: "number",
    min: 25,
    max: 500,
    step: 10,
  },
  {
    key: "older_images",
    label: "pull amount (images)",
    help: "Image rows per page in the history browser (10-200).",
    section: "browser",
    control: "number",
    min: 10,
    max: 200,
    step: 10,
  },
  {
    key: "default_filter",
    label: "default filter",
    help: "Initial filter applied when the history browser opens.",
    section: "browser",
    control: "select",
    options: HISTORY_FILTER_OPTIONS,
  },
];

/** Group headings in render order. */
export const HISTORY_SECTIONS: readonly { id: HistorySection; title: string }[] = [
  { id: "main", title: "Main chat pull" },
  { id: "browser", title: "History browser pull" },
];

/** The chat override layer, restricted to the fields this tab owns. */
export function historyOverrides(session: unknown): Record<string, unknown> | null {
  const row = asRecord(session);
  return row === null ? null : asRecord(row.history_overrides);
}

/** The pre-chat history layer (`image`-style named fallback for an older row). */
export function historyInherited(session: unknown): Record<string, unknown> {
  const row = asRecord(session);
  if (row === null) return {};
  return asRecord(row.history_inherited) ?? asRecord(row.history) ?? {};
}

/** The sparse value the History channel loads. */
export function historyValueFrom(session: unknown): SparseValue {
  return sparseFrom(historyOverrides(session), HISTORY_KEYS);
}

/** The PATCH block, or `null` when the draft holds nothing to send. */
export function historyPatch(value: SparseValue): Record<string, unknown> | null {
  return sparsePayload(value);
}

function wholeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && Number.isInteger(value);
}

/**
 * The server's bounds, checked before the write. A value outside `min..max` is
 * rejected (never clamped into a different number than the user typed), and the
 * input carries the same `min`/`max` so the control cannot offer it.
 */
export function validateHistory(value: unknown): Record<string, string> | null {
  const next = asRecord(value);
  const values = next === null ? null : asRecord(next.values);
  if (values === null) return null;
  const errors: Record<string, string> = {};
  for (const field of HISTORY_FIELDS) {
    const raw = values[field.key];
    if (raw === undefined) continue;
    if (field.control === "select") {
      const options = field.options ?? [];
      if (typeof raw !== "string" || !options.some((option) => option.value === raw)) {
        errors[field.key] = "Choose one of the listed filters.";
      }
      continue;
    }
    const min = field.min ?? 0;
    const max = field.max ?? Number.POSITIVE_INFINITY;
    if (!wholeNumber(raw)) {
      errors[field.key] = "Use a whole number.";
      continue;
    }
    if (raw < min || raw > max) {
      errors[field.key] = `Use ${min} to ${max}.`;
    }
  }
  return Object.keys(errors).length > 0 ? errors : null;
}

/** One History channel per chat; the read shares the session key the chat page caches. */
export function historyChannel(
  chatId: number,
  options: { client?: QueryClient } = {},
): DraftChannel<SparseValue> {
  const client = options.client ?? getChatQueryClient();

  return {
    id: HISTORY_CHANNEL,
    async load() {
      return { value: historyValueFrom(await loadChatSettingsSession(chatId)), token: "" };
    },
    async writer(next) {
      const history = historyPatch(next);
      if (history !== null) {
        await patchChatSettings(chatId, { history });
        // The pull window and the inline image rows read this payload.
        await invalidateChatSettings(client, chatId, { turns: true, images: true });
      }
      return { value: { values: { ...next.values }, clear: [] }, token: "" };
    },
    validate: validateHistory,
  };
}
