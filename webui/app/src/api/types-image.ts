// Image settings, rows, and pull windows.

export interface ImageAutoSettings {
  enabled: boolean;
  every_n: number;
  probability: number;
  source: "universe" | "any" | string;
  regex: string;
}

export interface ImageSettings {
  auto: ImageAutoSettings;
  image_connection: number;
  image_text_connection: number;
  image_style: string;
  focus: string;
  focus_text: string;
  max_tokens: number;
  max_turns: number;
  image_textgen_pre: string;
  image_textgen_post: string;
  image_width: number;
  image_height: number;
  image_steps: number;
  image_cfg: number;
  image_prompt: string;
  image_negativeprompt: string;
}

// Chat-level sparse image patch: top-level settings plus the flattened auto
// block (enabled/every_n/probability/source/regex), which the server accepts
// as flat keys.
export type ImageSettingsPatch = Partial<Omit<ImageSettings, "auto">> &
  Partial<ImageAutoSettings> & {
    clear?: Array<keyof Omit<ImageSettings, "auto"> | keyof ImageAutoSettings>;
  };

export interface ImageView {
  id: number;
  url: string;
  ts: number;
  position: number;
  anchor_turn_id?: number | null;
  member: number;
  status: "queued" | "generating" | "ready" | "error" | "cancelled";
  origin: "auto" | "manual" | string;
  prompt?: string;
  negative?: string;
  focus?: string;
  focus_text?: string;
  width?: number;
  height?: number;
  seed?: number;
  /** Per-image generator overrides (0/absent = connection default). */
  steps?: number;
  cfg?: number;
  /** Original image id when this row is a regenerated variant. */
  variant_of?: number;
  provider?: string;
  model?: string;
  error?: string;
  created_at: number;
  updated_at: number;
}

/** One pull window of images plus its older-media cursor. */
export interface ImageWindow {
  images: ImageView[];
  has_more: boolean;
  next_before: number;
}

export interface ImageWindowQuery {
  before?: number;
  limit?: number;
  turn?: number;
}
