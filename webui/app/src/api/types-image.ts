// Image settings, rows, and pull windows.

export interface ImageSettings {
  image_connection: number;
  image_text_connection: number;
  image_style: string;
  focus: string;
  focus_text: string;
  max_tokens: number;
  max_turns: number;
  image_textgen_pre: string;
  image_textgen_post: string;
  image_focus_instructions?: Record<string, string>;
  image_width: number;
  image_height: number;
  image_steps: number;
  image_cfg: number;
  image_prompt: string;
  image_negativeprompt: string;
  /** Trust the configured HTTP proxy for provider result URLs (default off). */
  trust_proxy: boolean;
}

// Chat-level sparse image patch.
export type ImageSettingsPatch = Partial<ImageSettings> & {
  clear?: Array<keyof ImageSettings>;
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
