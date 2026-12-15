// Party config and roster writes (ui-remaining-surfaces.md 9.1, Phase 2 P5.2a).
// Panel-chunk only: nothing here is imported by the rail or the badge, so the
// entry keeps the roster query and not the editor surface.
//
// `config` is an opaque JSON blob the server preserves. The typed view is
// `PartyConfig`, but every write merges into the raw record the server returned:
// an unknown key travels back untouched, and `state` (`present`,
// `last_spoke_turn`) is server-owned runtime. The one runtime field this module
// may set is `state.present`, the on/off-stage command; `last_spoke_turn` and
// `triggers.toggle.active` are never authored here.
//
// Every write invalidates `['chat', id, 'party']` after it resolves, because the
// server publishes a `scroll.ChangeParty` to the prompt engine only -- no client
// event reaches the browser, so a panel that skipped the invalidate would
// silently do nothing. A failed write rejects and leaves the cache alone.

import { useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError, apiJSON } from "../../api/http";
import { chatKeys } from "../../chat/data/keys";
import type {
  PartyConfig,
  PartyMemberRow,
  PartyToggleTrigger,
  PartyTriggers,
  PartyTurnBasis,
  PartyTurnTrigger,
} from "../../chat/data/wire";
import type { ChatRef } from "./party-queries";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------------------
// Config reads: total decodes of the opaque blob, never a rebuild
// ---------------------------------------------------------------------------

/** The stored config record a writer merges into; junk reads as empty. */
export function rawConfig(value: unknown): Record<string, unknown> {
  return isRecord(value) ? { ...value } : {};
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function readTriggers(value: unknown): PartyTriggers | undefined {
  if (!isRecord(value)) return undefined;
  const triggers: PartyTriggers = {};
  if (isRecord(value.turn)) {
    const turn: PartyTurnTrigger = {};
    if (typeof value.turn.every === "number") turn.every = value.turn.every;
    if (value.turn.basis === "universe" || value.turn.basis === "round" || value.turn.basis === "any") {
      turn.basis = value.turn.basis;
    }
    triggers.turn = turn;
  }
  if (isRecord(value.probability) && typeof value.probability.chance === "number") {
    triggers.probability = { chance: value.probability.chance };
  }
  if (isRecord(value.keywords)) {
    triggers.keywords = { keywords: stringList(value.keywords.keywords) };
  }
  if (isRecord(value.toggle)) {
    const toggle: PartyToggleTrigger = { keywords: stringList(value.toggle.keywords) };
    if (typeof value.toggle.active === "boolean") toggle.active = value.toggle.active;
    triggers.toggle = toggle;
  }
  return triggers;
}

/** The typed view of one roster row's config; never throws on junk. */
export function readPartyConfig(value: unknown): PartyConfig {
  const raw = rawConfig(value);
  const config: PartyConfig = {};
  if (typeof raw.enabled === "boolean") config.enabled = raw.enabled;
  const triggers = readTriggers(raw.triggers);
  if (triggers !== undefined) config.triggers = triggers;
  if (typeof raw.connection_id === "number" && raw.connection_id >= 0) {
    config.connection_id = raw.connection_id;
  }
  if (isRecord(raw.state)) config.state = raw.state;
  return config;
}

/** `enabled` default is true (server `IsEnabled`). */
export function isMemberEnabled(value: unknown): boolean {
  return readPartyConfig(value).enabled !== false;
}

/** `state.present` default is true (server `partyPresent`). */
export function isOnStage(value: unknown): boolean {
  const state = readPartyConfig(value).state;
  return state === undefined || state.present !== false;
}

/** `state.last_spoke_turn`, read-only display. */
export function lastSpokeTurn(value: unknown): number {
  const spoke = readPartyConfig(value).state?.last_spoke_turn;
  return typeof spoke === "number" && Number.isFinite(spoke) ? spoke : 0;
}

/** `triggers.toggle.active`: the server flips it on a keyword hit. */
export function isToggleActive(value: unknown): boolean {
  return readPartyConfig(value).triggers?.toggle?.active === true;
}

/** A member with no trigger set speaks on every turn. */
export function hasTriggers(value: unknown): boolean {
  const triggers = readPartyConfig(value).triggers;
  return triggers !== undefined && Object.keys(triggers).length > 0;
}

export function splitKeywords(text: string): string[] {
  return text
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

export function basisLabel(basis: PartyTurnBasis | undefined): string {
  switch (basis) {
    case "universe":
      return "universe";
    case "round":
      return "round";
    default:
      return "any turn";
  }
}

/** One-line roster summary of the stored triggers. */
export function triggerSummary(value: unknown): string {
  const triggers = readPartyConfig(value).triggers;
  if (triggers === undefined || Object.keys(triggers).length === 0) return "always";
  const parts: string[] = [];
  const every = triggers.turn?.every ?? 0;
  if (every > 0) {
    parts.push(every === 1 ? "always" : `every ${every} ${basisLabel(triggers.turn?.basis)}`);
  }
  const chance = triggers.probability?.chance ?? 0;
  if (chance > 0) parts.push(`${Math.round(chance * 100)}%`);
  const keywords = triggers.keywords?.keywords ?? [];
  if (keywords.length > 0) parts.push(`kw: ${keywords.slice(0, 2).join("/")}`);
  if (triggers.toggle?.active === true) parts.push("toggled on");
  else if ((triggers.toggle?.keywords ?? []).length > 0) parts.push("toggle ready");
  return parts.join(" · ") || "no triggers";
}

// ---------------------------------------------------------------------------
// Config writes: merge one leaf, keep every other key and the runtime state
// ---------------------------------------------------------------------------

export function withEnabled(
  raw: Record<string, unknown>,
  enabled: boolean,
): Record<string, unknown> {
  return { ...raw, enabled };
}

/** The on/off-stage command; `state` keeps every other runtime key. */
export function withPresent(
  raw: Record<string, unknown>,
  present: boolean,
): Record<string, unknown> {
  const state = isRecord(raw.state) ? raw.state : {};
  return { ...raw, state: { ...state, present } };
}

/** 0 clears the override (inherit the chat/profile connection). */
export function withConnectionOverride(
  raw: Record<string, unknown>,
  connectionId: number,
): Record<string, unknown> {
  if (Number.isFinite(connectionId) && connectionId > 0) {
    return { ...raw, connection_id: Math.trunc(connectionId) };
  }
  const { connection_id: _dropped, ...rest } = raw;
  return rest;
}

function withTriggerLeaf(
  raw: Record<string, unknown>,
  key: keyof PartyTriggers,
  leaf: Record<string, unknown> | null,
): Record<string, unknown> {
  const triggers = isRecord(raw.triggers) ? raw.triggers : {};
  const next: Record<string, unknown> = { ...triggers };
  if (leaf === null) {
    delete next[key];
  } else {
    const current = isRecord(triggers[key]) ? triggers[key] : {};
    next[key] = { ...current, ...leaf };
  }
  // An empty trigger set is the same "no triggers" state the server encodes as
  // an absent object; keeping `{}` would decode to zero triggers and silence
  // the member.
  if (Object.keys(next).length === 0) {
    const { triggers: _dropped, ...rest } = raw;
    return rest;
  }
  return { ...raw, triggers: next };
}

export function withTurnTrigger(
  raw: Record<string, unknown>,
  every: number,
  basis: PartyTurnBasis,
): Record<string, unknown> {
  return withTriggerLeaf(raw, "turn", { every: Math.max(0, Math.trunc(every)), basis });
}

export function withProbability(
  raw: Record<string, unknown>,
  chance: number,
): Record<string, unknown> {
  const clamped = Math.min(1, Math.max(0, chance));
  return withTriggerLeaf(raw, "probability", { chance: clamped });
}

export function withKeywords(
  raw: Record<string, unknown>,
  keywords: readonly string[],
): Record<string, unknown> {
  return withTriggerLeaf(raw, "keywords", { keywords: [...keywords] });
}

/** `toggle.active` stays untouched: only the keywords are edited. */
export function withToggleKeywords(
  raw: Record<string, unknown>,
  keywords: readonly string[],
): Record<string, unknown> {
  return withTriggerLeaf(raw, "toggle", { keywords: [...keywords] });
}

/** "Always speaks": drop the trigger set without touching any other key. */
export function withTriggersCleared(raw: Record<string, unknown>): Record<string, unknown> {
  const { triggers: _dropped, ...rest } = raw;
  return rest;
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export interface PartyPutBody {
  persona: number;
  config: unknown;
}

/** `POST /chats/{id}/party` -> 201. The server assigns the row id. */
export async function addPartyMember(
  chatId: ChatRef,
  persona: number,
): Promise<PartyMemberRow> {
  // No `config`: an absent blob is the server's default (always speaks), and a
  // row id is never sent because `NextPartyID` owns it.
  return apiJSON<PartyMemberRow>(`/chats/${chatId}/party`, {
    method: "POST",
    body: { persona },
  });
}

/** `PUT /chats/{id}/party/{memberID}` -> 204. Storage upserts; 0 is the user row. */
export async function putPartyMember(
  chatId: ChatRef,
  memberId: number,
  body: PartyPutBody,
): Promise<void> {
  await apiJSON<void>(`/chats/${chatId}/party/${memberId}`, { method: "PUT", body });
}

/** `DELETE /chats/{id}/party/{memberID}` -> 204. */
export async function deletePartyMember(chatId: ChatRef, memberId: number): Promise<void> {
  await apiJSON<void>(`/chats/${chatId}/party/${memberId}`, { method: "DELETE" });
}

export interface PartyWrites {
  add(persona: number): Promise<void>;
  put(memberId: number, body: PartyPutBody): Promise<void>;
  remove(memberId: number): Promise<void>;
}

/**
 * The three roster writes, each awaiting `invalidateQueries(['chat', id,
 * 'party'])` on success. One hook per mounted panel/dialog owner: the query
 * client is the only cache and the roster above is the only source.
 */
export function usePartyWrites(chatId: ChatRef): PartyWrites {
  const queryClient = useQueryClient();
  return useMemo<PartyWrites>(() => {
    const invalidate = (): Promise<void> =>
      queryClient.invalidateQueries({ queryKey: chatKeys.party(chatId) });
    return {
      async add(persona) {
        await addPartyMember(chatId, persona);
        await invalidate();
      },
      async put(memberId, body) {
        await putPartyMember(chatId, memberId, body);
        await invalidate();
      },
      async remove(memberId) {
        await deletePartyMember(chatId, memberId);
        await invalidate();
      },
    };
  }, [chatId, queryClient]);
}

/** One inline error string for a failed write; the server copy when there is one. */
export function partyErrorMessage(error: unknown): string {
  return error instanceof ApiError && error.message !== "" ? error.message : "Request failed";
}
