// Chat-option draft helpers: split params.chat into structured values
// and an advanced JSON remainder, then merge them back on save.

export type MaxTokenKey = "max_tokens" | "max_completion_tokens";
export type ReasoningEffort =
  | ""
  | "none"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";

const REASONING_EFFORTS: ReadonlySet<string> = new Set([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

export interface ChatDraft {
  context_size: number | null;
  min_window: number | null;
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
  /** SSE streaming on/off; the server defaults to on when unset. */
  stream: boolean;
}

/** Options the structured editor owns; everything else stays advanced. */
const MANAGED = new Set([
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

/** Accepts only plain objects (arrays/null are ignored). */
export function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Splits connection params into the chat section and everything else. */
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
    if (!MANAGED.has(key)) out[key] = value;
  }
  return out;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function defaultChatDraft(): ChatDraft {
  return {
    context_size: null,
    min_window: null,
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

/** Builds the structured draft from a stored params.chat object. */
export function draftFromChat(chat: Record<string, unknown> | undefined): ChatDraft {
  const c = asObject(chat);
  const draft = defaultChatDraft();
  draft.context_size = num(c.context_size);
  draft.min_window = num(c.min_window);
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
  if (typeof c.reasoning_effort === "string" && REASONING_EFFORTS.has(c.reasoning_effort)) {
    draft.reasoning_effort = c.reasoning_effort as ReasoningEffort;
  }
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
  for (const failure of checks) {
    if (failure) return failure;
  }
  if (draft.top_k !== null && (!Number.isInteger(draft.top_k) || draft.top_k < 0)) {
    return "top_k must be a non-negative integer";
  }
  if (draft.context_size !== null && (!Number.isInteger(draft.context_size) || draft.context_size < 0)) {
    return "context size must be a non-negative integer";
  }
  if (draft.min_window !== null && (!Number.isInteger(draft.min_window) || draft.min_window < 0)) {
    return "min window must be a non-negative integer";
  }
  if (draft.min_window !== null && draft.context_size !== null && draft.context_size > 0 &&
      draft.min_window > draft.context_size) {
    return "min window must be <= context size";
  }
  if (draft.max_response !== null && (!Number.isInteger(draft.max_response) || draft.max_response < 0)) {
    return "max response must be a non-negative integer";
  }
  if (draft.reasoning_min_tokens !== null &&
      (!Number.isInteger(draft.reasoning_min_tokens) || draft.reasoning_min_tokens < 0)) {
    return "min reasoning tokens must be a non-negative integer";
  }
  if (draft.reasoning_max_tokens !== null &&
      (!Number.isInteger(draft.reasoning_max_tokens) || draft.reasoning_max_tokens < 0)) {
    return "max reasoning tokens must be a non-negative integer";
  }
  if (draft.reasoning_min_tokens !== null && draft.reasoning_max_tokens !== null &&
      draft.reasoning_min_tokens > draft.reasoning_max_tokens) {
    return "min reasoning tokens must be <= max reasoning tokens";
  }
  return null;
}

/**
 * Merges the structured draft onto the advanced chat remainder.
 * Unset options are omitted so provider defaults apply; request_json
 * is only included when the body editor has content.
 */
export function mergeChat(
  draft: ChatDraft,
  advanced: Record<string, unknown> | undefined,
  requestJson?: Record<string, unknown> | null,
): Record<string, unknown> {
  const chat = advancedFromChat(advanced);
  const put = (key: string, value: unknown) => {
    chat[key] = value;
  };
  if (draft.context_size !== null) put("context_size", draft.context_size);
  if (draft.min_window !== null) put("min_window", draft.min_window);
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
