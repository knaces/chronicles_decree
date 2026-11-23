// Pure party configuration helpers shared by the party panel, the profile
// settings screen, and the trigger modal. Keeping the parsing/migration and
// payload building here means both editors produce the same shape.
import type {
  DraftState,
  PartyConfig,
  PartyGeneration,
  PartySettings,
  PartySettingsOverride,
  PartyTriggerMode,
  PartyTurnBasis,
  UniverseGeneration,
} from "../api/types";

/** Form view of one member's concurrent triggers. */
export interface TriggerDraft {
  /** No trigger set at all: the member always speaks (presence-independent). */
  always: boolean;
  turnEvery: number;
  turnBasis: PartyTurnBasis;
  probability: number;
  keywords: string;
  toggleKeywords: string;
  toggleActive: boolean;
  connectionId: number;
}

export function splitKeywords(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Reads a member's stored config into the trigger form, migrating the legacy
 * single `trigger`/`probability`/`keywords` shape when `triggers` is absent.
 */
export function triggerDraft(cfg: PartyConfig): TriggerDraft {
  const triggers = cfg.triggers;
  return {
    always: !triggers,
    turnEvery: triggers?.turn?.every ?? 1,
    turnBasis: triggers?.turn?.basis ?? "round",
    probability: Math.round((triggers?.probability?.chance ?? 0) * 100),
    keywords: (triggers?.keywords?.keywords ?? []).join(", "),
    toggleKeywords: (triggers?.toggle?.keywords ?? []).join(", "),
    toggleActive: triggers?.toggle?.active ?? false,
    connectionId: cfg.connection_id ?? 0,
  };
}

/**
 * Applies the trigger form to a member config. Unknown keys are preserved;
 * connection id 0 means "inherit".
 */
export function triggerConfig(cfg: PartyConfig, draft: TriggerDraft): PartyConfig {
  const next: PartyConfig = { ...cfg };
  if (draft.always) {
    // Preserve the stored "no trigger set" shape: in sticky mode an explicit
    // every:1 would wrongly gate the member on presence.
    delete next.triggers;
  } else {
    next.triggers = {
      turn: {
        every: Math.max(0, Math.trunc(draft.turnEvery) || 0),
        basis: draft.turnBasis,
      },
      probability: {
        chance: Math.min(100, Math.max(0, draft.probability)) / 100,
      },
      keywords: { keywords: splitKeywords(draft.keywords) },
      toggle: {
        keywords: splitKeywords(draft.toggleKeywords),
        active: draft.toggleActive,
      },
    };
  }
  if (draft.connectionId > 0) next.connection_id = draft.connectionId;
  else delete next.connection_id;
  return next;
}

export function basisLabel(basis?: PartyTurnBasis): string {
  switch (basis) {
    case "universe":
      return "universe";
    case "round":
      return "round";
    default:
      return "any turn";
  }
}

/** One-line roster summary of a member's triggers. */
export function triggerSummary(cfg: PartyConfig): string {
  const triggers = cfg.triggers;
  if (!triggers) {
    return "always";
  }
  const parts: string[] = [];
  if (triggers.turn?.every) {
    parts.push(
      triggers.turn.every === 1
        ? "always"
        : `every ${triggers.turn.every} ${basisLabel(triggers.turn.basis)}`,
    );
  }
  if ((triggers.probability?.chance ?? 0) > 0) {
    parts.push(`${Math.round((triggers.probability?.chance ?? 0) * 100)}%`);
  }
  if (triggers.keywords?.keywords?.length) {
    parts.push(`kw: ${triggers.keywords.keywords.slice(0, 2).join("/")}`);
  }
  if (triggers.toggle?.active) {
    parts.push("toggled on");
  } else if (triggers.toggle?.keywords?.length) {
    parts.push("toggle ready");
  }
  return parts.join(" · ") || "no triggers";
}

/** The generation defaults every layer falls back to. */
export const DEFAULT_PARTY_SETTINGS: PartySettings = {
  enabled: true,
  trigger_mode: "normal",
  party_response: "grouped",
  universe_response: "user",
  sort: "position",
  group_connection: "party",
  chain_limit: 4,
  party_response_connection: 0,
  party_generation_connection: 0,
  display: "both",
  party_generation: {
    single: "",
    single_sticky: "",
    group: "",
    group_sticky: "",
    post_instruct: "",
    post_instruct_piggyback: "",
  },
  universe_generation: {
    user: { header: "", footer: "", final_instruct: "" },
    party: {
      pacing: { select: [], index: 0 },
      header: "",
      footer: "",
      post_instruct: "",
      final_instruct: "",
      connection_id: 0,
    },
  },
};

/** Form values for the shared party-settings editor. */
export interface PartySettingsDraft {
  enabled: boolean;
  trigger_mode: PartyTriggerMode;
  party_response: PartySettings["party_response"];
  universe_response: PartySettings["universe_response"];
  sort: PartySettings["sort"];
  group_connection: PartySettings["group_connection"];
  display: PartySettings["display"];
  chain_limit: number;
  response_connection: number;
  generation_connection: number;
  single: string;
  single_sticky: string;
  group: string;
  group_sticky: string;
  party_post: string;
  party_post_piggyback: string;
  user_header: string;
  user_footer: string;
  user_final: string;
  party_header: string;
  party_footer: string;
  party_post_instruct: string;
  party_final: string;
  pacing_index: number;
  universe_party_connection: number;
}

/** Layers a raw stored patch over the defaults into a full settings view. */
export function effectiveParty(
  raw: Record<string, unknown> = {},
  generation: Record<string, unknown> = {},
): PartySettings {
  const merged: PartySettings = {
    ...DEFAULT_PARTY_SETTINGS,
    ...(raw as Partial<PartySettings>),
  };
  const pg = (generation["party_generation"] ?? raw["party_generation"] ?? {}) as Partial<PartyGeneration>;
  const ug = (generation["universe_generation"] ?? raw["universe_generation"] ?? {}) as Partial<UniverseGeneration>;
  merged.party_generation = { ...DEFAULT_PARTY_SETTINGS.party_generation, ...pg };
  merged.universe_generation = {
    user: { ...DEFAULT_PARTY_SETTINGS.universe_generation.user, ...(ug.user ?? {}) },
    party: {
      ...DEFAULT_PARTY_SETTINGS.universe_generation.party,
      ...(ug.party ?? {}),
      pacing: {
        ...DEFAULT_PARTY_SETTINGS.universe_generation.party.pacing,
        ...(ug.party?.pacing ?? {}),
      },
    },
  };
  return merged;
}

function rawString(raw: Record<string, unknown>, key: string): string {
  const value = raw[key];
  return value === undefined || value === null ? "" : String(value);
}

function rawNumber(raw: Record<string, unknown>, key: string): number {
  const value = Number(raw[key]);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function rawHas(raw: Record<string, unknown>, key: string): boolean {
  return raw[key] !== undefined && raw[key] !== null;
}

/**
 * Builds editor values. Selects/checkboxes show the effective settings while
 * text boxes and connection pickers show the raw stored patch (so appends
 * start empty and 0 means inherit).
 */
export function settingsDraft(
  raw: Record<string, unknown> = {},
  effective: PartySettings = DEFAULT_PARTY_SETTINGS,
  generation: Record<string, unknown> = {},
  inheritConnection = 0,
): PartySettingsDraft {
  const pg = (generation["party_generation"] ?? raw["party_generation"] ?? {}) as Record<string, unknown>;
  const ug = (generation["universe_generation"] ?? raw["universe_generation"] ?? {}) as Record<string, unknown>;
  const user = (ug["user"] ?? {}) as Record<string, unknown>;
  const party = (ug["party"] ?? {}) as Record<string, unknown>;
  const pacing = (party["pacing"] ?? {}) as Record<string, unknown>;
  // One party connection drives both the single-member and grouped calls; the
  // method only changes how the model is asked, so the editor shows one value.
  // An absent chat key means "inherit profile" (-1); 0 means the chat
  // connection. Profile mode has no layer above it, so 0 is the floor.
  const storedParty =
    rawHas(raw, "party_generation_connection") || rawHas(raw, "party_response_connection");
  const partyConnection = storedParty
    ? rawNumber(raw, "party_generation_connection") || rawNumber(raw, "party_response_connection")
    : inheritConnection;
  return {
    enabled: effective.enabled,
    trigger_mode: effective.trigger_mode ?? "normal",
    party_response: effective.party_response,
    universe_response: effective.universe_response,
    sort: effective.sort,
    group_connection: effective.group_connection,
    display: effective.display,
    chain_limit: effective.chain_limit,
    response_connection: partyConnection,
    generation_connection: partyConnection,
    single: rawString(pg, "single"),
    single_sticky: rawString(pg, "single_sticky"),
    group: rawString(pg, "group"),
    group_sticky: rawString(pg, "group_sticky"),
    party_post: rawString(pg, "post_instruct"),
    party_post_piggyback: rawString(pg, "post_instruct_piggyback"),
    user_header: rawString(user, "header"),
    user_footer: rawString(user, "footer"),
    user_final: rawString(user, "final_instruct"),
    party_header: rawString(party, "header"),
    party_footer: rawString(party, "footer"),
    party_post_instruct: rawString(party, "post_instruct"),
    party_final: rawString(party, "final_instruct"),
    pacing_index:
      pacing["index"] === undefined ? effective.universe_generation.party.pacing.index : Number(pacing["index"]) || 0,
    universe_party_connection: rawNumber(party, "connection_id"),
  };
}

/** Draft -> per-chat `party` patch (the full object the server merges). */
export function chatPartyPatch(draft: PartySettingsDraft): PartySettingsOverride {
  const patch: PartySettingsOverride = {
    enabled: draft.enabled,
    trigger_mode: draft.trigger_mode,
    party_response: draft.party_response,
    universe_response: draft.universe_response,
    sort: draft.sort,
    // A chosen party connection always means "use that connection" rather than
    // the legacy chat/party grouping switch.
    group_connection: draft.generation_connection > 0 ? "party" : draft.group_connection,
    display: draft.display,
    chain_limit: draft.chain_limit,
    party_generation: {
      single: draft.single,
      single_sticky: draft.single_sticky,
      group: draft.group,
      group_sticky: draft.group_sticky,
      post_instruct: draft.party_post,
      post_instruct_piggyback: draft.party_post_piggyback,
    },
    universe_generation: {
      user: {
        header: draft.user_header,
        footer: draft.user_footer,
        final_instruct: draft.user_final,
      },
      party: {
        pacing: { index: draft.pacing_index },
        header: draft.party_header,
        footer: draft.party_footer,
        post_instruct: draft.party_post_instruct,
        final_instruct: draft.party_final,
        connection_id: draft.universe_party_connection,
      },
    },
  };
  // -1 means "inherit the profile default": omit the keys and clear any stored
  // override. 0 is an explicit "use the chat connection".
  if (draft.generation_connection < 0) {
    patch.clear = ["party_response_connection", "party_generation_connection"];
  } else {
    patch.party_response_connection = draft.response_connection;
    patch.party_generation_connection = draft.generation_connection;
  }
  return patch;
}

/** The live party draft for one member (committed turns live in history). */
export function partyDraftFor(drafts: Record<string, DraftState>, memberId: number): DraftState | null {
  return (
    Object.values(drafts).find(
      (draft) => draft.kind === "party" && draft.owner_member === memberId && draft.total > 0,
    ) ?? null
  );
}

/** Draft -> profile `config.party` patch (structural settings only). */
export function profilePartyPatch(
  draft: PartySettingsDraft,
  existing: Record<string, unknown> = {},
): Record<string, unknown> {
  const {
    party_generation: _pg,
    universe_generation: _ug,
    party_response_connection: _response,
    party_generation_connection: _generation,
    ...rest
  } = chatPartyPatch(draft);
  // Profile connection defaults live in user.config.connections, not config.party.
  return { ...existing, ...rest };
}

/**
 * Draft -> top-level profile generation blocks. The server resolves these
 * separately from the structural `party` object.
 */
export function profileGenerationPatch(draft: PartySettingsDraft): Record<string, unknown> {
  const patch = chatPartyPatch(draft);
  return {
    party_generation: patch.party_generation,
    universe_generation: patch.universe_generation,
  };
}
