import type { Character } from "./types-character";
import type { LorebookSpec } from "./types-lorebook";
import type {
  InstructionSet,
  UniverseCard,
  UniverseCharacterCard,
  UniverseScenario,
} from "./types-universe";

export type GuidedDraftKind = "universe" | "character" | "scenario";

/** One validated guided draft. Exactly one of the payload fields is set. */
export interface GuidedCardResult {
  kind: GuidedDraftKind;
  /** Display name (the server strips any identity code). */
  name: string;
  universe?: UniverseCard;
  character?: Character;
  scenario?: UniverseScenario;
}

/** Card-level context for a scenario draft. */
export interface GuidedScenarioUniverse {
  name: string;
  note?: string;
  tags?: string[];
  example?: string;
  party_example?: string;
  instructions: InstructionSet[];
  post_instructions: InstructionSet[];
}

/**
 * The references sent for one scenario draft. The client applies the Include
 * Lore/Include Characters toggles and samples the examples, so the preview
 * and the generation request carry exactly the same data.
 */
export interface GuidedScenarioSource {
  universe: GuidedScenarioUniverse;
  lore?: Record<string, LorebookSpec>;
  characters?: UniverseCharacterCard[];
  examples?: UniverseScenario[];
  /** All instruction/post/scenario names, validation-only. */
  taken_names?: string[];
  include_lore?: boolean;
  include_characters?: boolean;
}

export interface GuidedPreviewSection {
  role: string;
  tokens: number;
}

/** Read-only token count for the exact guided payload. */
export interface GuidedPreview {
  tokens: number;
  encoding: string;
  /** The selected connection's chat.context_size (0 = unknown/unlimited). */
  context_size?: number;
  sections: GuidedPreviewSection[];
}
