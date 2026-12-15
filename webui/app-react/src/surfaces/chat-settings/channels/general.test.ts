// The General channel (ui-remaining-surfaces.md 13 P5.5 D-5a-5): the value is the
// general block, the writer diffs against the loaded baseline and sends only the
// changed top-level keys, `scenario` never rides an untouched save, reset is three
// empty maps, and one Save is one `PATCH` plus one session invalidation.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatKeys } from "../../../chat/data/keys";
import { getChatQueryClient } from "../../../chat/data/query-client";
import { createFakeChatServer } from "../../../test/chat-server";
import type { FakeChatServer } from "../../../test/chat-server";
import { GENERAL_CHANNEL, generalChannel, generalPatch, resetTogglesValue } from "./general";
import type { GeneralValue } from "./general";

const CHAT = 12;

let server: FakeChatServer;
let session: Record<string, unknown>;
let client = getChatQueryClient();

function general(): GeneralValue {
  return {
    name: "Harbor",
    scenario: "storm",
    connection_id: 4,
    instructions: { tone: true },
    post_instructions: { avoid: false },
    promptbook: { style: true },
    promptbook_refs: ["style"],
  };
}

beforeEach(() => {
  client.clear();
  session = {
    id: CHAT,
    universe: "vessel",
    name: "Harbor",
    scenario: "storm",
    greeting_index: 2,
    connection_id: 4,
    instructions: { tone: true },
    post_instructions: { avoid: false },
    promptbook: { style: true },
    promptbook_refs: ["style"],
    created_at: 1,
    last_activity: 2,
    turns: 9,
  };
  server = createFakeChatServer();
  server.route(`/chats/${CHAT}`, (request) => {
    if (request.method === "PATCH") {
      // `UpdateSettings` answers SessionInfo: no `turns`, and never aliased.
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

describe("generalValueFrom", () => {
  it("projects the general block and defaults junk to empty", async () => {
    const channel = generalChannel(CHAT, { client });
    const loaded = await channel.load();
    expect(channel.id).toBe(GENERAL_CHANNEL);
    expect(loaded.token).toBe("");
    expect(loaded.value).toEqual(general());

    // The read shares the session key the chat page caches, so no second entry.
    expect(client.getQueryData(chatKeys.session(CHAT))).toBeDefined();
  });
});

describe("generalPatch", () => {
  it("sends only the changed top-level keys", () => {
    const base = general();
    expect(generalPatch(base, base)).toEqual({});

    expect(generalPatch(base, { ...base, name: "Harbor II" })).toEqual({ name: "Harbor II" });
    expect(generalPatch(base, { ...base, connection_id: 0 })).toEqual({ connection_id: 0 });
    expect(generalPatch(base, { ...base, promptbook_refs: ["style", "voice"] })).toEqual({
      promptbook_refs: ["style", "voice"],
    });
  });

  it("never sends a blank name and never re-sends an unchanged scenario", () => {
    const base = general();
    expect(generalPatch(base, { ...base, name: "   " })).toEqual({});
    expect(generalPatch(base, { ...base, scenario: "" })).toEqual({ scenario: "" });
    expect(generalPatch(base, { ...base, name: "", scenario: base.scenario })).toEqual({});
  });

  it("compares the toggle maps by value, not by reference", () => {
    const base = general();
    expect(generalPatch(base, { ...base, instructions: { tone: true } })).toEqual({});
    expect(generalPatch(base, { ...base, instructions: { tone: false } })).toEqual({
      instructions: { tone: false },
    });
  });

  it("resets with three empty maps", () => {
    const next = resetTogglesValue(general());
    expect(generalPatch(general(), next)).toEqual({
      instructions: {},
      post_instructions: {},
      promptbook: {},
    });
  });
});

describe("generalChannel", () => {
  it("writes once per save and invalidates the session without adopting the echo", async () => {
    const channel = generalChannel(CHAT, { client });
    const loaded = await channel.load();
    client.setQueryData(chatKeys.session(CHAT), { ...session, turns: 9 });

    const next: GeneralValue = { ...loaded.value, name: "Harbor II" };
    const echo = await channel.writer(next, loaded.token, { overwrite: false });

    expect(echo).toEqual({ value: next, token: "" });
    expect(writes()).toEqual([{ name: "Harbor II" }]);
    // C-13: the session row is re-read; the PATCH body never becomes the session.
    expect(client.getQueryState(chatKeys.session(CHAT))?.isInvalidated).toBe(true);
    expect(client.getQueryData(chatKeys.session(CHAT))).toMatchObject({ turns: 9 });
  });

  it("advances the baseline, so the next save sends only the new difference", async () => {
    const channel = generalChannel(CHAT, { client });
    const loaded = await channel.load();

    const renamed: GeneralValue = { ...loaded.value, name: "Harbor II" };
    await channel.writer(renamed, loaded.token, { overwrite: false });
    // Same value again: nothing to send, so no second request.
    await channel.writer(renamed, "", { overwrite: false });
    expect(writes()).toHaveLength(1);

    const rescened: GeneralValue = { ...renamed, scenario: "" };
    await channel.writer(rescened, "", { overwrite: false });
    expect(writes()[1]).toEqual({ scenario: "" });
  });

  it("sends the empty maps a reset produced in one PATCH", async () => {
    const channel = generalChannel(CHAT, { client });
    const loaded = await channel.load();
    const reset = resetTogglesValue(loaded.value);
    await channel.writer(reset, loaded.token, { overwrite: false });
    expect(writes()).toEqual([{ instructions: {}, post_instructions: {}, promptbook: {} }]);
  });

  it("re-captures the baseline on reload", async () => {
    const channel = generalChannel(CHAT, { client });
    await channel.load();
    session = { ...session, name: "Renamed elsewhere" };
    const reloaded = await channel.load();
    expect(reloaded.value.name).toBe("Renamed elsewhere");
    // The fresh baseline is the server row: an unchanged save writes nothing.
    await channel.writer(reloaded.value, reloaded.token, { overwrite: false });
    expect(writes()).toEqual([]);
  });
});
