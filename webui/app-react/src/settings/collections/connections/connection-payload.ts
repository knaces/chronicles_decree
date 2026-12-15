// The connections wire shape (ui-collections-guided.md 6.2, 7.2). One form
// model per kind, one payload builder per kind, and the three draft channels.
// Ported field-for-field from the Lit sources:
//
//   state/connection-forms.ts   apiEndpoint, providerConfig, apiPayload,
//                               connectionPayload, headers/parseObject
//   state/chat-options.ts       splitParams, draftFromChat, mergeChat,
//                               validateChatDraft, MANAGED keys
//   state/connection-scroll.ts  effectiveConnectionScroll, connectionScrollPayload,
//                               shares, advanced validation, summary
//
// Owner rules: the form value is the channel value (one channel per entity);
// absent leaves stay absent so the server default applies, and a stored scroll
// block is only written back when the form marks it included. Secrets are
// write-only: their form value starts with an empty `value` and the writer
// echoes an empty one, so nothing read back can leak the secret.

import {
  createAPI,
  createConnection,
  listAPIs,
  listConnections,
  listSecrets,
  patchAPI,
  patchConnection,
  putSecret,
} from "../../../api/entities";
import type {
  API,
  APIConfig,
  APIInput,
  BudgetShares,
  Connection,
  ConnectionConfig,
  ConnectionInput,
  ConnectionScrollSettings,
  ConnectionType,
  EndpointConfig,
  ScrollBudgetSettings,
} from "../../../api/entities";
import { apiJSON } from "../../../api/http";
import { tokenOf, entityChannel } from "../../../collections/channels";
import type { DraftChannel } from "../../../editor/draft-controller";
import {
  isCacheMode,
  isClientSource,
  isEndpointMode,
  isReasoningEffort,
  SCROLL_TOKEN_CEILING,
  type CacheMode,
  type ClientSource,
  type EndpointMode,
  type ReasoningEffort,
  type ScrollMode,
  type ScrollPreset,
} from "../../options";
import { notifyCreated } from "./queries";

/** The visible fallback context window when the catalog knows none (Lit). */
export const DEFAULT_CONTEXT_SIZE = 32768;

// --------------------------------------------------------------- json text ---

/** Parses a JSON field that must hold an object; the message names the field. */
export function parseObject(text: string, label: string): Record<string, unknown> {
  if (!text.trim()) return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`${label}: invalid JSON`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label}: expected a JSON object`);
  }
  return value as Record<string, unknown>;
}

/** Parses a JSON field as a flat string map (headers, extra headers). */
export function headers(text: string, label: string): Record<string, string> {
  return parseObject(text, label) as Record<string, string>;
}

/** The inline validation message for a JSON field, or null when it parses. */
export function jsonError(text: string, label: string): string | null {
  try {
    parseObject(text, label);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : `${label}: invalid JSON`;
  }
}

/** Pretty JSON for a textarea; absent and empty values render as `{}`. */
export function jsonText(value: unknown): string {
  if (value === undefined || value === null) return JSON.stringify({}, null, 2);
  return JSON.stringify(value, null, 2);
}

// -------------------------------------------------------------- chat options ---

export type MaxTokenKey = "max_tokens" | "max_completion_tokens";

/** Chat options the structured editor owns; everything else stays advanced. */
const MANAGED_CHAT_KEYS: ReadonlySet<string> = new Set([
  "context_size",
  "min_window",
  "max_tokens",
  "max_completion_tokens",
  "temperature",
  "top_p",
  "min_p",
  "top_k",
  "top_a",
  "repetition_penalty",
  "frequency_penalty",
  "presence_penalty",
  "reasoning_effort",
  "reasoning_min_tokens",
  "reasoning_max_tokens",
  "request_reasoning",
  "stream",
  "request_json",
]);

function asObject(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Splits connection params into the `chat` section and everything else. */
export function splitParams(params: Record<string, unknown> | undefined): {
  chat: Record<string, unknown>;
  other: Record<string, unknown>;
} {
  const all = asObject(params);
  const { chat, ...other } = all;
  return { chat: asObject(chat), other };
}

/** The chat object minus every field the structured editor manages. */
export function advancedFromChat(chat: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(asObject(chat))) {
    if (!MANAGED_CHAT_KEYS.has(key)) out[key] = value;
  }
  return out;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export interface ChatDraft {
  context_size: number | null;
  max_response: number | null;
  max_key: MaxTokenKey;
  temperature: number | null;
  top_p: number | null;
  min_p: number | null;
  top_k: number | null;
  top_a: number | null;
  repetition_penalty: number | null;
  frequency_penalty: number | null;
  presence_penalty: number | null;
  reasoning_effort: ReasoningEffort;
  reasoning_min_tokens: number | null;
  reasoning_max_tokens: number | null;
  request_reasoning: boolean;
  stream: boolean;
}

export function defaultChatDraft(): ChatDraft {
  return {
    context_size: null,
    max_response: null,
    max_key: "max_tokens",
    temperature: null,
    top_p: null,
    min_p: null,
    top_k: null,
    top_a: null,
    repetition_penalty: null,
    frequency_penalty: null,
    presence_penalty: null,
    reasoning_effort: "",
    reasoning_min_tokens: null,
    reasoning_max_tokens: null,
    request_reasoning: false,
    stream: true,
  };
}

/** Builds the structured draft from a stored `params.chat` object. */
export function draftFromChat(chat: Record<string, unknown> | undefined): ChatDraft {
  const c = asObject(chat);
  const draft = defaultChatDraft();
  draft.context_size = num(c.context_size);
  const maxComplete = num(c.max_completion_tokens);
  const maxClassic = num(c.max_tokens);
  if (maxClassic !== null) {
    draft.max_key = "max_tokens";
    draft.max_response = maxClassic;
  } else if (maxComplete !== null) {
    draft.max_key = "max_completion_tokens";
    draft.max_response = maxComplete;
  }
  draft.temperature = num(c.temperature);
  draft.top_p = num(c.top_p);
  draft.min_p = num(c.min_p);
  draft.top_k = num(c.top_k);
  draft.top_a = num(c.top_a);
  draft.repetition_penalty = num(c.repetition_penalty);
  draft.frequency_penalty = num(c.frequency_penalty);
  draft.presence_penalty = num(c.presence_penalty);
  if (isReasoningEffort(c.reasoning_effort)) draft.reasoning_effort = c.reasoning_effort;
  draft.reasoning_min_tokens = num(c.reasoning_min_tokens);
  draft.reasoning_max_tokens = num(c.reasoning_max_tokens);
  draft.request_reasoning = c.request_reasoning === true;
  draft.stream = c.stream !== false;
  return draft;
}

/** Validates the same hard ranges the Go ChatOptions contract accepts. */
export function validateChatDraft(draft: ChatDraft): string | null {
  const range = (
    label: string,
    value: number | null,
    min: number,
    max: number,
  ): string | null => {
    if (value === null) return null;
    if (!Number.isFinite(value) || value < min || value > max) {
      return `${label} must be between ${min} and ${max}`;
    }
    return null;
  };
  const checks: (string | null)[] = [
    range("temperature", draft.temperature, 0, 2),
    range("top_p", draft.top_p, 0, 1),
    range("min_p", draft.min_p, 0, 1),
    range("top_a", draft.top_a, 0, 1),
    range("repetition_penalty", draft.repetition_penalty, 0, 2),
    range("frequency_penalty", draft.frequency_penalty, -2, 2),
    range("presence_penalty", draft.presence_penalty, -2, 2),
  ];
  for (const failure of checks) if (failure) return failure;
  if (draft.top_k !== null && (!Number.isInteger(draft.top_k) || draft.top_k < 0)) {
    return "top_k must be a non-negative integer";
  }
  if (
    draft.context_size !== null &&
    (!Number.isInteger(draft.context_size) || draft.context_size < 0)
  ) {
    return "context size must be a non-negative integer";
  }
  if (
    draft.max_response !== null &&
    (!Number.isInteger(draft.max_response) || draft.max_response < 0)
  ) {
    return "max response must be a non-negative integer";
  }
  if (
    draft.reasoning_min_tokens !== null &&
    (!Number.isInteger(draft.reasoning_min_tokens) || draft.reasoning_min_tokens < 0)
  ) {
    return "min reasoning tokens must be a non-negative integer";
  }
  if (
    draft.reasoning_max_tokens !== null &&
    (!Number.isInteger(draft.reasoning_max_tokens) || draft.reasoning_max_tokens < 0)
  ) {
    return "max reasoning tokens must be a non-negative integer";
  }
  if (
    draft.reasoning_min_tokens !== null &&
    draft.reasoning_max_tokens !== null &&
    draft.reasoning_min_tokens > draft.reasoning_max_tokens
  ) {
    return "min reasoning tokens must be <= max reasoning tokens";
  }
  return null;
}

/**
 * Merges the structured draft onto the advanced chat remainder. Unset options
 * are omitted so provider defaults apply; `request_json` rides only when the
 * body editor has content.
 */
export function mergeChat(
  draft: ChatDraft,
  advanced: Record<string, unknown> | undefined,
  requestJson?: Record<string, unknown> | null,
): Record<string, unknown> {
  const chat = advancedFromChat(advanced);
  const put = (key: string, value: unknown): void => {
    chat[key] = value;
  };
  if (draft.context_size !== null) put("context_size", draft.context_size);
  if (draft.max_response !== null) put(draft.max_key, draft.max_response);
  if (draft.temperature !== null) put("temperature", draft.temperature);
  if (draft.top_p !== null) put("top_p", draft.top_p);
  if (draft.min_p !== null) put("min_p", draft.min_p);
  if (draft.top_k !== null) put("top_k", draft.top_k);
  if (draft.top_a !== null) put("top_a", draft.top_a);
  if (draft.repetition_penalty !== null) put("repetition_penalty", draft.repetition_penalty);
  if (draft.frequency_penalty !== null) put("frequency_penalty", draft.frequency_penalty);
  if (draft.presence_penalty !== null) put("presence_penalty", draft.presence_penalty);
  if (draft.reasoning_effort) put("reasoning_effort", draft.reasoning_effort);
  if (draft.reasoning_min_tokens !== null) put("reasoning_min_tokens", draft.reasoning_min_tokens);
  if (draft.reasoning_max_tokens !== null) put("reasoning_max_tokens", draft.reasoning_max_tokens);
  if (draft.request_reasoning) put("request_reasoning", true);
  // Streaming is on by default server-side; only the off switch is stored.
  if (!draft.stream) put("stream", false);
  if (requestJson && Object.keys(requestJson).length > 0) put("request_json", requestJson);
  return chat;
}

// --------------------------------------------------------- scroll settings ---

export interface EffectiveConnectionBudget {
  mode: ScrollMode;
  preset: ScrollPreset;
  rebuild_turns: number;
  current_turn_tokens: number;
  current_turn_percent: number;
  recent_rounds: number;
  shares: BudgetShares;
  ramp_min: number;
  ramp_max: number;
}

export interface EffectiveConnectionCache {
  ttl_secs: number;
  death_secs: number;
  previous_response_id: CacheMode;
  prompt_cache_key: CacheMode;
}

export interface EffectiveConnectionScroll {
  budget: EffectiveConnectionBudget;
  cache: EffectiveConnectionCache;
}

/**
 * Compatibility fallback only when the server omitted `connection_scroll` from
 * `/profile/effective`; the shipped effective block is the normal source.
 */
const SCROLL_FALLBACK: EffectiveConnectionScroll = {
  budget: {
    mode: "simple",
    preset: "balanced",
    rebuild_turns: 0,
    current_turn_tokens: 0,
    current_turn_percent: 5,
    recent_rounds: 4,
    shares: {},
    ramp_min: 8192,
    ramp_max: 65536,
  },
  cache: {
    ttl_secs: 86400,
    death_secs: 604800,
    previous_response_id: "auto",
    prompt_cache_key: "auto",
  },
};

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

function numberOr(value: unknown, fallback: number, lo: number, hi = Number.MAX_SAFE_INTEGER): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.round(clamp(value, lo, hi))
    : fallback;
}

function choiceOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

function normalizeShares(raw: BudgetShares | undefined): BudgetShares {
  const out: BudgetShares = {};
  for (const key of ["verbatim", "compression", "reserved", "summary"] as const) {
    const value = raw?.[key];
    if (typeof value === "number" && Number.isFinite(value)) out[key] = clamp(value, 0, 1);
  }
  return out;
}

/**
 * Overlays a stored connection block on the shipped block. Present leaves win;
 * absent leaves inherit the shipped value.
 */
export function effectiveConnectionScroll(
  stored: ConnectionScrollSettings | undefined,
  shipped?: ConnectionScrollSettings,
): EffectiveConnectionScroll {
  const b = stored?.budget ?? {};
  const sb = shipped?.budget ?? {};
  const c = stored?.cache ?? {};
  const sc = shipped?.cache ?? {};
  const rampMin = numberOr(b.ramp_min, numberOr(sb.ramp_min, SCROLL_FALLBACK.budget.ramp_min, 0), 0, SCROLL_TOKEN_CEILING);
  const rampMax = numberOr(b.ramp_max, numberOr(sb.ramp_max, SCROLL_FALLBACK.budget.ramp_max, 0), 0, SCROLL_TOKEN_CEILING);
  return {
    budget: {
      mode: choiceOf(b.mode, ["simple", "advanced"], sb.mode ?? SCROLL_FALLBACK.budget.mode),
      preset: choiceOf(b.preset, ["balanced", "traditional"], sb.preset ?? SCROLL_FALLBACK.budget.preset),
      rebuild_turns: numberOr(b.rebuild_turns, numberOr(sb.rebuild_turns, SCROLL_FALLBACK.budget.rebuild_turns, 0), 0, 256),
      current_turn_tokens: numberOr(
        b.current_turn_tokens,
        numberOr(sb.current_turn_tokens, SCROLL_FALLBACK.budget.current_turn_tokens, 0),
        0,
        SCROLL_TOKEN_CEILING,
      ),
      current_turn_percent: numberOr(
        b.current_turn_percent,
        numberOr(sb.current_turn_percent, SCROLL_FALLBACK.budget.current_turn_percent, 0),
        0,
        100,
      ),
      recent_rounds: numberOr(b.recent_rounds, numberOr(sb.recent_rounds, SCROLL_FALLBACK.budget.recent_rounds, 0), 0, 256),
      shares: normalizeShares(b.shares ?? sb.shares ?? SCROLL_FALLBACK.budget.shares),
      ramp_min: rampMin,
      ramp_max: rampMax > rampMin ? rampMax : SCROLL_FALLBACK.budget.ramp_max,
    },
    cache: {
      ttl_secs: numberOr(c.ttl_secs, numberOr(sc.ttl_secs, SCROLL_FALLBACK.cache.ttl_secs, 0), 0),
      death_secs: numberOr(c.death_secs, numberOr(sc.death_secs, SCROLL_FALLBACK.cache.death_secs, 0), 0),
      previous_response_id: choiceOf(
        c.previous_response_id,
        ["auto", "on", "off"],
        sc.previous_response_id ?? SCROLL_FALLBACK.cache.previous_response_id,
      ),
      prompt_cache_key: choiceOf(
        c.prompt_cache_key,
        ["auto", "on", "off"],
        sc.prompt_cache_key ?? SCROLL_FALLBACK.cache.prompt_cache_key,
      ),
    },
  };
}

/** The shipped block for a new connection (no stored overlay). */
export function connectionScrollDefaults(
  shipped?: ConnectionScrollSettings,
): EffectiveConnectionScroll {
  return effectiveConnectionScroll(undefined, shipped);
}

/** Stored wire shape for an edited (or stored) connection scroll block. */
export function connectionScrollPayload(value: EffectiveConnectionScroll): ConnectionScrollSettings {
  // Summary is derived from R/V/C; never persist it.
  const shares: BudgetShares = { ...value.budget.shares };
  delete shares.summary;
  return {
    budget: { ...value.budget, shares },
    cache: { ...value.cache },
  };
}

/** Percent view of one share (an absent share means "formula"). */
export function sharePercent(value: number | undefined): string {
  return typeof value === "number" && Number.isFinite(value)
    ? String(Math.round(value * 100))
    : "";
}

/** True when Advanced has all three explicit shares. */
export function hasExplicitShares(budget: ScrollBudgetSettings): boolean {
  const shares = budget.shares ?? {};
  return (["reserved", "verbatim", "compression"] as const).every(
    (key) => typeof shares[key] === "number" && Number.isFinite(shares[key]),
  );
}

/** Advanced validation: all three shares, each 0..1, sum <= 1. */
export function validateAdvancedShares(budget: ScrollBudgetSettings): string | null {
  if (budget.mode !== "advanced") return null;
  const shares = budget.shares ?? {};
  const keys = ["reserved", "verbatim", "compression"] as const;
  if (keys.some((key) => typeof shares[key] !== "number" || !Number.isFinite(shares[key]))) {
    return "Advanced allocation requires R, V, and C.";
  }
  let sum = 0;
  for (const key of keys) {
    const value = shares[key] as number;
    if (value < 0 || value > 1) return "Each advanced share must be between 0% and 100%.";
    sum += value;
  }
  if (sum > 1) return "R + V + C must be 100% or less.";
  return null;
}

/** Summary is the AT remainder after R + V + C; null until all three exist. */
export function summaryPercent(budget: ScrollBudgetSettings): number | null {
  const shares = budget.shares ?? {};
  const keys = ["reserved", "verbatim", "compression"] as const;
  if (keys.some((key) => typeof shares[key] !== "number" || !Number.isFinite(shares[key]))) {
    return null;
  }
  const used = keys.reduce((total, key) => total + (shares[key] as number), 0);
  if (used > 1) return null;
  return Math.max(0, Math.round((1 - used) * 100));
}

export interface ScrollShareSplit {
  reserved: number;
  verbatim: number;
  compression: number;
}

/** Maps the server's Simple split onto explicit Advanced shares. */
export function sharesFromSplit(split: ScrollShareSplit): BudgetShares {
  return {
    reserved: split.reserved,
    verbatim: split.verbatim,
    compression: split.compression,
  };
}

// ------------------------------------------------------------- image layer ---

/** The profile image layer `/profile/effective` resolves (`defaults.image`). */
export interface ImageDefaults {
  image_textgen_pre?: string;
  image_textgen_post?: string;
  image_width?: number;
  image_height?: number;
  image_steps?: number;
  image_cfg?: number;
  image_prompt?: string;
  image_negativeprompt?: string;
  image_focus_instructions?: Record<string, string>;
}

/** The image fields a connection can carry (one list, used by the reset groups). */
export const IMAGE_TEXT_FIELDS = [
  "image_textgen_pre",
  "image_textgen_post",
  "image_prompt",
  "image_negativeprompt",
] as const;

export const IMAGE_NUMBER_FIELDS = [
  "image_width",
  "image_height",
  "image_steps",
  "image_cfg",
] as const;

export type ImageTextField = (typeof IMAGE_TEXT_FIELDS)[number];
export type ImageNumberField = (typeof IMAGE_NUMBER_FIELDS)[number];

/** The six focus slots the profile instruction layer keys (`state/commands.ts`). */
export const IMAGE_FOCUS_KEYS = ["free", "blank", "env", "user", "npc", "active"] as const;

export type ImageFocusKey = (typeof IMAGE_FOCUS_KEYS)[number];

// ------------------------------------------------------------- form models ---

export interface ApiForm {
  name: string;
  protocol: string;
  connection: string;
  endpoint_mode: EndpointMode;
  endpoint_scheme: "http" | "https";
  endpoint_port: string;
  endpoint_host: string;
  client_source: ClientSource;
  trust_proxy: boolean;
  use_webrtc: boolean;
  secret_name: string;
  auth_scheme: string;
  max_concurrency: string;
  headers: string;
}

export interface SecretForm {
  name: string;
  account: string;
  value: string;
}

export interface ConnectionForm extends ChatDraft {
  name: string;
  type: ConnectionType;
  api_id: number;
  provider: string;
  provider_sticky: boolean;
  model: string;
  tokenizer: string;
  max_concurrency: string;
  kobold_prompt_template: string;
  kobold_max_context_length: string;
  kobold_rep_pen: string;
  advanced_chat: string;
  other_params: string;
  params: string;
  request_json: string;
  scroll_include: boolean;
  scroll_mode: ScrollMode;
  scroll_preset: ScrollPreset;
  scroll_ramp_min: string;
  scroll_ramp_max: string;
  scroll_rebuild_turns: string;
  scroll_current_turn_tokens: string;
  scroll_current_turn_percent: string;
  scroll_recent_rounds: string;
  share_reserved: string;
  share_verbatim: string;
  share_compression: string;
  cache_ttl_secs: string;
  cache_death_secs: string;
  previous_response_id: CacheMode;
  prompt_cache_key: CacheMode;
  mm_image: boolean;
  mm_audio_generate: boolean;
  mm_audio_stream: boolean;
  mm_documents: boolean;
  image_textgen_pre: string;
  image_textgen_post: string;
  image_focus: Record<string, string>;
  image_width: string;
  image_height: string;
  image_steps: string;
  image_cfg: string;
  image_prompt: string;
  image_negativeprompt: string;
  party_enabled: boolean;
  party_min_window: string;
  party_max_window: string;
  extra_header: string;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function numberText(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value) ? String(value) : "";
}

function endpointFrom(config: APIConfig | undefined): EndpointConfig {
  return config?.endpoint ?? { mode: "api" };
}

/** The API editor's form value for one row, or the blank create form. */
export function apiFormFrom(api?: API): ApiForm {
  const endpoint = endpointFrom(api?.config);
  return {
    name: api?.name ?? "",
    protocol: api?.protocol ?? "openai",
    connection: api?.connection ?? "",
    endpoint_mode: isEndpointMode(endpoint.mode) ? endpoint.mode : "api",
    endpoint_scheme: endpoint.scheme === "https" ? "https" : "http",
    endpoint_port: numberText(endpoint.port),
    endpoint_host: text(endpoint.host),
    client_source: isClientSource(endpoint.client?.source) ? endpoint.client.source : "auto",
    trust_proxy: endpoint.client?.trust_proxy === true,
    use_webrtc: endpoint.client?.use_webrtc !== false,
    secret_name: api?.config?.secret_name ?? "",
    auth_scheme: api?.config?.auth_scheme ?? "bearer",
    max_concurrency: numberText(api?.config?.max_concurrency ?? 0),
    headers: jsonText(api?.config?.headers),
  };
}

function portOf(value: string): number | undefined {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : undefined;
}

function countOf(value: string): number | undefined {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : undefined;
}

/** Endpoint mode/details from the API form (Lit `apiEndpoint`). */
export function apiEndpoint(form: ApiForm): EndpointConfig {
  const endpoint: EndpointConfig = { mode: form.endpoint_mode };
  if (form.endpoint_mode === "fixed" || form.endpoint_mode === "client") {
    endpoint.scheme = form.endpoint_scheme;
    const port = portOf(form.endpoint_port);
    if (port !== undefined) endpoint.port = port;
  }
  if (form.endpoint_mode === "fixed") endpoint.host = form.endpoint_host.trim();
  if (form.endpoint_mode === "client") {
    endpoint.client = {
      source: form.client_source,
      trust_proxy: form.trust_proxy,
      use_webrtc: form.use_webrtc,
    };
  }
  return endpoint;
}

/**
 * API row payload. The form keeps the stored connection string (the base URL
 * input is only visible in `api` mode), so every mode writes it back unchanged
 * unless the user edited it.
 */
export function apiPayload(form: ApiForm): APIInput {
  const protocol = form.protocol.trim() || "openai";
  return {
    name: form.name.trim() || protocol,
    connection: form.connection.trim(),
    protocol,
    config: {
      endpoint: apiEndpoint(form),
      ...(form.secret_name.trim() ? { secret_name: form.secret_name.trim() } : {}),
      auth_scheme: form.auth_scheme || undefined,
      headers: headers(form.headers, "headers"),
      ...(countOf(form.max_concurrency) === undefined
        ? {}
        : { max_concurrency: countOf(form.max_concurrency) }),
    },
  };
}

/** Field errors for the API form; null when the form can be written. */
export function validateApiForm(form: ApiForm): Record<string, string> | null {
  const errors: Record<string, string> = {};
  const headersIssue = jsonError(form.headers, "headers");
  if (headersIssue !== null) errors.headers = headersIssue;
  if ((form.endpoint_mode === "fixed" || form.endpoint_mode === "client") && form.endpoint_port.trim() !== "") {
    const port = Number(form.endpoint_port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      errors.endpoint_port = "Use a port between 1 and 65535.";
    }
  }
  if (form.endpoint_mode === "fixed" && form.endpoint_host.trim() === "") {
    errors.endpoint_host = "A fixed endpoint needs a host or IP.";
  }
  if (form.max_concurrency.trim() !== "") {
    const value = Number(form.max_concurrency);
    if (!Number.isInteger(value) || value < 0) {
      errors.max_concurrency = "Use a whole number of 0 or more.";
    }
  }
  return Object.keys(errors).length > 0 ? errors : null;
}

function positiveNumber(value: string): number | undefined {
  if (value.trim() === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : undefined;
}

function zeroOrMore(value: string): number {
  if (value.trim() === "") return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 0;
}

function shareOf(value: string): number | null {
  if (value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? clamp(parsed / 100, 0, 1) : null;
}

function shareText(value: number | undefined): string {
  return sharePercent(value);
}

/** The form value of one stored connection, including the shipped scroll block. */
export function connectionFormFrom(
  connection: Connection | undefined,
  effective: { shippedScroll?: ConnectionScrollSettings; imageDefaults?: ImageDefaults } = {},
): ConnectionForm {
  const cfg: ConnectionConfig = connection?.config ?? {};
  const { chat, other } = splitParams((cfg.params ?? {}) as Record<string, unknown>);
  const chatDraft = draftFromChat(chat);
  const scroll = effectiveConnectionScroll(cfg.scroll, effective.shippedScroll);
  const imageDefaults = effective.imageDefaults ?? {};
  const focus: Record<string, string> = {};
  for (const key of IMAGE_FOCUS_KEYS) {
    focus[key] =
      connection === undefined
        ? text(imageDefaults.image_focus_instructions?.[key])
        : text(cfg.image_focus_instructions?.[key]);
  }
  const providerConfig = asObject(cfg.provider_config);
  const imageText = (field: ImageTextField): string =>
    connection === undefined ? text(imageDefaults[field]) : text(cfg[field]);
  const imageNumber = (field: ImageNumberField): string =>
    connection === undefined ? numberText(imageDefaults[field]) : numberText(cfg[field]);
  return {
    ...chatDraft,
    name: connection?.name ?? "",
    type: connection?.type ?? "chat",
    api_id: connection?.api_id ?? 0,
    provider: connection?.provider ?? "",
    provider_sticky: cfg.provider_sticky === true,
    model: cfg.model ?? "",
    tokenizer: cfg.tokenizer ?? "",
    max_concurrency: numberText(cfg.max_concurrency ?? 0),
    kobold_prompt_template: text(providerConfig.prompt_template),
    kobold_max_context_length: numberText(providerConfig.max_context_length),
    kobold_rep_pen: numberText(providerConfig.rep_pen),
    advanced_chat: jsonText(advancedFromChat(chat)),
    other_params: jsonText(other),
    params: jsonText(cfg.params),
    request_json: chat.request_json ? jsonText(chat.request_json) : "",
    scroll_include: cfg.scroll !== undefined,
    scroll_mode: scroll.budget.mode,
    scroll_preset: scroll.budget.preset,
    scroll_ramp_min: String(scroll.budget.ramp_min),
    scroll_ramp_max: String(scroll.budget.ramp_max),
    scroll_rebuild_turns: String(scroll.budget.rebuild_turns),
    scroll_current_turn_tokens: String(scroll.budget.current_turn_tokens),
    scroll_current_turn_percent: String(scroll.budget.current_turn_percent),
    scroll_recent_rounds: String(scroll.budget.recent_rounds),
    share_reserved: shareText(scroll.budget.shares.reserved),
    share_verbatim: shareText(scroll.budget.shares.verbatim),
    share_compression: shareText(scroll.budget.shares.compression),
    cache_ttl_secs: String(scroll.cache.ttl_secs),
    cache_death_secs: String(scroll.cache.death_secs),
    previous_response_id: scroll.cache.previous_response_id,
    prompt_cache_key: scroll.cache.prompt_cache_key,
    mm_image: cfg.multimodal?.image === true,
    mm_audio_generate: cfg.multimodal?.audio_generate === true,
    mm_audio_stream: cfg.multimodal?.audio_stream === true,
    mm_documents: cfg.multimodal?.documents === true,
    image_textgen_pre: imageText("image_textgen_pre"),
    image_textgen_post: imageText("image_textgen_post"),
    image_focus: focus,
    image_width: imageNumber("image_width"),
    image_height: imageNumber("image_height"),
    image_steps: imageNumber("image_steps"),
    image_cfg: imageNumber("image_cfg"),
    image_prompt: imageText("image_prompt"),
    image_negativeprompt: imageText("image_negativeprompt"),
    party_enabled: cfg.party_specialized?.enabled === true,
    party_min_window: numberText(cfg.party_specialized?.min_window),
    party_max_window: numberText(cfg.party_specialized?.max_window),
    extra_header: jsonText(cfg.extra_header),
  };
}

/** The blank create form; new rows start from the profile image defaults. */
export function emptyConnectionForm(
  options: {
    apiId?: number;
    type?: ConnectionType;
    shippedScroll?: ConnectionScrollSettings;
    imageDefaults?: ImageDefaults;
  } = {},
): ConnectionForm {
  return {
    ...connectionFormFrom(undefined, {
      ...(options.shippedScroll === undefined ? {} : { shippedScroll: options.shippedScroll }),
      ...(options.imageDefaults === undefined ? {} : { imageDefaults: options.imageDefaults }),
    }),
    api_id: options.apiId ?? 0,
    type: options.type ?? "chat",
  };
}

/** The form's scroll block as the effective value (for validation/preview). */
export function scrollFromForm(form: ConnectionForm): EffectiveConnectionScroll {
  const shares: BudgetShares = {};
  const reserved = shareOf(form.share_reserved);
  const verbatim = shareOf(form.share_verbatim);
  const compression = shareOf(form.share_compression);
  if (reserved !== null) shares.reserved = reserved;
  if (verbatim !== null) shares.verbatim = verbatim;
  if (compression !== null) shares.compression = compression;
  return {
    budget: {
      mode: form.scroll_mode,
      preset: form.scroll_preset,
      rebuild_turns: zeroOrMore(form.scroll_rebuild_turns),
      current_turn_tokens: zeroOrMore(form.scroll_current_turn_tokens),
      current_turn_percent: Math.min(100, zeroOrMore(form.scroll_current_turn_percent)),
      recent_rounds: Math.min(256, zeroOrMore(form.scroll_recent_rounds)),
      shares,
      ramp_min: zeroOrMore(form.scroll_ramp_min),
      ramp_max: zeroOrMore(form.scroll_ramp_max),
    },
    cache: {
      ttl_secs: zeroOrMore(form.cache_ttl_secs),
      death_secs: zeroOrMore(form.cache_death_secs),
      previous_response_id: isCacheMode(form.previous_response_id)
        ? form.previous_response_id
        : "auto",
      prompt_cache_key: isCacheMode(form.prompt_cache_key) ? form.prompt_cache_key : "auto",
    },
  };
}

/** KoboldCpp-only provider config from the connection form (Lit parity). */
export function providerConfig(form: ConnectionForm, providerKey: string): Record<string, unknown> | undefined {
  if (providerKey !== "koboldcpp") return undefined;
  return {
    prompt_template: form.kobold_prompt_template.trim() || undefined,
    max_context_length: positiveNumber(form.kobold_max_context_length),
    rep_pen: positiveNumber(form.kobold_rep_pen),
  };
}

function focusInstructions(form: ConnectionForm): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const key of IMAGE_FOCUS_KEYS) {
    const value = text(form.image_focus[key]).trim();
    if (value !== "") out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Connection row payload. Field groups: identity, upstream provider, chat
 * options (structured + advanced + body), scroll/cache block, multimodal flags,
 * image fields, party payload, and the extra-header map.
 */
export function connectionPayload(form: ConnectionForm, providerKey: string): ConnectionInput {
  const type = form.type;
  let params: Record<string, unknown>;
  if (type === "chat") {
    const other = parseObject(form.other_params, "other params");
    const advanced = parseObject(form.advanced_chat, "advanced chat JSON");
    const body = form.request_json.trim()
      ? parseObject(form.request_json, "body JSON")
      : null;
    const chatIssue = validateChatDraft(form);
    if (chatIssue !== null) throw new Error(chatIssue);
    const chat = mergeChat(form, advanced, body);
    params = { ...other };
    if (Object.keys(chat).length > 0) params.chat = chat;
  } else {
    params = parseObject(form.params, "params");
  }

  const scroll =
    (type === "chat" || type === "multimodal") && form.scroll_include
      ? connectionScrollPayload(scrollFromForm(form))
      : undefined;
  const party =
    (type === "chat" || type === "multimodal") && form.party_enabled
      ? {
          enabled: true,
          min_window: zeroOrMore(form.party_min_window),
          max_window: zeroOrMore(form.party_max_window),
        }
      : undefined;
  const multimodal =
    type === "multimodal"
      ? {
          image: form.mm_image,
          audio_generate: form.mm_audio_generate,
          audio_stream: form.mm_audio_stream,
          documents: form.mm_documents,
        }
      : undefined;
  const focus = focusInstructions(form);
  const provider = providerConfig(form, providerKey);

  const config: ConnectionConfig = {
    model: form.model.trim(),
    ...(form.provider_sticky ? { provider_sticky: true } : {}),
    ...(provider === undefined ? {} : { provider_config: provider }),
    ...(form.tokenizer ? { tokenizer: form.tokenizer } : {}),
    params,
    extra_header: headers(form.extra_header, "extra header"),
    ...(positiveNumber(form.max_concurrency) === undefined
      ? {}
      : { max_concurrency: positiveNumber(form.max_concurrency) }),
    ...(party === undefined ? {} : { party_specialized: party }),
    ...(scroll === undefined ? {} : { scroll }),
    ...(multimodal === undefined ? {} : { multimodal }),
    ...(text(form.image_textgen_pre).trim() === ""
      ? {}
      : { image_textgen_pre: form.image_textgen_pre.trim() }),
    ...(text(form.image_textgen_post).trim() === ""
      ? {}
      : { image_textgen_post: form.image_textgen_post.trim() }),
    ...(focus === undefined ? {} : { image_focus_instructions: focus }),
    ...(positiveNumber(form.image_width) === undefined
      ? {}
      : { image_width: positiveNumber(form.image_width) }),
    ...(positiveNumber(form.image_height) === undefined
      ? {}
      : { image_height: positiveNumber(form.image_height) }),
    ...(positiveNumber(form.image_steps) === undefined
      ? {}
      : { image_steps: positiveNumber(form.image_steps) }),
    ...(positiveNumber(form.image_cfg) === undefined
      ? {}
      : { image_cfg: positiveNumber(form.image_cfg) }),
    ...(text(form.image_prompt).trim() === "" ? {} : { image_prompt: form.image_prompt.trim() }),
    ...(text(form.image_negativeprompt).trim() === ""
      ? {}
      : { image_negativeprompt: form.image_negativeprompt.trim() }),
  };

  return {
    type,
    name: form.name,
    ...(form.provider.trim() ? { provider: form.provider.trim() } : {}),
    api_id: form.api_id,
    config,
  };
}

/** Field errors for the connection form; null when the form can be written. */
export function validateConnectionForm(form: ConnectionForm): Record<string, string> | null {
  const errors: Record<string, string> = {};
  if (form.name.trim() === "") errors.name = "A connection needs a name.";
  if (!Number.isFinite(form.api_id) || form.api_id <= 0) {
    errors.api_id = "Choose a provider endpoint.";
  }
  const chatLike = form.type === "chat" || form.type === "multimodal";
  if (form.type === "chat") {
    const chatIssue = validateChatDraft(form);
    if (chatIssue !== null) errors.chat = chatIssue;
    if (form.context_size === null || form.context_size <= 0) {
      errors.context_size = "Context size is required.";
    }
    for (const [field, label] of [
      ["advanced_chat", "advanced chat JSON"],
      ["other_params", "other params"],
    ] as const) {
      const issue = jsonError(form[field], label);
      if (issue !== null) errors[field] = issue;
    }
    if (form.request_json.trim() !== "") {
      const issue = jsonError(form.request_json, "body JSON");
      if (issue !== null) errors.request_json = issue;
    }
  } else if (form.type !== "multimodal") {
    const issue = jsonError(form.params, "params");
    if (issue !== null) errors.params = issue;
  }
  if (chatLike && form.scroll_mode === "advanced") {
    const issue = validateAdvancedShares(scrollFromForm(form).budget);
    if (issue !== null) errors.share_reserved = issue;
  }
  if (chatLike && form.party_enabled) {
    for (const field of ["party_min_window", "party_max_window"] as const) {
      if (form[field].trim() !== "") {
        const value = Number(form[field]);
        if (!Number.isInteger(value) || value < 0) {
          errors[field] = "Use a whole number of 0 or more.";
        }
      }
    }
  }
  for (const field of IMAGE_NUMBER_FIELDS) {
    if (form[field].trim() === "") continue;
    const value = Number(form[field]);
    if (!Number.isFinite(value) || value < 0) {
      errors[field] = "Use a number of 0 or more.";
    }
  }
  const headerIssue = jsonError(form.extra_header, "extra header");
  if (headerIssue !== null) errors.extra_header = headerIssue;
  if (form.max_concurrency.trim() !== "") {
    const value = Number(form.max_concurrency);
    if (!Number.isInteger(value) || value < 0) {
      errors.max_concurrency = "Use a whole number of 0 or more.";
    }
  }
  return Object.keys(errors).length > 0 ? errors : null;
}

/** Field errors for the secret form; the value is write-only and required. */
export function validateSecretForm(form: SecretForm): Record<string, string> | null {
  const errors: Record<string, string> = {};
  if (form.name.trim() === "") errors.name = "A secret needs a name.";
  if (form.value === "") errors.value = "Enter a new value for this secret.";
  return Object.keys(errors).length > 0 ? errors : null;
}

// ---------------------------------------------------------------- channels ---

/** The optional server layers a connection form starts from. */
export interface EffectiveDefaults {
  shippedScroll?: ConnectionScrollSettings;
  imageDefaults?: ImageDefaults;
}

type EffectivePayload = {
  connection_scroll?: ConnectionScrollSettings;
  defaults?: { image?: ImageDefaults };
};

/**
 * `GET /profile/effective` (shape-tolerant). A failed read is an explicit empty
 * layer: the editor still opens, and the shipped scroll block falls back to the
 * documented compatibility block instead of blocking the page.
 */
export async function readEffectiveDefaults(): Promise<EffectiveDefaults> {
  try {
    const body = await apiJSON<EffectivePayload>("/profile/effective");
    return {
      ...(body.connection_scroll === undefined ? {} : { shippedScroll: body.connection_scroll }),
      ...(body.defaults?.image === undefined ? {} : { imageDefaults: body.defaults.image }),
    };
  } catch {
    return {};
  }
}

function effectiveLoader(): () => Promise<EffectiveDefaults> {
  let pending: Promise<EffectiveDefaults> | null = null;
  return () => {
    pending ??= readEffectiveDefaults().then(
      (value) => value,
      () => {
        pending = null;
        return {};
      },
    );
    return pending;
  };
}

/** One secret editor channel; `token` is always `""` (write-only entity). */
export function secretChannel(id: string, name: string | null): DraftChannel<SecretForm> {
  return entityChannel<SecretForm>({
    id,
    async load() {
      if (name === null) return { value: { name: "", account: "", value: "" }, token: "" };
      const rows = await listSecrets();
      const row = rows.find((entry) => entry.name === name);
      if (!row) throw new Error("This secret no longer exists.");
      return { value: { name: row.name, account: row.account, value: "" }, token: "" };
    },
    async write(next) {
      const written = {
        name: next.name.trim(),
        account: next.account.trim(),
        value: next.value,
      };
      await putSecret(written);
      notifyCreated({
        kind: "secret",
        key: `secret:${written.name}`,
        created: name === null,
      });
      return { value: { name: written.name, account: written.account, value: "" }, token: "" };
    },
    validate: validateSecretForm,
  });
}

/** One API editor channel (create when `apiId` is null). */
export function apiChannel(id: string, apiId: number | null): DraftChannel<ApiForm> {
  return entityChannel<ApiForm>({
    id,
    async load() {
      if (apiId === null) return { value: apiFormFrom(), token: "" };
      const rows = await listAPIs();
      const row = rows.find((entry) => entry.id === apiId);
      if (!row) throw new Error("This provider endpoint no longer exists.");
      return { value: apiFormFrom(row), token: tokenOf(row) };
    },
    async write(next, token) {
      const payload = apiPayload(next);
      const saved =
        apiId === null ? await createAPI(payload) : await patchAPI(apiId, payload, token);
      notifyCreated({ kind: "api", key: `api:${saved.id}`, created: apiId === null });
      return { value: apiFormFrom(saved), token: tokenOf(saved) };
    },
    validate: validateApiForm,
  });
}

/** The protocol of the API a connection points at, or "" when unknown. */
export async function protocolForApi(apiId: number): Promise<string> {
  if (!Number.isFinite(apiId) || apiId <= 0) return "";
  const rows = await listAPIs();
  return rows.find((row) => row.id === apiId)?.protocol ?? "";
}

/** One connection editor channel (create when `connectionId` is null). */
export function connectionChannel(
  id: string,
  connectionId: number | null,
): DraftChannel<ConnectionForm> {
  const effective = effectiveLoader();
  return entityChannel<ConnectionForm>({
    id,
    async load() {
      const layers = await effective();
      if (connectionId === null) return { value: emptyConnectionForm(layers), token: "" };
      const rows = await listConnections();
      const row = rows.find((entry) => entry.id === connectionId);
      if (!row) throw new Error("This connection no longer exists.");
      return { value: connectionFormFrom(row, layers), token: tokenOf(row) };
    },
    async write(next, token) {
      const providerKey = await protocolForApi(next.api_id);
      const payload = connectionPayload(next, providerKey);
      const saved =
        connectionId === null
          ? await createConnection(payload)
          : await patchConnection(connectionId, payload, token);
      notifyCreated({
        kind: "connection",
        key: `connection:${saved.id}`,
        created: connectionId === null,
      });
      const layers = await effective();
      return { value: connectionFormFrom(saved, layers), token: tokenOf(saved) };
    },
    validate: validateConnectionForm,
  });
}

