// The History channel (ui-remaining-surfaces.md 13 P5.5 D-5a-6, contract row 13):
// five bounded fields over the chat's override layer, an out-of-range value is
// rejected before the write, `default_filter` returns to the inherited filter
// through `clear` (never an empty string), and a successful save invalidates the
// session, turns, and images.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatKeys } from "../../../chat/data/keys";
import { getChatQueryClient } from "../../../chat/data/query-client";
import { createFakeChatServer } from "../../../test/chat-server";
import type { FakeChatServer } from "../../../test/chat-server";
import {
  HISTORY_CHANNEL,
  HISTORY_FIELDS,
  HISTORY_KEYS,
  historyChannel,
  historyInherited,
  historyValueFrom,
  validateHistory,
} from "./history";
import { resetAllOverrides, resetOverride, setOverride, sparsePayload } from "./sparse";

const CHAT = 12;

let server: FakeChatServer;
let session: Record<string, unknown>;
let client = getChatQueryClient();

function inherited(): Record<string, unknown> {
  return {
    main_turns: 200,
    older_turns: 100,
    main_images: 50,
    older_images: 25,
    default_filter: "all",
  };
}

beforeEach(() => {
  client.clear();
  session = {
    id: CHAT,
    universe: "vessel",
    created_at: 1,
    last_activity: 2,
    turns: 3,
    history: inherited(),
    history_inherited: inherited(),
    history_overrides: { main_turns: 300 },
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

describe("HISTORY_FIELDS", () => {
  it("declares the five bounded fields", () => {
    // The table is grouped by section; the key list is the override-key order.
    expect([...HISTORY_FIELDS.map((field) => field.key)].sort()).toEqual(
      [...HISTORY_KEYS].sort(),
    );
    expect(HISTORY_KEYS).toHaveLength(5);
    const bounds = Object.fromEntries(
      HISTORY_FIELDS.filter((field) => field.control === "number").map((field) => [
        field.key,
        [field.min, field.max, field.step],
      ]),
    );
    expect(bounds).toEqual({
      main_turns: [50, 500, 10],
      main_images: [10, 200, 10],
      older_turns: [25, 500, 10],
      older_images: [10, 200, 10],
    });
    const filter = HISTORY_FIELDS.find((field) => field.key === "default_filter");
    expect(filter?.options?.map((option) => option.value)).toEqual([
      "all",
      "user",
      "assistant",
      "party",
      "universe",
    ]);
  });
});

describe("historyValueFrom", () => {
  it("seeds the owned override keys and nothing the tab does not control", () => {
    const value = historyValueFrom({
      history_overrides: { main_turns: 300, default_filter: "user", junk: 1 },
    });
    expect(value).toEqual({ values: { main_turns: 300, default_filter: "user" }, clear: [] });
    expect(historyValueFrom({}).values).toEqual({});
    expect(sparsePayload(historyValueFrom({}))).toBeNull();
  });

  it("reads the inherited layer, falling back to the effective block", () => {
    expect(historyInherited({ history_inherited: { main_turns: 120 } })).toEqual({
      main_turns: 120,
    });
    expect(historyInherited({ history: { main_turns: 90 } })).toEqual({ main_turns: 90 });
    expect(historyInherited({})).toEqual({});
  });
});

describe("validateHistory", () => {
  it("accepts in-range values and rejects everything outside the server bounds", () => {
    expect(validateHistory({ values: {}, clear: [] })).toBeNull();
    expect(
      validateHistory({
        values: { main_turns: 50, older_turns: 500, main_images: 10, older_images: 200 },
        clear: [],
      }),
    ).toBeNull();
    expect(validateHistory({ values: { main_turns: 40 }, clear: [] })).toEqual({
      main_turns: "Use 50 to 500.",
    });
    expect(validateHistory({ values: { main_turns: 510 }, clear: [] })).toEqual({
      main_turns: "Use 50 to 500.",
    });
    expect(validateHistory({ values: { older_turns: 10 }, clear: [] })).toEqual({
      older_turns: "Use 25 to 500.",
    });
    expect(validateHistory({ values: { older_images: 5 }, clear: [] })).toEqual({
      older_images: "Use 10 to 200.",
    });
    // A decimal is not a turn count.
    expect(validateHistory({ values: { main_images: 12.5 }, clear: [] })).toEqual({
      main_images: "Use a whole number.",
    });
    expect(validateHistory({ values: { default_filter: "system" }, clear: [] })).toEqual({
      default_filter: "Choose one of the listed filters.",
    });
  });
});

describe("default_filter clearing", () => {
  it("returns the inherited filter through clear, never an empty string", () => {
    const seeded = historyValueFrom({ history_overrides: { default_filter: "party" } });
    const chosen = setOverride(seeded, "default_filter", "user");
    expect(chosen.values).toEqual({ default_filter: "user" });

    const back = resetOverride(chosen, "default_filter");
    expect(back.values).toEqual({});
    expect(sparsePayload(back)).toEqual({ clear: ["default_filter"] });

    // Reset-all has the same shape and names every field.
    expect(sparsePayload(resetAllOverrides(HISTORY_KEYS))).toEqual({
      clear: [...HISTORY_KEYS],
    });
  });
});

describe("historyChannel", () => {
  it("loads the override layer from the shared session key", async () => {
    const channel = historyChannel(CHAT, { client });
    const loaded = await channel.load();
    expect(channel.id).toBe(HISTORY_CHANNEL);
    expect(loaded.value.values).toEqual({ main_turns: 300 });
    expect(writes()).toEqual([]);
  });

  it("saves the sparse block and refreshes session, turns, and images", async () => {
    const channel = historyChannel(CHAT, { client });
    const loaded = await channel.load();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const next = setOverride(loaded.value, "default_filter", "assistant");
    await channel.writer(next, loaded.token, { overwrite: false });

    expect(writes()).toEqual([
      { history: { main_turns: 300, default_filter: "assistant" } },
    ]);
    const keys = invalidate.mock.calls.map(([arg]) => arg?.queryKey);
    expect(keys).toEqual([
      chatKeys.session(CHAT),
      chatKeys.turns(CHAT),
      chatKeys.images(CHAT),
    ]);
    invalidate.mockRestore();
  });

  it("sends a clear-only block for reset-all", async () => {
    const channel = historyChannel(CHAT, { client });
    const loaded = await channel.load();
    await channel.writer(resetAllOverrides(HISTORY_KEYS), loaded.token, { overwrite: false });
    expect(writes()).toEqual([{ history: { clear: [...HISTORY_KEYS] } }]);
  });
});
