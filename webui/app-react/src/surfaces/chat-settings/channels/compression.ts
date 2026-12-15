// The Compression channel (ui-remaining-surfaces.md 13 P5.5 D-5a-9, contract
// row 15). Chat scope owns two sparse blocks, both reset through `clear`:
//
//   context     `max_tokens`, `rebuild_turns` -- the window budget overrides the
//               legacy context inspector owned (C-7). No inherited layer exists
//               on the wire, so their hint names "inherit" without a value.
//   compressor  the eight browser-compressor keys, snake_case on the chat block
//               (`enabled`, `rate`, `keep_turns`, `min_chars`, `chunk_size`,
//               `chunk_overlap`, `model`, `quantize`). The inherited value comes
//               from the profile (`GET /user` `config.compressor`, camelCase),
//               which is a read of that row and never a write of it.
//
// Inheritance is an explicit reset (C-8): a blank input is never an override, and
// a value equal to the profile's is still a chat override because the server's
// layering decides what "inherited" means. Save is one `PATCH` carrying
// `{context, compressor}` with `clear` for the reset keys; there is no server
// compression flag to read in chat scope, so no banner (C-7's recorded omission).

import type { QueryClient } from "@tanstack/react-query";
import type { DraftChannel } from "../../../editor/draft-controller";
import { invalidateChatSettings, patchChatSettings } from "../../../chat/data/chat-settings";
import { getChatQueryClient } from "../../../chat/data/query-client";
import { loadChatSettingsSession } from "../chat-settings-queries";
import {
  asRecord,
  resetAllOverrides,
  sparseFrom,
  sparseIsEmpty,
  sparsePayload,
} from "./sparse";
import type { SparseValue } from "./sparse";

/** The one channel id of this tab (`compression.<block>.<key>` is a form path). */
export const COMPRESSION_CHANNEL = "compression";

export type CompressionBlock = "context" | "compressor";

/** The two window-budget keys (`session.context`). */
export const CONTEXT_KEYS = ["max_tokens", "rebuild_turns"] as const;

/** The eight browser-compressor keys, in field order (`session.compressor`). */
export const COMPRESSOR_KEYS = [
  "enabled",
  "rate",
  "keep_turns",
  "min_chars",
  "chunk_size",
  "chunk_overlap",
  "model",
  "quantize",
] as const;

/** One chat-scope value: an independent sparse layer per block. */
export interface CompressionValue {
  context: SparseValue;
  compressor: SparseValue;
}

export type CompressionControl = "number" | "select" | "text";

export interface CompressionField {
  block: CompressionBlock;
  key: string;
  label: string;
  help: string;
  control: CompressionControl;
  /** Collapsed under the tab's Advanced disclosure. */
  advanced?: boolean;
  /** Numbers only: a decimal input (rate) versus a whole-number count. */
  decimal?: boolean;
  min?: number;
  max?: number;
  step?: number;
  options?: readonly { value: string; label: string }[];
}

/** The browser worker's ONNX chunk sizes (`state/compressor.ts`). */
export const COMPRESSOR_CHUNK_SIZES = [128, 256, 512] as const;

/** The browser worker's ONNX dtypes (`state/compressor.ts`). */
export const COMPRESSOR_QUANTIZE_VALUES = [
  "auto",
  "q8",
  "q4",
  "q4f16",
  "fp16",
  "fp32",
] as const;

const CHUNK_SIZE_OPTIONS = COMPRESSOR_CHUNK_SIZES.map((size) => ({
  value: String(size),
  label: `${size} tokens`,
}));

const QUANTIZE_OPTIONS = [
  { value: "auto", label: "auto (model default)" },
  { value: "q8", label: "q8 / int8" },
  { value: "q4", label: "q4" },
  { value: "q4f16", label: "q4f16" },
  { value: "fp16", label: "fp16" },
  { value: "fp32", label: "fp32" },
];

/**
 * The ten fields in render order: five visible (two budget, three compressor
 * controls) and five under Advanced. Labels/help ported from
 * `context-views.ts` and `override-domains.ts` `compressionGroups`.
 */
export const COMPRESSION_FIELDS: readonly CompressionField[] = [
  {
    block: "context",
    key: "max_tokens",
    label: "Max context window",
    help: "Chat override for the prompt window. Blank inherits the connection's context size, then the 48k default.",
    control: "number",
    min: 0,
  },
  {
    block: "context",
    key: "rebuild_turns",
    label: "Max turns before rebuild",
    help: "Chat override for the scroll rebuild cadence. Blank inherits the connection budget, then the window rule.",
    control: "number",
    min: 0,
  },
  {
    block: "compressor",
    key: "enabled",
    label: "enabled",
    help: "Per-chat browser compressor. Inherit follows the profile setting in Settings - Compression.",
    control: "select",
    options: [
      { value: "inherit", label: "inherit" },
      { value: "true", label: "on" },
      { value: "false", label: "off" },
    ],
  },
  {
    block: "compressor",
    key: "rate",
    label: "rate (fraction kept)",
    help: "Fraction of tokens kept (0-1). Blank inherits the profile rate.",
    control: "number",
    decimal: true,
    min: 0,
    max: 1,
    step: 0.05,
  },
  {
    block: "compressor",
    key: "keep_turns",
    label: "keep newest N turns raw",
    help: "Newest turns are never compressed. Blank inherits the profile value.",
    control: "number",
    min: 0,
  },
  {
    block: "compressor",
    key: "min_chars",
    label: "minimum characters per turn",
    help: "Shorter turns are skipped. Blank inherits the profile value.",
    control: "number",
    advanced: true,
    min: 0,
  },
  {
    block: "compressor",
    key: "chunk_size",
    label: "chunk size (tokens)",
    help: "Token window per compression pass; inherit follows the profile.",
    control: "select",
    advanced: true,
    options: CHUNK_SIZE_OPTIONS,
  },
  {
    block: "compressor",
    key: "chunk_overlap",
    label: "chunk overlap (%)",
    help: "Context overlap between windows (0-30); it is never duplicated in the output.",
    control: "number",
    advanced: true,
    min: 0,
    max: 30,
  },
  {
    block: "compressor",
    key: "model",
    label: "model id",
    help: "Browser ONNX checkpoint for this chat; blank inherits the profile checkpoint.",
    control: "text",
    advanced: true,
  },
  {
    block: "compressor",
    key: "quantize",
    label: "quantization",
    help: "Export precision for this chat; inherit follows the profile.",
    control: "select",
    advanced: true,
    options: QUANTIZE_OPTIONS,
  },
];

/** The profile layer (`user.config.compressor`, camelCase). Read-only here. */
export interface CompressorProfile {
  enabled?: boolean;
  rate?: number;
  keepTurns?: number;
  minChars?: number;
  chunkSize?: number;
  chunkOverlap?: number;
  model?: string;
  quantize?: string;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** The profile compressor row, typed and total over junk. */
export function profileCompressor(user: unknown): CompressorProfile {
  const config = asRecord(asRecord(user)?.config);
  const row = asRecord(config?.compressor);
  const profile: CompressorProfile = {};
  if (row === null) return profile;
  if (typeof row.enabled === "boolean") profile.enabled = row.enabled;
  const rate = finiteNumber(row.rate);
  if (rate !== undefined) profile.rate = rate;
  const keepTurns = finiteNumber(row.keepTurns);
  if (keepTurns !== undefined) profile.keepTurns = keepTurns;
  const minChars = finiteNumber(row.minChars);
  if (minChars !== undefined) profile.minChars = minChars;
  const chunkSize = finiteNumber(row.chunkSize);
  if (chunkSize !== undefined) profile.chunkSize = chunkSize;
  const chunkOverlap = finiteNumber(row.chunkOverlap);
  if (chunkOverlap !== undefined) profile.chunkOverlap = chunkOverlap;
  if (typeof row.model === "string" && row.model !== "") profile.model = row.model;
  if (typeof row.quantize === "string" && row.quantize !== "") profile.quantize = row.quantize;
  return profile;
}

/**
 * The hint a field shows. The two budget keys have no inherited layer on the
 * wire, so they name "inherit" alone; the compressor keys name the profile value,
 * with the profile normalizer's chunk size and quantization defaults standing in
 * for an unset key (the legacy inspector's resolved view).
 */
export function inheritedText(
  profile: CompressorProfile,
  field: CompressionField,
): string {
  if (field.block === "context") return "inherit";
  switch (field.key) {
    case "enabled":
      return profile.enabled === undefined ? "inherit" : profile.enabled ? "on" : "off";
    case "rate":
      return profile.rate === undefined ? "inherit" : String(profile.rate);
    case "keep_turns":
      return profile.keepTurns === undefined ? "inherit" : String(profile.keepTurns);
    case "min_chars":
      return profile.minChars === undefined ? "inherit" : String(profile.minChars);
    case "chunk_size":
      return String(profile.chunkSize ?? 256);
    case "chunk_overlap":
      return profile.chunkOverlap === undefined ? "inherit" : String(profile.chunkOverlap);
    case "model":
      return profile.model ?? "inherit";
    case "quantize":
      return profile.quantize ?? "auto";
    default:
      return "inherit";
  }
}

/** The chat override layer of both blocks, restricted to the keys this tab owns. */
export function compressionValueFrom(session: unknown): CompressionValue {
  const row = asRecord(session);
  return {
    context: sparseFrom(row?.context, CONTEXT_KEYS),
    compressor: sparseFrom(row?.compressor, COMPRESSOR_KEYS),
  };
}

export function blockValue(value: CompressionValue, block: CompressionBlock): SparseValue {
  return block === "context" ? value.context : value.compressor;
}

export function withBlock(
  value: CompressionValue,
  block: CompressionBlock,
  next: SparseValue,
): CompressionValue {
  return block === "context" ? { ...value, context: next } : { ...value, compressor: next };
}

/** The PATCH body, or `null` when neither block holds anything to send. */
export function compressionPatch(value: CompressionValue): Record<string, unknown> | null {
  const patch: Record<string, unknown> = {};
  const context = sparsePayload(value.context);
  const compressor = sparsePayload(value.compressor);
  if (context !== null) patch.context = context;
  if (compressor !== null) patch.compressor = compressor;
  return Object.keys(patch).length > 0 ? patch : null;
}

/** Reset all: every key of both blocks goes into its own `clear` list. */
export function resetCompressionValue(): CompressionValue {
  return {
    context: resetAllOverrides(CONTEXT_KEYS),
    compressor: resetAllOverrides(COMPRESSOR_KEYS),
  };
}

export function compressionIsEmpty(value: CompressionValue): boolean {
  return sparseIsEmpty(value.context) && sparseIsEmpty(value.compressor);
}

function numberError(field: CompressionField, raw: number): string | null {
  if (field.decimal !== true && !Number.isInteger(raw)) return "Use a whole number.";
  const min = field.min ?? 0;
  if (raw < min) return field.max === undefined ? `Use ${min} or more.` : `Use ${min} to ${field.max}.`;
  if (field.max !== undefined && raw > field.max) return `Use ${min} to ${field.max}.`;
  return null;
}

/**
 * The server bounds, checked before the write. Only stored overrides are
 * validated: an absent key inherits and carries no value to reject, and a blank
 * input has already reset the key in `sparse.ts`.
 */
export function validateCompression(value: unknown): Record<string, string> | null {
  const next = asRecord(value);
  if (next === null) return null;
  const blocks: Record<CompressionBlock, Record<string, unknown>> = {
    context: asRecord(asRecord(next.context)?.values) ?? {},
    compressor: asRecord(asRecord(next.compressor)?.values) ?? {},
  };
  const errors: Record<string, string> = {};
  for (const field of COMPRESSION_FIELDS) {
    const raw = blocks[field.block][field.key];
    if (raw === undefined) continue;
    if (field.control === "number") {
      if (typeof raw !== "number" || !Number.isFinite(raw)) {
        errors[field.key] = "Use a number.";
        continue;
      }
      const message = numberError(field, raw);
      if (message !== null) errors[field.key] = message;
      continue;
    }
    if (field.control === "text") {
      if (typeof raw !== "string" || raw.trim() === "") errors[field.key] = "Enter a model id.";
      continue;
    }
    if (field.key === "enabled") {
      if (typeof raw !== "boolean") errors[field.key] = "Choose inherit, on, or off.";
      continue;
    }
    const options = field.options ?? [];
    if (!options.some((option) => option.value === String(raw))) {
      errors[field.key] = "Choose one of the listed values.";
    }
  }
  return Object.keys(errors).length > 0 ? errors : null;
}

/** One Compression channel per chat; the read shares the cached session row. */
export function compressionChannel(
  chatId: number,
  options: { client?: QueryClient } = {},
): DraftChannel<CompressionValue> {
  const client = options.client ?? getChatQueryClient();

  return {
    id: COMPRESSION_CHANNEL,
    async load() {
      return { value: compressionValueFrom(await loadChatSettingsSession(chatId)), token: "" };
    },
    async writer(next) {
      const patch = compressionPatch(next);
      if (patch !== null) {
        await patchChatSettings(chatId, patch);
        // C-13: the session row is re-read; the echo has no `turns`.
        await invalidateChatSettings(client, chatId);
      }
      return {
        value: {
          context: { values: { ...next.context.values }, clear: [] },
          compressor: { values: { ...next.compressor.values }, clear: [] },
        },
        token: "",
      };
    },
    validate: validateCompression,
  };
}
