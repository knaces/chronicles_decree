// Domain field descriptions shared by the profile editor and chat overrides.
// A domain lists its fields once; both scopes render the same labels, help
// text, controls, and bounds through `override-views`.
import { html } from "lit";
import type { Connection, HistoryConfig } from "../../api/types";
import type { CompressorConfig } from "../../state/compressor";
import {
  COMPRESSOR_CHUNK_SIZES,
  COMPRESSOR_QUANTIZE_OPTIONS,
} from "../../state/compressor";
import { connectionOptions, type ConnectionOption } from "../../state/connections";
import "../ui/ui-picker";
import type { PickerChangeDetail } from "../ui/ui-picker";
import { IMAGE_FOCUS } from "../../state/commands";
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
  "trust_proxy",
] as const;

export type ImageKey = (typeof IMAGE_KEYS)[number];

// Connection leaves are profile defaults owned by Generation -> Defaults; the
// Images pane must not write or render them. The result-URL proxy policy stays
// in the Images pane (and as a per-chat override).
const PROFILE_IMAGE_EXCLUDED: ReadonlySet<ImageKey> = new Set([
  "image_connection",
  "image_text_connection",
]);

/** Image leaves the profile Images pane writes; chat overrides use IMAGE_KEYS. */
export const PROFILE_IMAGE_KEYS: readonly ImageKey[] = IMAGE_KEYS.filter(
  (key) => !PROFILE_IMAGE_EXCLUDED.has(key),
);

const FOCUS_LABELS: Record<string, string> = {
  free: "free",
  blank: "blank (no focus text)",
  env: "environment",
  user: "user",
  npc: "npc",
  active: "active (current participant)",
};
const FOCUS_OPTIONS: OverrideOption[] = IMAGE_FOCUS.map((focus) => ({
  value: focus,
  label: FOCUS_LABELS[focus] ?? focus,
}));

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
): OverrideFieldSpec<ImageKey> {
  const name = (id: number) => connectionLabel(id, zeroLabel, list);
  return {
    key,
    label,
    help,
    control: "custom",
    showState: true,
    format: (value) => name(Number(value)),
    render: ({ value, source, onChange, onReset }) => {
      const overridden = source.isOverridden?.(key) ?? false;
      const current = overridden ? String(value ?? 0) : "inherit";
      const head: ConnectionOption[] = [
        { key: "inherit", label: `inherit — ${name(Number(source.inheritedValue?.(key) ?? 0))}` },
        { key: "0", label: zeroLabel },
      ];
      const options = connectionOptions(list, { head, meta: ["type"] });
      return html`<ui-picker
        .items=${options}
        .value=${current}
        searchable
        search-placeholder="search connections…"
        empty-text="no connections"
        @change=${(event: CustomEvent<PickerChangeDetail>) => {
          const raw = String(event.detail.key);
          if (raw === "inherit") onReset();
          else onChange(Number(raw) || 0);
        }}
      ></ui-picker>`;
    },
  };
}

export interface ImageConnectionLists {
  image: readonly Connection[];
  text: readonly Connection[];
}

/**
 * Image settings described once for both scopes. Chat scope includes the
 * connection and network groups and adds the "inherit" option to connection
 * selects; profile scope omits the connection group because Generation ->
 * Defaults owns those leaves, but keeps the network group.
 */
export function imageGroups(
  lists: ImageConnectionLists,
  scope: "chat" | "profile" = "chat",
): readonly OverrideGroup<ImageKey>[] {
  const connections: OverrideGroup<ImageKey> = {
    legend: "Connections",
    fields: [
      connectionField(
        "image_connection",
        "image connection",
        "Image-capable connection used for /image requests and regex image commands.",
        "none (disabled)",
        lists.image,
      ),
      connectionField(
        "image_text_connection",
        "image text connection",
        "Connection that writes the image description. 0 uses the chat or universe connection.",
        "chat/universe connection",
        lists.text,
      ),
    ],
  };
  const prompt: OverrideGroup<ImageKey> = {
    legend: "Prompt generation",
    fields: [
      {
        key: "image_style",
        label: "image style",
        help: "Style bias appended to generated image prompts. The active scenario can override it.",
        control: "textarea",
        showState: scope === "chat",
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
        label: "custom focus instruction",
        help: "Replaces the selected focus term's reference text when set.",
        control: "text",
        showState: scope === "chat",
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
        hint:
          scope === "profile"
            ? "Stored profile text; empty disables this instruction."
            : "Blank inherits the profile value.",
        control: "textarea",
        wide: true,
      },
      {
        key: "image_textgen_post",
        label: "textgen post",
        help: "Extra guidance appended to that description request, before the focus line.",
        hint:
          scope === "profile"
            ? "Stored profile text; empty disables this instruction."
            : "Blank inherits the profile value.",
        control: "textarea",
        wide: true,
      },
    ],
  };
  const model: OverrideGroup<ImageKey> = {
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
  };
  const network: OverrideGroup<ImageKey> = {
    legend: "Network",
    fields: [
      {
        key: "trust_proxy",
        label: "trust HTTP proxy for result URLs",
        help:
          "Off: provider result URLs bypass proxies and every redirect IP is validated (SSRF guard). On: the configured HTTP proxy is trusted as the egress boundary.",
        control: "toggle",
        showState: scope === "chat",
      },
    ],
  };
  if (scope === "profile") return [prompt, model, network];
  return [connections, prompt, model, network];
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
