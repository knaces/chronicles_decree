// Domain field descriptions shared by the profile editor and chat overrides.
// A domain lists its fields once; both scopes render the same labels, help
// text, controls, and bounds through `override-views`.
import { html } from "lit";
import type {
  Connection,
  HistoryConfig,
  ImageSettings,
} from "../api/types";
import type { CompressorConfig } from "../state/compressor";
import {
  COMPRESSOR_CHUNK_SIZES,
  COMPRESSOR_QUANTIZE_OPTIONS,
} from "../state/compressor";
import { connectionOptions } from "../state/connections";
import type {
  OverrideFieldSpec,
  OverrideGroup,
  OverrideOption,
} from "./override-views";

// ---------------------------------------------------------------- history ---

export type HistoryKey = keyof HistoryConfig;

export const HISTORY_KEYS: readonly HistoryKey[] = [
  "main_turns",
  "older_turns",
  "main_images",
  "older_images",
  "default_filter",
];

export const HISTORY_GROUPS: readonly OverrideGroup<HistoryKey>[] = [
  {
    legend: "Main chat pull",
    fields: [
      {
        key: "main_turns",
        label: "newest turns",
        help: "Turns pulled into the live chat scroller (50-500). The newest window is always unfiltered.",
        control: "number",
        min: 50,
        max: 500,
        step: 10,
      },
      {
        key: "main_images",
        label: "newest images",
        help: "Image rows pulled into the live chat.",
        control: "number",
        min: 10,
        max: 200,
        step: 10,
      },
    ],
  },
  {
    legend: "History browser pull",
    fields: [
      {
        key: "older_turns",
        label: "pull amount (turns)",
        help: "Turns per page in the history browser. Older history never auto-loads into the live chat.",
        control: "number",
        min: 25,
        max: 500,
        step: 10,
      },
      {
        key: "older_images",
        label: "pull amount (images)",
        help: "Image rows per page in the history browser.",
        control: "number",
        min: 10,
        max: 200,
        step: 10,
      },
      {
        key: "default_filter",
        label: "default filter",
        help: "Initial filter applied when the history browser opens.",
        control: "select",
        options: [
          { value: "all", label: "all" },
          { value: "user", label: "user turns" },
          { value: "assistant", label: "assistant turns" },
          { value: "party", label: "party origin" },
          { value: "universe", label: "universe origin" },
        ],
      },
    ],
  },
];

// ----------------------------------------------------------------- images ---

export const IMAGE_KEYS = [
  "enabled",
  "every_n",
  "probability",
  "source",
  "regex",
  "image_connection",
  "image_text_connection",
  "image_style",
  "focus",
  "focus_text",
  "max_tokens",
  "max_turns",
  "image_textgen_pre",
  "image_textgen_post",
  "image_width",
  "image_height",
  "image_steps",
  "image_cfg",
  "image_prompt",
  "image_negativeprompt",
] as const;

export type ImageKey = (typeof IMAGE_KEYS)[number];

/** Shipped defaults; also the pre-load placeholder config. */
export function defaultImageSettings(): ImageSettings {
  return {
    auto: { enabled: false, every_n: 1, probability: 1, source: "universe", regex: "" },
    image_connection: 0,
    image_text_connection: 0,
    image_style: "",
    focus: "freefocus",
    focus_text: "",
    max_tokens: 4000,
    max_turns: 8,
    image_textgen_pre: "",
    image_textgen_post: "",
    image_width: 1024,
    image_height: 1024,
    image_steps: 28,
    image_cfg: 6.5,
    image_prompt: "{{prompt}}",
    image_negativeprompt: "",
  };
}

const FOCUS_OPTIONS: OverrideOption[] = ["freefocus", "environment", "user", "npc", "target"].map(
  (focus) => ({ value: focus, label: focus }),
);

function connectionLabel(id: number, zeroLabel: string, list: readonly Connection[]): string {
  if (!id) return zeroLabel;
  return list.find((connection) => connection.id === id)?.name ?? `#${id}`;
}

function connectionField(
  key: "image_connection" | "image_text_connection",
  label: string,
  help: string,
  zeroLabel: string,
  list: readonly Connection[],
  scope: "chat" | "profile",
): OverrideFieldSpec<ImageKey> {
  const name = (id: number) => connectionLabel(id, zeroLabel, list);
  return {
    key,
    label,
    help,
    control: "custom",
    format: (value) => name(Number(value)),
    render: ({ value, source, onChange, onReset }) => {
      const overridden = scope === "chat" && (source.isOverridden?.(key) ?? false);
      const current = overridden ? String(value ?? 0) : scope === "chat" ? "inherit" : String(value ?? 0);
      const options = connectionOptions(list, { meta: ["type"] });
      return html`<select
        .value=${current}
        @change=${(event: Event) => {
          const raw = (event.target as HTMLSelectElement).value;
          if (raw === "inherit") onReset();
          else onChange(Number(raw) || 0);
        }}
      >
        ${scope === "chat"
          ? html`<option value="inherit" ?selected=${current === "inherit"}>
              inherit — ${name(Number(source.inheritedValue?.(key) ?? 0))}
            </option>`
          : null}
        <option value="0" ?selected=${current === "0"}>${zeroLabel}</option>
        ${options.map(
          (option) =>
            html`<option value=${option.key} ?selected=${current === option.key}>
              ${option.label}${option.meta ? ` (${option.meta})` : ""}
            </option>`,
        )}
      </select>`;
    },
  };
}

export interface ImageConnectionLists {
  image: readonly Connection[];
  text: readonly Connection[];
}

/**
 * Image settings described once for both scopes. Chat scope adds the
 * "inherit" option to connection selects and shows override state; profile
 * scope writes the values directly.
 */
export function imageGroups(
  lists: ImageConnectionLists,
  scope: "chat" | "profile" = "chat",
): readonly OverrideGroup<ImageKey>[] {
  return [
    {
      legend: "Automatic generation",
      fields: [
        {
          key: "enabled",
          label: "auto-generate after replies",
          help: "Generate an image after scene replies. Off by default; manual /image requests still work.",
          control: "toggle",
        },
        {
          key: "every_n",
          label: "every N replies",
          help: "Auto-image cadence: generate once every N scene replies (1 = every reply).",
          control: "number",
          min: 1,
        },
        {
          key: "probability",
          label: "probability",
          help: "Independent chance an auto image fires when the cadence is due.",
          control: "number",
          min: 0,
          max: 1,
          step: 0.05,
        },
        {
          key: "source",
          label: "source",
          help: "Which replies may trigger an auto image. Any reply is reserved for future use.",
          control: "select",
          options: [
            { value: "universe", label: "universe replies" },
            { value: "any", label: "any reply (reserved)" },
          ],
        },
        {
          key: "regex",
          label: "regex trigger",
          help: "Optional regular expression tested against the reply text before an image is queued.",
          control: "text",
        },
      ],
    },
    {
      legend: "Connections",
      fields: [
        connectionField(
          "image_connection",
          "image connection",
          "Image-capable connection used for generation. Empty disables automatic images.",
          "none (disabled)",
          lists.image,
          scope,
        ),
        connectionField(
          "image_text_connection",
          "image text connection",
          "Connection that writes the image description. 0 uses the chat or universe connection.",
          "chat/universe connection",
          lists.text,
          scope,
        ),
      ],
    },
    {
      legend: "Prompt generation",
      fields: [
        {
          key: "image_style",
          label: "image style",
          help: "Style bias appended to generated image prompts. The active scenario can override it.",
          control: "textarea",
          wide: true,
        },
        {
          key: "focus",
          label: "focus",
          help: "Subject the written description should focus on.",
          control: "select",
          options: FOCUS_OPTIONS,
        },
        {
          key: "focus_text",
          label: "focus text",
          help: "Extra text appended to the focus line.",
          control: "text",
        },
        {
          key: "max_tokens",
          label: "history max tokens",
          help: "The description stage includes scene history until both this token minimum and the turn minimum are met.",
          control: "number",
          min: 1,
        },
        {
          key: "max_turns",
          label: "history max turns",
          help: "Minimum number of recent turns the description stage reads.",
          control: "number",
          min: 1,
        },
        {
          key: "image_textgen_pre",
          label: "textgen pre",
          help: "System instructions for the text model that writes the image description.",
          hint: "Blank follows the shipped default from defaults/defines/instructions.json.",
          control: "textarea",
          wide: true,
        },
        {
          key: "image_textgen_post",
          label: "textgen post",
          help: "Extra guidance appended to that description request, before the focus line.",
          hint: "Blank follows the shipped default.",
          control: "textarea",
          wide: true,
        },
      ],
    },
    {
      legend: "Image model variables",
      fields: [
        {
          key: "image_width",
          label: "width",
          help: "Generated image width in pixels (0 uses the provider default).",
          control: "number",
          min: 0,
        },
        {
          key: "image_height",
          label: "height",
          help: "Generated image height in pixels (0 uses the provider default).",
          control: "number",
          min: 0,
        },
        {
          key: "image_steps",
          label: "steps",
          help: "Diffusion steps: higher is slower and more detailed.",
          control: "number",
          min: 0,
        },
        {
          key: "image_cfg",
          label: "CFG",
          help: "Classifier-free guidance scale: higher follows the prompt more strictly.",
          control: "number",
          min: 0,
          step: 0.1,
        },
        {
          key: "image_prompt",
          label: "prompt template",
          help: "Template applied to the generated description; {{prompt}} is replaced.",
          hint: "A template without {{prompt}} is used as a prefix, so the description is never dropped.",
          control: "textarea",
          wide: true,
        },
        {
          key: "image_negativeprompt",
          label: "negative prompt",
          help: "Optional exclusions; {{prompt}} also resolves here when present.",
          control: "textarea",
          wide: true,
        },
      ],
    },
  ];
}

// ------------------------------------------------------------ compression ---

export type CompressionKey =
  | "enabled"
  | "rate"
  | "keep_turns"
  | "min_chars"
  | "chunk_size"
  | "chunk_overlap"
  | "model"
  | "quantize";

export const COMPRESSION_KEYS: readonly CompressionKey[] = [
  "enabled",
  "rate",
  "keep_turns",
  "min_chars",
  "chunk_size",
  "chunk_overlap",
  "model",
  "quantize",
];

/**
 * Per-chat browser-compression overrides. Values are strings on the context
 * panel (blank = inherit), so every field opts into the empty-inherit path.
 */
export function compressionGroups(
  profile: CompressorConfig | null,
): readonly OverrideGroup<CompressionKey>[] {
  const quantizeOptions: OverrideOption[] = [
    { value: "", label: `inherit (${profile?.quantize ?? "auto"})` },
    ...COMPRESSOR_QUANTIZE_OPTIONS.map((option) => ({
      value: option.value,
      label: option.label,
    })),
  ];
  const chunkOptions: OverrideOption[] = [
    { value: "", label: `inherit (${profile?.chunkSize ?? 256})` },
    ...COMPRESSOR_CHUNK_SIZES.map((size) => ({ value: String(size), label: `${size} tokens` })),
  ];
  return [
    {
      legend: "Chat compression (browser LLMLingua-2)",
      fields: [
        {
          key: "enabled",
          label: "enabled",
          help: "Per-chat override for the browser compressor; inherit follows the profile setting.",
          control: "select",
          options: [
            { value: "", label: `inherit (${profile?.enabled ? "on" : "off"})` },
            { value: "true", label: "on" },
            { value: "false", label: "off" },
          ],
          format: (value) => (value === true ? "on" : value === false ? "off" : String(value)),
        },
        {
          key: "rate",
          label: "rate (fraction kept)",
          help: "Blank inherits the profile rate.",
          control: "number",
          min: 0,
          max: 1,
          step: 0.05,
          emptyMeansInherit: true,
        },
        {
          key: "keep_turns",
          label: "keep newest N turns raw",
          help: "Newest turns are never compressed; blank inherits the profile.",
          control: "number",
          min: 0,
          emptyMeansInherit: true,
        },
        {
          key: "min_chars",
          label: "minimum characters per turn",
          help: "Shorter turns are skipped; blank inherits the profile.",
          control: "number",
          min: 0,
          emptyMeansInherit: true,
        },
        {
          key: "chunk_size",
          label: "chunk size (tokens)",
          help: "Token window per compression pass; inherit follows the profile.",
          control: "select",
          options: chunkOptions,
        },
        {
          key: "chunk_overlap",
          label: "chunk overlap (%)",
          help: "Context overlap between windows; it is never duplicated in the output.",
          control: "number",
          min: 0,
          max: 30,
          emptyMeansInherit: true,
        },
        {
          key: "model",
          label: "model id",
          help: "Browser ONNX checkpoint id for this chat; blank inherits the profile checkpoint.",
          control: "text",
          placeholderFor: (source) => String(source.inheritedValue?.("model") ?? ""),
        },
        {
          key: "quantize",
          label: "quantization",
          help: "Export precision for this chat; inherit follows the profile.",
          control: "select",
          options: quantizeOptions,
        },
      ],
    },
  ];
}
