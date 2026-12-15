// The Party channel (ui-remaining-surfaces.md 13 P5.5 D-5a-7, contract row 11).
// Value = the effective chat party settings (`session.party`) with the raw chat
// override layer (`session.party_overrides`) where the tab needs it:
//
// - selects, the enabled switch, chain limit, and pacing show the effective
//   value, because they are choices one layer makes for all of them;
// - generation text fields show the RAW stored value, because a chat layer
//   appends its own text on top of the base and profile text (so an untouched
//   chat field is empty, not the inherited text);
// - the party connection is one picker: an absent stored key means "inherit the
//   profile" (-1), 0 means "use the chat connection", a positive id is an
//   explicit connection. `party_response_connection` and
//   `party_generation_connection` are written together from it, so the two
//   stored keys can never desynchronize (the legacy pair bug);
// - `group_connection` is derived in the patch (`"party"` whenever a chat
//   connection is set) and has no control.
//
// Save is one `PATCH {party: <full block>}` (D-5a-7): `PUT /chats/{id}/party` is
// roster-only, and a per-field diff would need a baseline for every one of the
// twenty block values. `-1` omits both connection keys and clears them, which is
// the only reset chat scope offers (no per-field resets, legacy parity).
//
// The write invalidates `chatKeys.session` and never adopts the response (C-13).

import type { QueryClient } from "@tanstack/react-query";
import type { DraftChannel } from "../../../editor/draft-controller";
import { invalidateChatSettings, patchChatSettings } from "../../../chat/data/chat-settings";
import { getChatQueryClient } from "../../../chat/data/query-client";
import { loadChatSettingsSession } from "../chat-settings-queries";
import { asRecord } from "./sparse";

/** The one channel id of this tab (`party.<field>` is a form path). */
export const PARTY_CHANNEL = "party";

/** The picker value for "inherit the profile default" (a stored key is absent). */
export const INHERIT_CONNECTION = -1;

/**
 * The chat party block, ported from the Lit draft (`state/party.ts`
 * `PartySettingsDraft`). One deviation: the Lit shape carries both
 * `response_connection` and `generation_connection` because one picker always
 * writes both stored keys, so the two fields can never differ; keeping one field
 * (`generation_connection`) removes the duplicate state and the patch still
 * emits both keys.
 */
export interface PartyValue {
  enabled: boolean;
  trigger_mode: string;
  party_response: string;
  universe_response: string;
  sort: string;
  group_connection: string;
  display: string;
  chain_limit: number;
  /** `-1` inherits the profile pair, `0` is the chat connection, else a connection id. */
  generation_connection: number;
  single: string;
  single_sticky: string;
  group: string;
  group_sticky: string;
  party_post: string;
  party_post_piggyback: string;
  user_header: string;
  user_footer: string;
  user_final: string;
  party_header: string;
  party_footer: string;
  party_post_instruct: string;
  party_final: string;
  pacing_index: number;
  universe_party_connection: number;
}

/** The patch the writer sends: the full block, plus `clear` for `-1`. */
export interface PartyBlock {
  /** The transport types the party block as an opaque record. */
  [key: string]: unknown;
  enabled: boolean;
  trigger_mode: string;
  party_response: string;
  universe_response: string;
  sort: string;
  group_connection: string;
  display: string;
  chain_limit: number;
  party_generation: Record<string, string>;
  universe_generation: Record<string, unknown>;
  party_response_connection?: number;
  party_generation_connection?: number;
  clear?: string[];
}

/** The two stored keys one picker owns; `clear` names them together. */
export const PARTY_CONNECTION_KEYS = [
  "party_response_connection",
  "party_generation_connection",
] as const;

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function numberOf(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** Stored ids are positive; anything else reads as the picker's zero value. */
function connectionOf(value: unknown): number {
  const id = numberOf(value);
  return Number.isInteger(id) && id > 0 ? id : 0;
}

/**
 * The effective settings projected onto the tab (Lit `settingsDraft` with
 * `inheritConnection = -1`, chat mode). `null` only when the session carries no
 * effective party block at all: the tab never invents `enabled` or a method the
 * server did not resolve.
 */
export function partyValueFrom(session: unknown): PartyValue | null {
  const row = asRecord(session);
  const party = row === null ? null : asRecord(row.party);
  if (party === null) return null;
  const raw = (row === null ? null : asRecord(row.party_overrides)) ?? {};
  const partyGeneration = asRecord(raw.party_generation) ?? {};
  const universe = asRecord(raw.universe_generation) ?? {};
  const user = asRecord(universe.user) ?? {};
  const reaction = asRecord(universe.party) ?? {};
  const pacing = asRecord(reaction.pacing) ?? {};
  // One stored key is enough: the picker writes both, and a legacy row that
  // stored only one still resolves to that connection.
  const storedConnection =
    Object.prototype.hasOwnProperty.call(raw, "party_generation_connection") ||
    Object.prototype.hasOwnProperty.call(raw, "party_response_connection");
  const generationConnection = storedConnection
    ? connectionOf(raw.party_generation_connection) ||
      connectionOf(raw.party_response_connection)
    : INHERIT_CONNECTION;
  const effectiveUniverse = asRecord(party.universe_generation) ?? {};
  const effectiveReaction = asRecord(effectiveUniverse.party) ?? {};
  const effectivePacing = asRecord(effectiveReaction.pacing) ?? {};
  return {
    enabled: party.enabled === true,
    trigger_mode: textOf(party.trigger_mode) || "normal",
    party_response: textOf(party.party_response),
    universe_response: textOf(party.universe_response),
    sort: textOf(party.sort),
    group_connection: textOf(party.group_connection),
    display: textOf(party.display),
    chain_limit: numberOf(party.chain_limit),
    generation_connection: generationConnection,
    single: textOf(partyGeneration.single),
    single_sticky: textOf(partyGeneration.single_sticky),
    group: textOf(partyGeneration.group),
    group_sticky: textOf(partyGeneration.group_sticky),
    party_post: textOf(partyGeneration.post_instruct),
    party_post_piggyback: textOf(partyGeneration.post_instruct_piggyback),
    user_header: textOf(user.header),
    user_footer: textOf(user.footer),
    user_final: textOf(user.final_instruct),
    party_header: textOf(reaction.header),
    party_footer: textOf(reaction.footer),
    party_post_instruct: textOf(reaction.post_instruct),
    party_final: textOf(reaction.final_instruct),
    // A stored pacing index wins (0 is a real choice); otherwise the effective
    // index the profile resolved is what the picker shows.
    pacing_index: Object.prototype.hasOwnProperty.call(pacing, "index")
      ? numberOf(pacing.index)
      : numberOf(effectivePacing.index),
    universe_party_connection: connectionOf(reaction.connection_id),
  };
}

/** The server-owned pacing option list (`/profile/effective` materializes it). */
export function partyPacingOptions(session: unknown): string[] {
  const row = asRecord(session);
  const party = row === null ? null : asRecord(row.party);
  if (party === null) return [];
  const universe = asRecord(party.universe_generation);
  const reaction = universe === null ? null : asRecord(universe.party);
  const pacing = reaction === null ? null : asRecord(reaction.pacing);
  const select = pacing === null ? null : pacing.select;
  if (!Array.isArray(select)) return [];
  return select.filter((entry): entry is string => typeof entry === "string" && entry !== "");
}

/**
 * Draft -> the chat `party` patch (Lit `chatPartyPatch`). Structural fields
 * replace; the two generation objects are sent whole so a cleared chat append
 * really clears instead of being skipped by a sparse merge.
 */
export function partyPatch(value: PartyValue): PartyBlock {
  const patch: PartyBlock = {
    enabled: value.enabled,
    trigger_mode: value.trigger_mode,
    party_response: value.party_response,
    universe_response: value.universe_response,
    sort: value.sort,
    // A chosen party connection always means "use that connection" rather than
    // the legacy chat/party grouping switch.
    group_connection: value.generation_connection > 0 ? "party" : value.group_connection,
    display: value.display,
    chain_limit: value.chain_limit,
    party_generation: {
      single: value.single,
      single_sticky: value.single_sticky,
      group: value.group,
      group_sticky: value.group_sticky,
      post_instruct: value.party_post,
      post_instruct_piggyback: value.party_post_piggyback,
    },
    universe_generation: {
      user: {
        header: value.user_header,
        footer: value.user_footer,
        final_instruct: value.user_final,
      },
      party: {
        pacing: { index: value.pacing_index },
        header: value.party_header,
        footer: value.party_footer,
        post_instruct: value.party_post_instruct,
        final_instruct: value.party_final,
        connection_id: value.universe_party_connection,
      },
    },
  };
  // -1 means "inherit the profile pair": omit the keys and clear any stored
  // override. 0 is an explicit "use the chat connection".
  if (value.generation_connection < 0) {
    patch.clear = [...PARTY_CONNECTION_KEYS];
  } else {
    patch.party_response_connection = value.generation_connection;
    patch.party_generation_connection = value.generation_connection;
  }
  return patch;
}

/** The server's own bounds (`party_settings.go` `Validate`), enforced here first. */
export const CHAIN_LIMIT_MIN = 1;
export const CHAIN_LIMIT_MAX = 32;

function wholeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && Number.isInteger(value);
}

/** Field errors block the write; bounds match the input's min/max. */
export function validateParty(value: unknown): Record<string, string> | null {
  const next = asRecord(value);
  if (next === null) return null;
  const errors: Record<string, string> = {};
  const chainLimit = next.chain_limit;
  if (
    !wholeNumber(chainLimit) ||
    chainLimit < CHAIN_LIMIT_MIN ||
    chainLimit > CHAIN_LIMIT_MAX
  ) {
    errors.chain_limit = `Use ${CHAIN_LIMIT_MIN} to ${CHAIN_LIMIT_MAX}.`;
  }
  const generation = next.generation_connection;
  if (!wholeNumber(generation) || generation < INHERIT_CONNECTION) {
    errors.generation_connection = "Choose a connection, the chat connection, or inherit.";
  }
  const universe = next.universe_party_connection;
  if (!wholeNumber(universe) || universe < 0) {
    errors.universe_party_connection = "Choose a connection or inherit the chat connection.";
  }
  return Object.keys(errors).length > 0 ? errors : null;
}

/** One Party channel per chat; the read shares the session key the chat page caches. */
export function partyChannel(
  chatId: number,
  options: { client?: QueryClient } = {},
): DraftChannel<PartyValue> {
  const client = options.client ?? getChatQueryClient();

  return {
    id: PARTY_CHANNEL,
    async load() {
      const value = partyValueFrom(await loadChatSettingsSession(chatId));
      if (value === null) {
        throw new Error("This chat has no resolved party settings.");
      }
      return { value, token: "" };
    },
    async writer(next) {
      await patchChatSettings(chatId, { party: partyPatch(next) });
      // C-13: the echo has no `turns`; the session row is re-read, not adopted.
      await invalidateChatSettings(client, chatId);
      return { value: next, token: "" };
    },
    validate: validateParty,
  };
}
