import type { Character } from "./types-character";
import type { LorebookSpec } from "./types-lorebook";
import type {
  InstructionSet,
  UniverseCard,
  UniverseCharacterCard,
  UniverseScenario,
} from "./types-universe";

export type GuidedDraftKind = "universe" | "character" | "scenario" | "greeting";

/** One validated guided draft. Exactly one payload field is set. */
export interface GuidedCardResult {
  kind: GuidedDraftKind;
  /** Display name (the server strips any identity code); absent for greeting sets. */
  name?: string;
  universe?: UniverseCard;
  character?: Character;
  scenario?: UniverseScenario;
  greetings?: string[];
}

/** Card-level context for a scenario or greeting draft. */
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
  /** Ask for the scenario shape only; the greeting scope fills first_messages. */
  omit_greetings?: boolean;
}

/** Context for one greeting set. */
export interface GuidedGreetingSource {
  universe: GuidedScenarioUniverse;
  scenario: UniverseScenario;
  lore?: Record<string, LorebookSpec>;
  characters?: UniverseCharacterCard[];
  existing?: string[];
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

/** One editable guide. `custom` marks a profile override of the seeded copy. */
export interface GuidedScopeGuide {
  kind: "universe" | "scenario" | "greeting";
  template: string;
  schema: string;
  custom: boolean;
}

export interface GuidedDocEntry {
  name: string;
  description: string;
}

export interface GuidedScopeDoc {
  kind: GuidedDraftKind;
  variables: GuidedDocEntry[];
  flags: GuidedDocEntry[];
}

/** Server-owned template reference shown while editing a guide. */
export interface GuidedCatalog {
  marker: string;
  macros: GuidedDocEntry[];
  scopes: GuidedScopeDoc[];
}

export interface GuidedView {
  catalog: GuidedCatalog;
  scopes: GuidedScopeGuide[];
}

/** One guided request. Per-run template/schema overrides are optional. */
export interface GuidedRequest {
  kind: GuidedDraftKind;
  input: string;
  connection_id: number;
  scenario?: GuidedScenarioSource;
  greeting?: GuidedGreetingSource;
  /** Unsaved wizard edits; the profile guide is used when omitted. */
  template?: string;
  schema?: string;
}
