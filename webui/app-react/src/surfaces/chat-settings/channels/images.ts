// The Images channel (ui-remaining-surfaces.md 13 P5.5 D-5a-6, contract row 12).
// Value = the chat's image override keys only (`session.image_overrides`); every
// field renders the pre-chat layer (`session.image_inherited`) as its inherited
// hint, and inheritance is an explicit reset that names the key in `clear`
// (C-8: a blank field is never an override, and a number field never records a
// zero just to mean "inherit").
//
// The sixteen fields, their labels, help text, bounds, groups, and the two
// connection targets are one table (`IMAGE_FIELDS`), ported from
// `settings/override-domains.ts` `IMAGE_KEYS`/`imageGroups`. `image_focus_instructions`
// has no control: it is a whole-map override the profile and connection layers
// own, and a per-chat value would replace that map wholesale.
//
// Save sends `{image: {...values, clear}}` and returns the next sparse override
// object, so a second save only sends what the first one left behind. The write
// invalidates the session row (C-13); image pages are untouched because only
// future generations change.

import type { QueryClient } from "@tanstack/react-query";
import type { DraftChannel } from "../../../editor/draft-controller";
import { invalidateChatSettings, patchChatSettings } from "../../../chat/data/chat-settings";
import { getChatQueryClient } from "../../../chat/data/query-client";
import { IMAGE_FOCUS_OPTIONS } from "../../../settings/options";
import type { ConnectionRow } from "../../../settings/page-kit";
import { loadChatSettingsSession } from "../chat-settings-queries";
import { asRecord, sparseFrom, sparsePayload } from "./sparse";
import type { SparseValue } from "./sparse";

/** The one channel id of this tab (`images.values.<key>` is a form path). */
export const IMAGES_CHANNEL = "images";

/** The connection capability an image picker must serve. */
export type ImageConnectionTarget = "image" | "image_text";

export type ImageKey =
  | "image_connection"
  | "image_text_connection"
  | "image_style"
  | "focus"
  | "focus_text"
  | "max_tokens"
  | "max_turns"
  | "image_textgen_pre"
  | "image_textgen_post"
  | "image_width"
  | "image_height"
  | "image_steps"
  | "image_cfg"
  | "image_prompt"
  | "image_negativeprompt"
  | "trust_proxy";

/** The sixteen override keys, in the tab's field order. */
export const IMAGE_KEYS: readonly ImageKey[] = [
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
];

export type ImageSection = "connections" | "prompt" | "model" | "network";

export interface ImageField {
  key: ImageKey;
  label: string;
  help: string;
  /** Extra hint under the control (the chat append/inherit rule). */
  hint?: string;
  section: ImageSection;
  control: "connection" | "text" | "textarea" | "number" | "select" | "toggle";
  /** Number bounds and step; `whole` keeps the stored value integral. */
  min?: number;
  max?: number;
  step?: number;
  whole?: boolean;
  /** The fixed choice list of a `select` field. */
  options?: readonly { value: string; label: string }[];
  /** Connection pickers only: the capability the list is filtered by. */
  target?: ImageConnectionTarget;
  /** Connection pickers only: what a stored `0` means. */
  zeroLabel?: string;
}

/**
 * The one field table. Labels, help, bounds, and reset copy are the parity
 * source (`override-domains.ts` `imageGroups`, chat scope), so the tab renders
 * from it and never restates a field.
 */
export const IMAGE_FIELDS: readonly ImageField[] = [
  {
    key: "image_connection",
    label: "image connection",
    help: "Image-capable connection used for /image requests and regex image commands.",
    section: "connections",
    control: "connection",
    target: "image",
    zeroLabel: "none (disabled)",
  },
  {
    key: "image_text_connection",
    label: "image text connection",
    help: "Connection that writes the image description. 0 uses the chat or universe connection.",
    section: "connections",
    control: "connection",
    target: "image_text",
    zeroLabel: "chat/universe connection",
  },
  {
    key: "image_style",
    label: "image style",
    help: "Style bias appended to generated image prompts. The active scenario can override it.",
    section: "prompt",
    control: "textarea",
  },
  {
    key: "focus",
    label: "focus",
    help: "Subject the written description should focus on.",
    section: "prompt",
    control: "select",
    options: IMAGE_FOCUS_OPTIONS,
  },
  {
    key: "focus_text",
    label: "custom focus instruction",
    help: "Replaces the selected focus term's reference text when set.",
    section: "prompt",
    control: "text",
  },
  {
    key: "max_tokens",
    label: "history max tokens",
    help: "The description stage includes scene history until both this token minimum and the turn minimum are met.",
    section: "prompt",
    control: "number",
    min: 1,
    whole: true,
  },
  {
    key: "max_turns",
    label: "history max turns",
    help: "Minimum number of recent turns the description stage reads.",
    section: "prompt",
    control: "number",
    min: 1,
    whole: true,
  },
  {
    key: "image_textgen_pre",
    label: "textgen pre",
    help: "System instructions for the text model that writes the image description.",
    hint: "Blank inherits the profile value.",
    section: "prompt",
    control: "textarea",
  },
  {
    key: "image_textgen_post",
    label: "textgen post",
    help: "Extra guidance appended to that description request, before the focus line.",
    hint: "Blank inherits the profile value.",
    section: "prompt",
    control: "textarea",
  },
  {
    key: "image_width",
    label: "width",
    help: "Generated image width in pixels (0 uses the provider default).",
    section: "model",
    control: "number",
    min: 0,
    whole: true,
  },
  {
    key: "image_height",
    label: "height",
    help: "Generated image height in pixels (0 uses the provider default).",
    section: "model",
    control: "number",
    min: 0,
    whole: true,
  },
  {
    key: "image_steps",
    label: "steps",
    help: "Diffusion steps: higher is slower and more detailed.",
    section: "model",
    control: "number",
    min: 0,
    whole: true,
  },
  {
    key: "image_cfg",
    label: "CFG",
    help: "Classifier-free guidance scale: higher follows the prompt more strictly.",
    section: "model",
    control: "number",
    min: 0,
    step: 0.1,
  },
  {
    key: "image_prompt",
    label: "prompt template",
    help: "Template applied to the generated description; {{prompt}} is replaced.",
    hint: "A template without {{prompt}} is used as a prefix, so the description is never dropped.",
    section: "model",
    control: "textarea",
  },
  {
    key: "image_negativeprompt",
    label: "negative prompt",
    help: "Optional exclusions; {{prompt}} also resolves here when present.",
    section: "model",
    control: "textarea",
  },
  {
    key: "trust_proxy",
    label: "trust HTTP proxy for result URLs",
    help: "Off: provider result URLs bypass proxies and every redirect IP is validated (SSRF guard). On: the configured HTTP proxy is trusted as the egress boundary.",
    section: "network",
    control: "toggle",
  },
];

/** Group headings in render order; the tab never restates a section name. */
export const IMAGE_SECTIONS: readonly { id: ImageSection; title: string }[] = [
  { id: "connections", title: "Connections" },
  { id: "prompt", title: "Prompt generation" },
  { id: "model", title: "Image model variables" },
  { id: "network", title: "Network" },
];

function configOf(connection: ConnectionRow): Record<string, unknown> {
  return asRecord(connection.config) ?? {};
}

/**
 * The chat override layer, restricted to the fields this tab owns. A stored key
 * the tab has no control for (`image_focus_instructions`) stays on the server
 * and is never sent back by a save.
 */
export function imagesOverrides(session: unknown): Record<string, unknown> | null {
  const row = asRecord(session);
  return row === null ? null : asRecord(row.image_overrides);
}

/**
 * The pre-chat image layer. `image_inherited` is the owner value; `image` is the
 * named fallback for a session that predates the inherited field (the effective
 * value is then the only one the server resolved).
 */
export function imagesInherited(session: unknown): Record<string, unknown> {
  const row = asRecord(session);
  if (row === null) return {};
  return asRecord(row.image_inherited) ?? asRecord(row.image) ?? {};
}

/** The sparse value one Images channel loads. */
export function imagesValueFrom(session: unknown): SparseValue {
  return sparseFrom(imagesOverrides(session), IMAGE_KEYS);
}

/** The PATCH block, or `null` when the draft holds nothing to send. */
export function imagePatch(value: SparseValue): Record<string, unknown> | null {
  return sparsePayload(value);
}

function wholeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && Number.isInteger(value);
}

/**
 * Field errors for the values the tab would send. `min` mirrors the input's
 * `min`; a decimal field accepts fractions and a whole field does not.
 */
export function validateImages(value: unknown): Record<string, string> | null {
  const next = asRecord(value);
  const values = next === null ? null : asRecord(next.values);
  if (values === null) return null;
  const errors: Record<string, string> = {};
  for (const field of IMAGE_FIELDS) {
    const raw = values[field.key];
    if (raw === undefined) continue;
    if (field.control === "number") {
      const min = field.min ?? 0;
      if (field.whole === true) {
        if (!wholeNumber(raw) || raw < min) {
          errors[field.key] = `Use a whole number of ${min} or more.`;
        }
        continue;
      }
      if (typeof raw !== "number" || !Number.isFinite(raw) || raw < min) {
        errors[field.key] = `Use a number of ${min} or more.`;
      }
      continue;
    }
    if (field.control === "select") {
      const options = field.options ?? [];
      if (typeof raw !== "string" || !options.some((option) => option.value === raw)) {
        errors[field.key] = "Choose one of the listed values.";
      }
      continue;
    }
    if (field.control === "connection") {
      if (!wholeNumber(raw) || raw < 0) {
        errors[field.key] = "Choose a connection, 0, or inherit.";
      }
      continue;
    }
    if (field.control === "toggle") {
      if (typeof raw !== "boolean") errors[field.key] = "This switch is either on or off.";
      continue;
    }
    if (typeof raw !== "string") errors[field.key] = "Use text for this field.";
  }
  return Object.keys(errors).length > 0 ? errors : null;
}

function canServe(connection: ConnectionRow, target: ImageConnectionTarget): boolean {
  const type = typeof connection.type === "string" ? connection.type : "";
  if (target === "image") {
    if (type === "image") return true;
    if (type !== "multimodal") return false;
    const multimodal = asRecord(configOf(connection).multimodal);
    return multimodal !== null && multimodal.image === true;
  }
  return type === "image_textgen" || type === "chat" || type === "multimodal";
}

/**
 * The connection list filtered by target, the same capability rule the profile
 * role picker applies (`state/connections.ts` `isImageCapable`/`isImageTextCapable`).
 */
export function connectionsForTarget(
  rows: readonly ConnectionRow[],
  target: ImageConnectionTarget,
): ConnectionRow[] {
  return rows.filter((row) => canServe(row, target));
}

/** One Images channel per chat; the read shares the session key the chat page caches. */
export function imagesChannel(
  chatId: number,
  options: { client?: QueryClient } = {},
): DraftChannel<SparseValue> {
  const client = options.client ?? getChatQueryClient();

  return {
    id: IMAGES_CHANNEL,
    async load() {
      return { value: imagesValueFrom(await loadChatSettingsSession(chatId)), token: "" };
    },
    async writer(next) {
      const image = imagePatch(next);
      if (image !== null) {
        await patchChatSettings(chatId, { image });
        // C-13: the session row is re-read; the PATCH echo is never adopted.
        await invalidateChatSettings(client, chatId);
      }
      // The server merged the block, so what the draft holds is now the stored
      // override layer and there is nothing left to clear.
      return { value: { values: { ...next.values }, clear: [] }, token: "" };
    },
    validate: validateImages,
  };
}
