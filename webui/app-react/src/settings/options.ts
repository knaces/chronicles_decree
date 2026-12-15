// The option vocabularies the server does not expose (ui-editor-shell.md
// 9.2.2, S4). The picker lists for compression, image focus, scroll grouping,
// and the force-token encoding live here once, so no page invents a second copy
// and no two pages disagree.
//
// Anchor (parity source, not IA): `webui/app/src/state/compressor.ts` owns the
// profiles, chunk sizes, browser/server models, per-model quantize exports, and
// the force-token line encoding; `webui/app/src/components/settings/
// override-domains.ts` owns the image focus labels and the scroll grouping /
// allow-overage labels; `webui/app/src/state/commands.ts` owns `IMAGE_FOCUS`.
// After the D-169 cutover this module is the owner and those Lit constants are
// read-only history.
//
// No numeric default, shipped value, or bound lives here: `/profile/effective`
// and `ctx.defaults` are the only source for those, and a page renders an unset
// leaf as empty rather than as an invented literal. This module owns ids,
// labels, and the two encodings that turn a stored value into a control value.

export interface ValueOption<T extends string> {
  value: T;
  label: string;
}

// ------------------------------------------------------------ compression ---

/** Stored profile names; the server also normalizes legacy high/middle/low. */
export type CompressorProfile = "off" | "light" | "balanced" | "strong" | "custom";

export const COMPRESSOR_PROFILES: readonly ValueOption<CompressorProfile>[] = [
  { value: "off", label: "Off (0%)" },
  { value: "light", label: "Light (keep 80%)" },
  { value: "balanced", label: "Balanced (keep 65%)" },
  { value: "strong", label: "Strong (keep 50%)" },
  { value: "custom", label: "Custom" },
];

const COMPRESSOR_PROFILE_VALUES: ReadonlySet<string> = new Set(
  COMPRESSOR_PROFILES.map((option) => option.value),
);

export function isCompressorProfile(value: unknown): value is CompressorProfile {
  return typeof value === "string" && COMPRESSOR_PROFILE_VALUES.has(value);
}

/** Model tokens per inference window. Stored as a number, chosen as a string. */
export type CompressorChunkSize = 128 | 256 | 512;

export const COMPRESSOR_CHUNK_SIZES: readonly CompressorChunkSize[] = [128, 256, 512];

export const COMPRESSOR_CHUNK_SIZE_OPTIONS: readonly ValueOption<string>[] =
  COMPRESSOR_CHUNK_SIZES.map((size) => ({ value: String(size), label: `${size} tokens` }));

export function isCompressorChunkSize(value: unknown): value is CompressorChunkSize {
  return value === 128 || value === 256 || value === 512;
}

/** Transformers.js ONNX dtypes offered by the browser worker. */
export type CompressorQuantize = "auto" | "q8" | "q4" | "q4f16" | "fp16" | "fp32";

export const COMPRESSOR_QUANTIZE_OPTIONS: readonly ValueOption<CompressorQuantize>[] = [
  { value: "auto", label: "auto (model default)" },
  { value: "q8", label: "q8 / int8 - smallest download" },
  { value: "q4", label: "q4 - 4-bit weights, smallest" },
  { value: "q4f16", label: "q4f16 - 4-bit weights + fp16 activations" },
  { value: "fp16", label: "fp16 - half precision" },
  { value: "fp32", label: "fp32 - full precision" },
];

const COMPRESSOR_QUANTIZE_VALUES: ReadonlySet<string> = new Set(
  COMPRESSOR_QUANTIZE_OPTIONS.map((option) => option.value),
);

export function isCompressorQuantize(value: unknown): value is CompressorQuantize {
  return typeof value === "string" && COMPRESSOR_QUANTIZE_VALUES.has(value);
}

export interface CompressorModelOption {
  value: string;
  label: string;
  /** Exports this checkpoint actually ships; `auto` is always present. */
  quantize: readonly CompressorQuantize[];
}

/** Browser models (transformers.js ONNX checkpoints), middle tier first. */
export const COMPRESSOR_MODELS: readonly CompressorModelOption[] = [
  {
    value: "Xenova/distilroberta-base",
    label: "DistilRoBERTa base (entropy) - default / middle",
    quantize: ["auto", "q8", "fp16", "fp32"],
  },
  {
    value: "Xenova/distilbert-base-uncased",
    label: "DistilBERT base (entropy) - faster middle",
    quantize: ["auto", "q8", "q4", "q4f16", "fp16", "fp32"],
  },
  {
    value: "atjsh/llmlingua-2-js-tinybert-meetingbank",
    label: "TinyBERT (LLMLingua-2) - smallest",
    quantize: ["auto", "fp32"],
  },
  {
    value: "atjsh/llmlingua-2-js-xlm-roberta-large-meetingbank",
    label: "XLM-R Large (LLMLingua-2) - largest",
    quantize: ["auto", "q8", "q4", "q4f16", "fp16", "fp32"],
  },
];

/** Server sidecar models (Python transformers checkpoints). */
export const COMPRESSOR_SERVER_MODELS: readonly ValueOption<string>[] = [
  {
    value: "microsoft/llmlingua-2-bert-base-multilingual-cased-meetingbank",
    label: "mBERT Base - default",
  },
  {
    value: "microsoft/llmlingua-2-xlm-roberta-large-meetingbank",
    label: "XLM-R Large - best effect",
  },
];

/**
 * Model picker data. A stored checkpoint outside the shipped list stays
 * selectable as `custom: <id>` (the Lit select does the same), so opening the
 * page never rewrites a user's adapter-configured model.
 */
export function compressorModelOptions(current: string): ValueOption<string>[] {
  const options = COMPRESSOR_MODELS.map((entry) => ({ value: entry.value, label: entry.label }));
  if (current === "" || COMPRESSOR_MODELS.some((entry) => entry.value === current)) return options;
  return [...options, { value: current, label: `custom: ${current}` }];
}

/** Server model picker data; same custom-value rule as the browser list. */
export function serverCompressorModelOptions(current: string): ValueOption<string>[] {
  if (current === "" || COMPRESSOR_SERVER_MODELS.some((entry) => entry.value === current)) {
    return [...COMPRESSOR_SERVER_MODELS];
  }
  return [...COMPRESSOR_SERVER_MODELS, { value: current, label: `custom: ${current}` }];
}

/**
 * Quantizations the chosen checkpoint ships. An unknown/custom model keeps the
 * full list, because the page cannot know what that export offers.
 */
export function quantizeOptionsFor(model: string): readonly ValueOption<CompressorQuantize>[] {
  const known = COMPRESSOR_MODELS.find((entry) => entry.value === model);
  if (!known) return COMPRESSOR_QUANTIZE_OPTIONS;
  const allowed = new Set<string>(known.quantize);
  return COMPRESSOR_QUANTIZE_OPTIONS.filter((option) => allowed.has(option.value));
}

/** PyTorch-side quantization (the sidecar's model, not the ONNX worker). */
export type ServerCompressorQuantize = "auto" | "int8" | "fp16";

export const SERVER_COMPRESSOR_QUANTIZE_OPTIONS: readonly ValueOption<ServerCompressorQuantize>[] =
  [
    { value: "auto", label: "auto (torch default)" },
    { value: "int8", label: "int8 (CPU dynamic quantization)" },
    { value: "fp16", label: "fp16 (half precision; CUDA recommended)" },
  ];

const SERVER_COMPRESSOR_QUANTIZE_VALUES: ReadonlySet<string> = new Set(
  SERVER_COMPRESSOR_QUANTIZE_OPTIONS.map((option) => option.value),
);

export function isServerCompressorQuantize(value: unknown): value is ServerCompressorQuantize {
  return typeof value === "string" && SERVER_COMPRESSOR_QUANTIZE_VALUES.has(value);
}

export type ServerCompressorProvider = "auto" | "heuristic" | "llmlingua2";

export const SERVER_COMPRESSOR_PROVIDERS: readonly ValueOption<ServerCompressorProvider>[] = [
  { value: "auto", label: "auto (sidecar when configured, else heuristic)" },
  { value: "heuristic", label: "heuristic (pure Go, no model)" },
  { value: "llmlingua2", label: "LLMLingua-2 HTTP sidecar" },
];

const SERVER_COMPRESSOR_PROVIDER_VALUES: ReadonlySet<string> = new Set(
  SERVER_COMPRESSOR_PROVIDERS.map((option) => option.value),
);

export function isServerCompressorProvider(value: unknown): value is ServerCompressorProvider {
  return typeof value === "string" && SERVER_COMPRESSOR_PROVIDER_VALUES.has(value);
}

/**
 * Force-token editor encoding: one token per line, with backslash, newline,
 * carriage return, and tab escaped so a token may contain one. Same algorithm
 * as `formatForceTokens`/`parseForceTokens` in the Lit state module; the stored
 * value stays a `string[]` and only the control value is text.
 */
export function formatForceTokens(tokens: readonly string[]): string {
  return tokens
    .map((token) =>
      token
        .replace(/\\/g, "\\\\")
        .replace(/\n/g, "\\n")
        .replace(/\r/g, "\\r")
        .replace(/\t/g, "\\t"),
    )
    .join("\n");
}

export function parseForceTokens(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.replace(/\r$/, ""))
    .filter((line) => line !== "")
    .map((line) =>
      line.replace(/\\(n|r|t|\\)/g, (_match, code: string) => {
        if (code === "n") return "\n";
        if (code === "r") return "\r";
        if (code === "t") return "\t";
        return "\\";
      }),
    );
}

// ------------------------------------------------------------------ images ---

/** The six image focus types; `blank` intentionally carries no instruction. */
export type ImageFocus = "free" | "blank" | "env" | "user" | "npc" | "active";

export const IMAGE_FOCUS_OPTIONS: readonly ValueOption<ImageFocus>[] = [
  { value: "free", label: "free" },
  { value: "blank", label: "blank (no focus text)" },
  { value: "env", label: "environment" },
  { value: "user", label: "user" },
  { value: "npc", label: "npc" },
  { value: "active", label: "active (current participant)" },
];

const IMAGE_FOCUS_VALUES: ReadonlySet<string> = new Set(
  IMAGE_FOCUS_OPTIONS.map((option) => option.value),
);

export function isImageFocus(value: unknown): value is ImageFocus {
  return typeof value === "string" && IMAGE_FOCUS_VALUES.has(value);
}

// ------------------------------------------------------------------ scroll ---

/** Turn grouping modes (`scroll.turn_grouping`, `party_turn_grouping`). */
export type ScrollTurnGrouping = "full_round" | "party_rows";

export const SCROLL_TURN_GROUPING_OPTIONS: readonly ValueOption<ScrollTurnGrouping>[] = [
  { value: "full_round", label: "full round" },
  { value: "party_rows", label: "party rows" },
];

const SCROLL_TURN_GROUPING_VALUES: ReadonlySet<string> = new Set(
  SCROLL_TURN_GROUPING_OPTIONS.map((option) => option.value),
);

export function isScrollTurnGrouping(value: unknown): value is ScrollTurnGrouping {
  return typeof value === "string" && SCROLL_TURN_GROUPING_VALUES.has(value);
}

/**
 * `scroll.lore.allow_overage` is a boolean; the control is the two-option
 * choice the Lit pane renders. Absent/false means trim to the ceiling.
 */
export type AllowOverageChoice = "trim" | "keep";

export const ALLOW_OVERAGE_OPTIONS: readonly ValueOption<AllowOverageChoice>[] = [
  { value: "trim", label: "trim to ceiling" },
  { value: "keep", label: "keep entries and charge AT" },
];

export function allowOverageChoice(value: unknown): AllowOverageChoice {
  return value === true ? "keep" : "trim";
}

export function allowOverageValue(choice: string): boolean {
  return choice === "keep";
}

// ------------------------------------------------------------ connections ---
//
// The connections collection (`settings/collections/connections/`) owns these
// control vocabularies. Protocol keys and their labels are server-driven
// (`GET /providers`), so they are NOT listed here; only the fixed client-side
// sets the API and connection forms need are. The ordered type list mirrors the
// wire list `CONNECTION_TYPES` in `api/entities.ts`; a test keeps the two in
// sync, and this module owns the display labels.

/** Connection kinds, in catalog/display order (`ConnectionType` wire values). */
export const CONNECTION_TYPE_OPTIONS: readonly ValueOption<string>[] = [
  { value: "chat", label: "chat" },
  { value: "image", label: "image" },
  { value: "multimodal", label: "multimodal" },
  { value: "image_textgen", label: "image textgen" },
];

/** Auth header families an API row can send (`config.auth_scheme`). */
export type AuthScheme = "bearer" | "x-api-key" | "none";

export const AUTH_SCHEME_OPTIONS: readonly ValueOption<AuthScheme>[] = [
  { value: "bearer", label: "bearer" },
  { value: "x-api-key", label: "x-api-key" },
  { value: "none", label: "none" },
];

const AUTH_SCHEME_VALUES: ReadonlySet<string> = new Set(
  AUTH_SCHEME_OPTIONS.map((option) => option.value),
);

export function isAuthScheme(value: unknown): value is AuthScheme {
  return typeof value === "string" && AUTH_SCHEME_VALUES.has(value);
}

/** Endpoint resolution modes (`EndpointConfig.mode`); a provider spec narrows them. */
export type EndpointMode = "api" | "client" | "fixed" | "bridge";

export const ENDPOINT_MODE_OPTIONS: readonly ValueOption<EndpointMode>[] = [
  { value: "api", label: "api base URL" },
  { value: "fixed", label: "fixed" },
  { value: "client", label: "client" },
  { value: "bridge", label: "bridge" },
];

const ENDPOINT_MODE_VALUES: ReadonlySet<string> = new Set(
  ENDPOINT_MODE_OPTIONS.map((option) => option.value),
);

export function isEndpointMode(value: unknown): value is EndpointMode {
  return typeof value === "string" && ENDPOINT_MODE_VALUES.has(value);
}

/** How a client-mode endpoint resolves the caller address. */
export type ClientSource = "auto" | "proxy" | "remote" | "hint";

export const CLIENT_SOURCE_OPTIONS: readonly ValueOption<ClientSource>[] = [
  { value: "auto", label: "auto (proxy -> socket -> hint)" },
  { value: "proxy", label: "proxy header only" },
  { value: "remote", label: "direct socket only" },
  { value: "hint", label: "browser hint first" },
];

const CLIENT_SOURCE_VALUES: ReadonlySet<string> = new Set(
  CLIENT_SOURCE_OPTIONS.map((option) => option.value),
);

export function isClientSource(value: unknown): value is ClientSource {
  return typeof value === "string" && CLIENT_SOURCE_VALUES.has(value);
}

/** Exact BPE names the server accepts; an empty value infers from the model. */
export const TOKENIZER_OPTIONS: readonly ValueOption<string>[] = [
  { value: "", label: "Auto (infer from model)" },
  { value: "cl100k_base", label: "cl100k_base" },
  { value: "o200k_base", label: "o200k_base" },
  { value: "p50k_base", label: "p50k_base" },
  { value: "r40k_base", label: "r40k_base" },
  { value: "rune", label: "rune (approximate / unknown)" },
];

/** Connection-owned scroll budget modes (`scroll.budget.mode`). */
export type ScrollMode = "simple" | "advanced";

export const SCROLL_MODE_OPTIONS: readonly ValueOption<ScrollMode>[] = [
  { value: "simple", label: "Simple" },
  { value: "advanced", label: "Advanced" },
];

export function isScrollMode(value: unknown): value is ScrollMode {
  return value === "simple" || value === "advanced";
}

/** Scroll allocation presets (`scroll.budget.preset`). */
export type ScrollPreset = "balanced" | "traditional";

export const SCROLL_PRESET_OPTIONS: readonly ValueOption<ScrollPreset>[] = [
  { value: "balanced", label: "Balanced" },
  { value: "traditional", label: "Traditional (verbatim only)" },
];

export function isScrollPreset(value: unknown): value is ScrollPreset {
  return value === "balanced" || value === "traditional";
}

/** The three explicit Advanced shares, in display order. */
export const SCROLL_SHARE_OPTIONS: readonly { key: string; label: string }[] = [
  { key: "reserved", label: "Reserved append headroom (R)" },
  { key: "verbatim", label: "Verbatim history (V)" },
  { key: "compression", label: "Compressed history (C)" },
];

/**
 * Cache lifecycle tri-states (`scroll.cache.previous_response_id` and
 * `prompt_cache_key`): auto defers to the server, on forces the reuse, off
 * disables it.
 */
export type CacheMode = "auto" | "on" | "off";

export const CACHE_MODE_OPTIONS: readonly ValueOption<CacheMode>[] = [
  { value: "auto", label: "auto" },
  { value: "on", label: "on" },
  { value: "off", label: "off" },
];

const CACHE_MODE_VALUES: ReadonlySet<string> = new Set(
  CACHE_MODE_OPTIONS.map((option) => option.value),
);

export function isCacheMode(value: unknown): value is CacheMode {
  return typeof value === "string" && CACHE_MODE_VALUES.has(value);
}

/** Reasoning efforts the Go ChatOptions contract accepts; empty means unset. */
export type ReasoningEffort =
  | ""
  | "none"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";

export const REASONING_EFFORT_OPTIONS: readonly ValueOption<ReasoningEffort>[] = [
  { value: "", label: "unset (provider default)" },
  { value: "none", label: "none" },
  { value: "minimal", label: "minimal" },
  { value: "low", label: "low" },
  { value: "medium", label: "medium" },
  { value: "high", label: "high" },
  { value: "xhigh", label: "xhigh" },
  { value: "max", label: "max" },
];

const REASONING_EFFORT_VALUES: ReadonlySet<string> = new Set(
  REASONING_EFFORT_OPTIONS.map((option) => option.value),
);

export function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return typeof value === "string" && REASONING_EFFORT_VALUES.has(value);
}

/**
 * Token-count ceiling for the connection scroll knobs and the party window.
 * It is an input clamp, never a shipped default: an absent leaf stays absent.
 */
export const SCROLL_TOKEN_CEILING = 2_000_000;

/** Party short-payload window bounds; 0 means "unset/auto" server-side. */
export const PARTY_WINDOW_BOUNDS = { min: 0, max: SCROLL_TOKEN_CEILING } as const;
