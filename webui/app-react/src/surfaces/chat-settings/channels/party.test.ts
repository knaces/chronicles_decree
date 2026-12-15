// The Party channel (ui-remaining-surfaces.md 13 P5.5 D-5a-7, contract row 11):
// the value is the effective chat party settings with the raw override layer for
// the append text, the patch builder answers `-1` with a `clear` pair, `0` with
// the chat-connection pair, derives `group_connection` from the picker (it has no
// control), and one Save is one full `{party}` block plus one session
// invalidation.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatKeys } from "../../../chat/data/keys";
import { getChatQueryClient } from "../../../chat/data/query-client";
import { createFakeChatServer } from "../../../test/chat-server";
import type { FakeChatServer } from "../../../test/chat-server";
import {
  INHERIT_CONNECTION,
  PARTY_CHANNEL,
  partyChannel,
  partyPacingOptions,
  partyPatch,
  partyValueFrom,
  validateParty,
} from "./party";
import type { PartyValue } from "./party";

const CHAT = 12;

let server: FakeChatServer;
let session: Record<string, unknown>;
let client = getChatQueryClient();

/** `chat.PartySettings` as `GET /chats/{id}` answers it (`session.party`). */
function effective(): Record<string, unknown> {
  return {
    enabled: true,
    trigger_mode: "normal",
    party_response: "grouped",
    universe_response: "user",
    sort: "position",
    group_connection: "party",
    chain_limit: 8,
    party_response_connection: 5,
    party_generation_connection: 5,
    display: "both",
    party_generation: {
      single: "base single",
      single_sticky: "base single sticky",
      group: "base group",
      group_sticky: "",
      post_instruct: "",
      post_instruct_piggyback: "",
    },
    universe_generation: {
      user: { header: "base header", footer: "", final_instruct: "" },
      party: {
        pacing: { select: ["slow", "fast"], index: 1 },
        header: "",
        footer: "",
        post_instruct: "",
        final_instruct: "",
        connection_id: 0,
      },
    },
  };
}

/** The raw chat override layer (`session.party_overrides`). */
function overrides(): Record<string, unknown> {
  return {
    party_generation: { single: "chat single" },
    universe_generation: { user: { header: "chat header" } },
    party_generation_connection: 0,
    party_response_connection: 0,
  };
}

function draftValue(extra: Partial<PartyValue> = {}): PartyValue {
  const base = partyValueFrom({ party: effective(), party_overrides: overrides() });
  if (base === null) throw new Error("the effective party block did not project");
  return { ...base, ...extra };
}

beforeEach(() => {
  client.clear();
  session = {
    id: CHAT,
    universe: "vessel",
    name: "Harbor",
    connection_id: 5,
    party: effective(),
    party_overrides: overrides(),
    created_at: 1,
    last_activity: 2,
    turns: 3,
  };
  server = createFakeChatServer();
  server.route(`/chats/${CHAT}`, (request) => {
    if (request.method === "PATCH") {
      session = { ...session, ...(request.body as Record<string, unknown>) };
      delete session.turns;
      return { body: session };
    }
    return { body: session };
  });
  server.route(`/chats/${CHAT}/party`, () => ({ body: { party: [] } }));
  vi.stubGlobal("fetch", server.fetch);
});

afterEach(() => {
  client.clear();
  vi.unstubAllGlobals();
});

function writes(): unknown[] {
  return server.requests
    .filter((request) => request.method === "PATCH")
    .map((request) => request.body);
}

describe("partyValueFrom", () => {
  it("shows the effective choices and the raw append text", () => {
    const value = partyValueFrom({ party: effective(), party_overrides: overrides() });
    expect(value).not.toBeNull();
    const row = value as PartyValue;
    // Selects, the switch, the limit, and the pacing are the resolved values.
    expect(row.enabled).toBe(true);
    expect(row.trigger_mode).toBe("normal");
    expect(row.party_response).toBe("grouped");
    expect(row.universe_response).toBe("user");
    expect(row.sort).toBe("position");
    expect(row.group_connection).toBe("party");
    expect(row.display).toBe("both");
    expect(row.chain_limit).toBe(8);
    expect(row.pacing_index).toBe(1);
    // Text boxes hold the chat's own append, never the inherited text.
    expect(row.single).toBe("chat single");
    expect(row.user_header).toBe("chat header");
    expect(row.group).toBe("");
    expect(row.single_sticky).toBe("");
    // One picker value for both stored connection keys.
    expect(row.generation_connection).toBe(0);
    expect(row.universe_party_connection).toBe(0);
  });

  it("reads an absent stored connection as inherit and a positive one as itself", () => {
    const inherited = partyValueFrom({ party: effective(), party_overrides: {} });
    expect(inherited?.generation_connection).toBe(INHERIT_CONNECTION);
    expect(inherited?.single).toBe("");

    const picked = partyValueFrom({
      party: effective(),
      party_overrides: { party_generation_connection: 9 },
    });
    expect(picked?.generation_connection).toBe(9);

    // A legacy row that stored only the response key still resolves.
    const legacy = partyValueFrom({
      party: effective(),
      party_overrides: { party_response_connection: 7 },
    });
    expect(legacy?.generation_connection).toBe(7);
  });

  it("answers null when the session carries no effective party block", () => {
    expect(partyValueFrom({})).toBeNull();
    expect(partyValueFrom(null)).toBeNull();
  });

  it("reads the server-owned pacing options", () => {
    expect(partyPacingOptions({ party: effective() })).toEqual(["slow", "fast"]);
    expect(partyPacingOptions({ party: { universe_generation: {} } })).toEqual([]);
    expect(partyPacingOptions(null)).toEqual([]);
  });
});

describe("partyPatch", () => {
  it("clears the connection pair when the picker inherits the profile", () => {
    const patch = partyPatch(draftValue({ generation_connection: INHERIT_CONNECTION }));
    expect(patch.clear).toEqual([
      "party_response_connection",
      "party_generation_connection",
    ]);
    expect(patch.party_response_connection).toBeUndefined();
    expect(patch.party_generation_connection).toBeUndefined();
    // Nothing is derived: the stored grouping switch stays what it was.
    expect(patch.group_connection).toBe("party");
  });

  it("writes both connection keys together for the chat connection", () => {
    const patch = partyPatch(
      draftValue({ generation_connection: 0, group_connection: "chat" }),
    );
    expect(patch.party_response_connection).toBe(0);
    expect(patch.party_generation_connection).toBe(0);
    expect(patch.clear).toBeUndefined();
    // 0 is the chat connection, not a chosen party connection: the stored
    // grouping switch is kept.
    expect(patch.group_connection).toBe("chat");
  });

  it("derives group_connection from a chosen connection", () => {
    const patch = partyPatch(
      draftValue({ generation_connection: 7, group_connection: "chat" }),
    );
    expect(patch.party_response_connection).toBe(7);
    expect(patch.party_generation_connection).toBe(7);
    expect(patch.group_connection).toBe("party");
  });

  it("sends the whole block, including both instruction sets", () => {
    const value = draftValue({
      chain_limit: 12,
      party_response: "individual",
      single: "chat single",
      single_sticky: "chat sticky",
      group: "chat group",
      group_sticky: "chat group sticky",
      party_post: "chat post",
      party_post_piggyback: "chat piggyback",
      user_header: "chat header",
      user_footer: "chat footer",
      user_final: "chat final",
      party_header: "reaction header",
      party_footer: "reaction footer",
      party_post_instruct: "reaction post",
      party_final: "reaction final",
      pacing_index: 1,
      universe_party_connection: 6,
    });
    const patch = partyPatch(value);
    expect(patch.chain_limit).toBe(12);
    expect(patch.party_response).toBe("individual");
    expect(patch.party_generation).toEqual({
      single: "chat single",
      single_sticky: "chat sticky",
      group: "chat group",
      group_sticky: "chat group sticky",
      post_instruct: "chat post",
      post_instruct_piggyback: "chat piggyback",
    });
    expect(patch.universe_generation).toEqual({
      user: { header: "chat header", footer: "chat footer", final_instruct: "chat final" },
      party: {
        pacing: { index: 1 },
        header: "reaction header",
        footer: "reaction footer",
        post_instruct: "reaction post",
        final_instruct: "reaction final",
        connection_id: 6,
      },
    });
  });
});

describe("validateParty", () => {
  it("rejects out-of-range limits and connection ids", () => {
    expect(validateParty(draftValue())).toBeNull();
    expect(validateParty(draftValue({ chain_limit: 0 }))).toEqual({
      chain_limit: "Use 1 to 32.",
    });
    expect(validateParty(draftValue({ chain_limit: 33 }))).toEqual({
      chain_limit: "Use 1 to 32.",
    });
    expect(validateParty(draftValue({ chain_limit: 4.5 }))).toEqual({
      chain_limit: "Use 1 to 32.",
    });
    expect(validateParty(draftValue({ generation_connection: -2 }))).toEqual({
      generation_connection: "Choose a connection, the chat connection, or inherit.",
    });
    expect(validateParty(draftValue({ universe_party_connection: -1 }))).toEqual({
      universe_party_connection: "Choose a connection or inherit the chat connection.",
    });
  });
});

describe("partyChannel", () => {
  it("loads from the shared session key and writes nothing", async () => {
    const channel = partyChannel(CHAT, { client });
    const loaded = await channel.load();
    expect(channel.id).toBe(PARTY_CHANNEL);
    expect(loaded.token).toBe("");
    expect(loaded.value.chain_limit).toBe(8);
    expect(client.getQueryData(chatKeys.session(CHAT))).toBeDefined();
    expect(writes()).toEqual([]);
  });

  it("sends one full party block and refreshes the session", async () => {
    const channel = partyChannel(CHAT, { client });
    const loaded = await channel.load();
    client.setQueryData(chatKeys.session(CHAT), { ...session, turns: 3 });

    const next: PartyValue = {
      ...loaded.value,
      single: "chat single only",
      generation_connection: INHERIT_CONNECTION,
    };
    const echo = await channel.writer(next, loaded.token, { overwrite: false });

    expect(echo).toEqual({ value: next, token: "" });
    const body = writes()[0] as Record<string, Record<string, unknown>>;
    expect(Object.keys(body)).toEqual(["party"]);
    expect(body.party.enabled).toBe(true);
    expect(body.party.party_generation).toMatchObject({ single: "chat single only" });
    expect(body.party.clear).toEqual([
      "party_response_connection",
      "party_generation_connection",
    ]);
    // C-13: the session row is re-read; the echo never becomes the cache.
    expect(client.getQueryState(chatKeys.session(CHAT))?.isInvalidated).toBe(true);
    expect(client.getQueryData(chatKeys.session(CHAT))).toMatchObject({ turns: 3 });
  });
});
