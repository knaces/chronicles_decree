// Universe cards, summaries, instruction sets, and scenarios.

import type { CharacterEntry, ImageAsset } from "./types-character";
import type { LorebookSpec } from "./types-lorebook";
import type { RegexRuleSet } from "./types-settings";

export interface UniverseSummary {
  name: string;
  note?: string;
  created_by?: string;
  version?: string;
  tags?: string[];
  instruction_sets: number;
  scenarios: number;
  source?: "user" | "template";
  /** Default cover file name (first gallery asset). */
  image?: string;
  /** Decoded creation date (YYYY-MM-DD) from the name code. */
  created?: string;
}

export interface InstructionSet {
  name: string;
  note?: string;
  instructions: string;
  default_toggle?: boolean;
  /** Always on; per-chat toggles cannot disable it. */
  required?: boolean;
  /** Generation surfaces this set applies to; empty means all. */
  scope?: string[];
}

export interface UniverseScenario {
  name: string;
  note?: string;
  instruction?: string;
  post_instruction?: string;
  image_style?: string;
  /** Generation surfaces the instruction and post instruction apply to. */
  scope?: string[];
  first_messages?: string[];
}

export interface UniverseCard {
  name: string;
  note?: string;
  created_by?: string;
  version?: string;
  tags?: string[];
  example?: string;
  party_example?: string;
  instructions?: InstructionSet[];
  post_instructions?: InstructionSet[];
  scenarios?: UniverseScenario[];
  characters?: UniverseCharacterCard[];
  lorebook?: Record<string, LorebookSpec>;
  images?: ImageAsset[];
  regex?: RegexRuleSet;
}

/**
 * One character sheet shipped inside a universe folder
 * (`characters/<key>.json`). It is the global sheet shape without a database
 * id or gallery; `key` is the stable file stem.
 */
export interface UniverseCharacterCard {
  key: string;
  name: string;
  note?: string;
  created_by?: string;
  version?: string;
  tags?: string[];
  persona?: boolean;
  personality?: string;
  example?: string;
  description: CharacterEntry;
  notes: CharacterEntry;
  entries?: Record<string, LorebookSpec>;
  config?: Record<string, unknown>;
}

/** Paired result of a character-card write. */
export interface UniverseCharacterResponse {
  universe: UniverseCard;
  character: UniverseCharacterCard;
}
