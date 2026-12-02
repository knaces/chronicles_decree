import { describe, expect, it } from "vitest";
import type { PartyConfig, PartySettings } from "../api/types";
import {
  chatPartyPatch,
  effectiveParty,
  profileGenerationPatch,
  profilePartyPatch,
  settingsDraft,
  triggerConfig,
  triggerDraft,
  triggerSummary,
} from "./party";

// Shipped defaults pinned by the server test; the client no longer mirrors
// them at runtime.
const DEFAULT_PARTY_SETTINGS: PartySettings = {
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

function cfg(patch: Partial<PartyConfig> = {}): PartyConfig {
  return { ...patch };
}

describe("party trigger draft", () => {
  it("reads the modern concurrent triggers", () => {
    const draft = triggerDraft(
      cfg({
        connection_id: 4,
        triggers: {
          turn: { every: 3, basis: "universe" },
          probability: { chance: 0.25 },
          keywords: { keywords: ["Mira", "Doc"] },
          toggle: { keywords: ["storm"], active: true },
        },
      }),
    );
    expect(draft).toEqual({
      always: false,
      turnEvery: 3,
      turnBasis: "universe",
      probability: 25,
      keywords: "Mira, Doc",
      toggleKeywords: "storm",
      toggleActive: true,
      connectionId: 4,
    });
  });

  it("writes triggers and preserves unknown keys", () => {
    const next = triggerConfig(
      cfg({ state: { present: false } }),
      {
        always: false,
        turnEvery: 2,
        turnBasis: "round",
        probability: 150,
        keywords: " Mira ,, Doc ",
        toggleKeywords: "storm",
        toggleActive: false,
        connectionId: 0,
      },
    );
    expect(next.connection_id).toBeUndefined();
    expect(next.state).toEqual({ present: false });
    expect(next.triggers).toEqual({
      turn: { every: 2, basis: "round" },
      probability: { chance: 1 },
      keywords: { keywords: ["Mira", "Doc"] },
      toggle: { keywords: ["storm"], active: false },
    });
  });

  it("keeps a positive connection and clamps the counter", () => {
    const next = triggerConfig(cfg(), {
      always: false,
      turnEvery: -3,
      turnBasis: "any",
      probability: 0,
      keywords: "",
      toggleKeywords: "",
      toggleActive: false,
      connectionId: 7,
    });
    expect(next.connection_id).toBe(7);
    expect(next.triggers?.turn?.every).toBe(0);
  });

  it("preserves the stored no-trigger shape for an always-speaks save", () => {
    const draft = triggerDraft(cfg({ state: { present: false } }));
    expect(draft.always).toBe(true);
    const next = triggerConfig(cfg({ state: { present: false } }), { ...draft, connectionId: 3 });
    expect(next.triggers).toBeUndefined();
    expect(next.connection_id).toBe(3);
    expect(next.state).toEqual({ present: false });
  });
});

describe("party trigger summary", () => {
  it("summarizes triggers", () => {
    expect(triggerSummary(cfg({ triggers: { turn: { every: 1, basis: "round" } } }))).toBe("always");
    expect(
      triggerSummary(cfg({ triggers: { turn: { every: 2, basis: "universe" } } })),
    ).toBe("every 2 universe");
    expect(
      triggerSummary(
        cfg({
          triggers: {
            turn: { every: 0, basis: "any" },
            probability: { chance: 0.3 },
            keywords: { keywords: ["a", "b", "c"] },
          },
        }),
      ),
    ).toBe("30% · kw: a/b");
    expect(triggerSummary(cfg())).toBe("always");
    expect(triggerSummary(cfg({ triggers: {} }))).toBe("no triggers");
  });
});

describe("party settings draft", () => {
  const effective: PartySettings = {
    ...DEFAULT_PARTY_SETTINGS,
    party_response: "individual-turn",
    universe_response: "grouped",
    chain_limit: 8,
    universe_generation: {
      ...DEFAULT_PARTY_SETTINGS.universe_generation,
      party: {
        ...DEFAULT_PARTY_SETTINGS.universe_generation.party,
        pacing: { select: ["calm", "tense"], index: 1 },
      },
    },
  };

  it("shows effective selects and raw append/connection values", () => {
    const raw = {
      party_response_connection: 5,
      party_generation: { single: "APPEND" },
      universe_generation: {
        user: { footer: "TAIL" },
        party: { pacing: { index: 1 } },
      },
    };
    const draft = settingsDraft(raw, effective, raw);
    expect(draft.party_response).toBe("individual-turn");
    expect(draft.universe_response).toBe("grouped");
    expect(draft.chain_limit).toBe(8);
    expect(draft.response_connection).toBe(5);
    expect(draft.single).toBe("APPEND");
    expect(draft.user_footer).toBe("TAIL");
    expect(draft.pacing_index).toBe(1);
  });

  it("maps a draft to the per-chat patch", () => {
    const draft = settingsDraft({}, effective);
    const patch = chatPartyPatch({
      ...draft,
      party_response: "individual-turn",
      response_connection: 2,
      user_header: "u-header",
      party_footer: "p-footer",
      party_post_instruct: "p-post",
      party_final: "p-final",
    });
    expect(patch.party_response).toBe("individual-turn");
    expect(patch.party_response_connection).toBe(2);
    expect(patch.display).toBe("both");
    expect(patch.universe_generation?.user?.header).toBe("u-header");
    expect(patch.universe_generation?.party?.footer).toBe("p-footer");
    expect(patch.universe_generation?.party?.post_instruct).toBe("p-post");
    expect(patch.universe_generation?.party?.final_instruct).toBe("p-final");
  });

  it("keeps profile-only keys and splits generation from party", () => {
    const existing = { custom: 1 };
    const draft = settingsDraft(existing, effectiveParty(existing, {}, DEFAULT_PARTY_SETTINGS));
    const patch = profilePartyPatch({ ...draft, pacing_index: 1, party_post: "P" }, existing);
    expect(patch.custom).toBe(1);
    expect(patch.party_generation).toBeUndefined();
    expect(patch.universe_generation).toBeUndefined();
  });

  it("omits the universe connection from the profile generation block", () => {
    const draft = settingsDraft({}, effective);
    const patch = profileGenerationPatch({ ...draft, universe_party_connection: 9 });
    const universe = patch.universe_generation as {
      party: Record<string, unknown>;
    };
    expect(universe.party.connection_id).toBeUndefined();
    expect(universe.party.pacing).toEqual({ index: draft.pacing_index });
    expect(patch.party_generation).toBeDefined();
  });

  it("carries the party display mode through the draft and patch", () => {
    const effective: PartySettings = { ...DEFAULT_PARTY_SETTINGS, display: "panel" };
    const draft = settingsDraft({}, effective);
    expect(draft.display).toBe("panel");
    const patch = chatPartyPatch({ ...draft, display: "last-reply" });
    expect(patch.display).toBe("last-reply");
  });

  it("carries the trigger mode through the draft and patch", () => {
    const sticky: PartySettings = { ...DEFAULT_PARTY_SETTINGS, trigger_mode: "sticky" };
    const draft = settingsDraft({}, sticky);
    expect(draft.trigger_mode).toBe("sticky");
    expect(chatPartyPatch(draft).trigger_mode).toBe("sticky");
    expect(DEFAULT_PARTY_SETTINGS.trigger_mode).toBe("normal");
  });

  it("carries sticky and piggyback instruction appends", () => {
    const draft = settingsDraft(
      { party_generation: { single_sticky: "STICKY", post_instruct_piggyback: "PIGGY" } },
      DEFAULT_PARTY_SETTINGS,
    );
    expect(draft.single_sticky).toBe("STICKY");
    expect(draft.party_post_piggyback).toBe("PIGGY");
    const patch = chatPartyPatch({ ...draft, group_sticky: "GROUP STICKY" });
    expect(patch.party_generation?.single_sticky).toBe("STICKY");
    expect(patch.party_generation?.group_sticky).toBe("GROUP STICKY");
    expect(patch.party_generation?.post_instruct_piggyback).toBe("PIGGY");
  });

  it("distinguishes inherit-profile from the chat connection", () => {
    const effective: PartySettings = { ...DEFAULT_PARTY_SETTINGS };
    // Chat mode with no stored key shows "inherit profile" (-1).
    const inherit = settingsDraft({}, effective, {}, -1);
    expect(inherit.generation_connection).toBe(-1);
    const inheritPatch = chatPartyPatch(inherit);
    expect(inheritPatch.party_generation_connection).toBeUndefined();
    expect(inheritPatch.clear).toContain("party_generation_connection");

    // An explicit chat connection is 0 and is sent literally.
    const chatConn = settingsDraft({ party_generation_connection: 0 }, effective, {}, -1);
    expect(chatConn.generation_connection).toBe(0);
    const chatPatch = chatPartyPatch(chatConn);
    expect(chatPatch.party_generation_connection).toBe(0);
    expect(chatPatch.clear).toBeUndefined();
  });
});

describe("effectiveParty base layer", () => {
  it("inherits profile values and lets a raw patch win", () => {
    const base: PartySettings = {
      ...DEFAULT_PARTY_SETTINGS,
      display: "panel",
      party_generation: {
        ...DEFAULT_PARTY_SETTINGS.party_generation,
        single: "profile single",
        post_instruct: "profile post",
      },
      universe_generation: {
        ...DEFAULT_PARTY_SETTINGS.universe_generation,
        party: {
          ...DEFAULT_PARTY_SETTINGS.universe_generation.party,
          final_instruct: "profile final",
        },
      },
    };
    const inherited = effectiveParty({}, {}, base);
    expect(inherited.display).toBe("panel");
    expect(inherited.party_generation.single).toBe("profile single");
    expect(inherited.universe_generation.party.final_instruct).toBe("profile final");

    const edited = effectiveParty(
      { display: "both", party_generation: { single: "chat single" } },
      {},
      base,
    );
    expect(edited.display).toBe("both");
    expect(edited.party_generation.single).toBe("chat single");
    expect(edited.party_generation.post_instruct).toBe("profile post");
    expect(edited.universe_generation.party.final_instruct).toBe("profile final");
  });
});
