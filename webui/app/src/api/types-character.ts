// Character sheets, entries, and tagged entity galleries.

import type { LorebookScope, LorebookSpec } from "./types-lorebook";

export interface CharacterEntry {
  /** Prompt text; empty content never renders. */
  content?: string;
  enabled?: boolean;
  transient?: boolean;
  priority?: number;
  ignore_budget?: boolean;
  scope?: LorebookScope;
  turn_type?: "user" | "universe" | "any";
  match_turns?: number;
  match_token_window?: number;
  match_cooldown?: number;
  on_turn_count?: number;
  keyword?: { list: string[]; fuzzy?: boolean };
  score_match?: { k?: number; b?: number; tk?: number };
  probability?: number;
}

export interface ImageAsset {
  /** Stored file name (stable id). */
  file: string;
  /** Free-form tags such as `default`, `expression:happy`, `state:wounded`. */
  tags?: string[];
  /** Meta note; never prompt text. */
  note?: string;
}

/** One "Imagine" request for a character portrait or universe cover. */
export interface ImagineRequest {
  prompt?: string;
  negative?: string;
  style?: string;
  /** Extra tags for the resulting gallery asset. */
  tags?: string[];
  seed?: number;
}

/** One template scan result from POST /characters/reload. */
export interface CharacterTemplateReport {
  added: number;
  updated: number;
  duplicates: number;
  skipped: number;
  warnings?: string[];
}

/** One profile-scoped composer snippet. */
export interface QuickReply {
  name: string;
  text: string;
  /** Optional slash token (`/hi`); expanded by the composer at send time. */
  shortcut?: string;
  category?: string;
  position: number;
  created_at?: number;
  updated_at?: number;
}

export interface Character {
  id: number;
  name: string;
  note?: string;
  created_by?: string;
  version?: string;
  persona?: boolean;
  personality?: string;
  example?: string;
  description: CharacterEntry;
  notes: CharacterEntry;
  entries?: Record<string, LorebookSpec>;
  images?: ImageAsset[];
  tags?: string[];
  config?: Record<string, unknown>;
  source?: string;
  source_key?: string;
  created_at?: number;
  updated_at?: number;
  /** Decoded creation date (YYYY-MM-DD) from the name code. */
  created?: string;
}
