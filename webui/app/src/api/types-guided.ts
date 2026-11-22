import type { Character } from "./types-character";
import type { UniverseCard } from "./types-universe";

/** One validated guided draft. Exactly one of universe/character is set. */
export interface GuidedCardResult {
  kind: "universe" | "character";
  /** Display name (the server strips any identity code). */
  name: string;
  universe?: UniverseCard;
  character?: Character;
}
