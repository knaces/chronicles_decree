// Party participants, triggers, generation settings, and live jobs.

export interface PacingControl {
  select: string[];
  index: number;
}

export interface PartyGeneration {
  single: string;
  single_sticky: string;
  group: string;
  group_sticky: string;
  post_instruct: string;
  post_instruct_piggyback: string;
}

export interface UniverseUserGeneration {
  header: string;
  footer: string;
  final_instruct: string;
}

export interface UniversePartyGeneration {
  pacing: PacingControl;
  header: string;
  footer: string;
  post_instruct: string;
  final_instruct: string;
  connection_id?: number;
}

export interface UniverseGeneration {
  user: UniverseUserGeneration;
  party: UniversePartyGeneration;
}

/** Sparse override shape (pacing may carry only an index). */
export interface UniverseGenerationOverride {
  user?: Partial<UniverseUserGeneration>;
  party?: Omit<Partial<UniversePartyGeneration>, "pacing"> & {
    pacing?: { select?: string[]; index?: number };
  };
}

export type PartyTriggerMode = "normal" | "sticky";

export interface PartySettings {
  enabled: boolean;
  trigger_mode: PartyTriggerMode;
  party_response: "grouped" | "individual" | "individual-turn";
  universe_response: "user" | "grouped" | "individual";
  sort: "position" | "random";
  group_connection: "party" | "chat";
  chain_limit: number;
  party_response_connection: number;
  party_generation_connection: number;
  /** Where party text is read: the party panel, the tail, or both. */
  display: "panel" | "last-reply" | "both";
  party_generation: PartyGeneration;
  universe_generation: UniverseGeneration;
}

/** Raw per-chat overrides (absent/0 = inherit profile/universe). */
export interface PartySettingsOverride {
  enabled?: boolean;
  trigger_mode?: PartyTriggerMode;
  party_response?: "grouped" | "individual" | "individual-turn";
  universe_response?: "user" | "grouped" | "individual";
  sort?: "position" | "random";
  group_connection?: "party" | "chat";
  chain_limit?: number;
  party_response_connection?: number;
  party_generation_connection?: number;
  display?: "panel" | "last-reply" | "both";
  party_generation?: Partial<PartyGeneration>;
  universe_generation?: UniverseGenerationOverride;
  clear?: string[];
}

export type PartyTurnBasis = "universe" | "round" | "any";

export interface PartyTurnTrigger {
  /** 0 = disabled, 1 = always, 2+ = fire every N turns. */
  every?: number;
  basis?: PartyTurnBasis;
}

export interface PartyProbabilityTrigger {
  /** 0..1 chance per turn. */
  chance?: number;
}

export interface PartyKeywordTrigger {
  keywords?: string[];
}

export interface PartyToggleTrigger {
  keywords?: string[];
  active?: boolean;
}

/** Concurrent triggers: any enabled trigger can make the member speak. */
export interface PartyTriggers {
  turn?: PartyTurnTrigger;
  probability?: PartyProbabilityTrigger;
  keywords?: PartyKeywordTrigger;
  toggle?: PartyToggleTrigger;
}

export interface PartyConfig {
  enabled?: boolean;
  triggers?: PartyTriggers;
  connection_id?: number;
  state?: Record<string, unknown>;
}

export interface PartyMember {
  id: number;
  persona: number;
  config?: PartyConfig;
}
export type PartyJobState = "queued" | "generating" | "done" | "error";

/** One live party/universe generation shown in the queue/manager. */
export interface PartyJob {
  member: number;
  name: string;
  state: PartyJobState;
  text: string;
  /** Provider "thinking" for this job (streamed, never part of the text). */
  reasoning?: string;
  error?: string;
}
