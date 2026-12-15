// The Regex channel (ui-remaining-surfaces.md 13 P5.5 D-5a-8, contract row 14):
// card rules before profile rules per side, the chat's disable list as the only
// value, an id-less rule never togglable, one whole-array write, and no rule
// editing on this path.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatKeys } from "../../../chat/data/keys";
import { getChatQueryClient } from "../../../chat/data/query-client";
import { createFakeChatServer } from "../../../test/chat-server";
import type { FakeChatServer } from "../../../test/chat-server";
import {
  REGEX_CHANNEL,
  regexChannel,
  regexRows,
  regexSetFrom,
  regexValueFrom,
  profileRegexSet,
  ruleEnabled,
  toggleRule,
} from "./regex";

const CHAT = 12;

let server: FakeChatServer;
let client = getChatQueryClient();
let session: Record<string, unknown>;

beforeEach(() => {
  client.clear();
  session = {
    id: CHAT,
    universe: "vessel",
    created_at: 1,
    last_activity: 2,
    turns: 3,
    regex_disabled: ["profile-one"],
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

const CARD_SET = {
  from_provider: [
    { id: "card-from", name: "Card response", note: "rewrites", find: "a", replace: "b" },
    { name: "Card draft" },
  ],
  to_provider: [{ id: "card-to", name: "Card request", find: "c", replace: "d" }],
};

const PROFILE_SET = {
  from_provider: [{ id: "profile-from", name: "Profile response", find: "e", replace: "f" }],
  to_provider: [{ id: "profile-to", name: "Profile request", find: "g", replace: "h" }],
};

describe("regexRows", () => {
  it("merges card rules before profile rules, grouped from then to", () => {
    const rows = regexRows(regexSetFrom(CARD_SET), regexSetFrom(PROFILE_SET));
    expect(rows.map((row) => `${row.side}:${row.source}:${row.rule.id ?? "none"}`)).toEqual([
      "from_provider:card:card-from",
      "from_provider:card:none",
      "from_provider:profile:profile-from",
      "to_provider:card:card-to",
      "to_provider:profile:profile-to",
    ]);
  });

  it("normalizes junk sides and reads the profile layer from user.config.regex", () => {
    expect(regexSetFrom({ from_provider: "nope", to_provider: [{ name: "kept" }, 4] })).toEqual({
      from_provider: [],
      to_provider: [{ name: "kept" }],
    });
    expect(profileRegexSet({ config: { regex: PROFILE_SET } })).toEqual(regexSetFrom(PROFILE_SET));
    expect(profileRegexSet({})).toEqual({ from_provider: [], to_provider: [] });
  });
});

describe("regexValueFrom", () => {
  it("reads a unique id list and nothing else", () => {
    expect(regexValueFrom({ regex_disabled: ["b", "b", "", 3, "a"] })).toEqual({
      disabled: ["b", "a"],
    });
    expect(regexValueFrom({})).toEqual({ disabled: [] });
  });
});

describe("ruleEnabled and toggleRule", () => {
  it("derives enabled from the disable list, and an id-less rule is never disabled", () => {
    expect(ruleEnabled([], "a")).toBe(true);
    expect(ruleEnabled(["a"], "a")).toBe(false);
    expect(ruleEnabled(["a"], "b")).toBe(true);
    expect(ruleEnabled(["a"], undefined)).toBe(true);
    expect(ruleEnabled(["a"], "")).toBe(true);
  });

  it("rebuilds the whole array on one toggle", () => {
    expect(toggleRule({ disabled: ["a"] }, "b", false)).toEqual({ disabled: ["a", "b"] });
    expect(toggleRule({ disabled: ["a", "b"] }, "a", true)).toEqual({ disabled: ["b"] });
    expect(toggleRule({ disabled: [] }, "a", false)).toEqual({ disabled: ["a"] });
  });
});

describe("regexChannel", () => {
  it("loads the chat's disable list from the shared session key", async () => {
    const channel = regexChannel(CHAT, { client });
    const loaded = await channel.load();
    expect(channel.id).toBe(REGEX_CHANNEL);
    expect(loaded.value).toEqual({ disabled: ["profile-one"] });
    expect(writes()).toEqual([]);
  });

  it("writes the whole regex_disabled array once and refreshes the session", async () => {
    const channel = regexChannel(CHAT, { client });
    const loaded = await channel.load();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    await channel.writer(toggleRule(loaded.value, "card-to", false), loaded.token, {
      overwrite: false,
    });

    expect(writes()).toEqual([{ regex_disabled: ["profile-one", "card-to"] }]);
    expect(invalidate.mock.calls.map(([arg]) => arg?.queryKey)).toEqual([
      chatKeys.session(CHAT),
    ]);
    invalidate.mockRestore();
  });

  it("sends no rule body: the disable list is the only chat-scope regex field", async () => {
    const channel = regexChannel(CHAT, { client });
    const loaded = await channel.load();
    await channel.writer({ disabled: [] }, loaded.token, { overwrite: false });
    const [patch] = writes() as Record<string, unknown>[];
    expect(Object.keys(patch)).toEqual(["regex_disabled"]);
  });
});
