// The Compression channel (ui-remaining-surfaces.md 13 P5.5 D-5a-9, contract row
// 15): ten fields in two sparse blocks, the profile compressor as the inherited
// hint, server bounds re-checked before the write, one `{context, compressor}`
// PATCH, and no profile write anywhere.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatKeys } from "../../../chat/data/keys";
import { getChatQueryClient } from "../../../chat/data/query-client";
import { createFakeChatServer } from "../../../test/chat-server";
import type { FakeChatServer } from "../../../test/chat-server";
import {
  COMPRESSION_CHANNEL,
  COMPRESSION_FIELDS,
  COMPRESSOR_KEYS,
  CONTEXT_KEYS,
  compressionChannel,
  compressionIsEmpty,
  compressionPatch,
  compressionValueFrom,
  inheritedText,
  profileCompressor,
  resetCompressionValue,
  validateCompression,
} from "./compression";
import { resetOverride, setOverride, sparsePayload } from "./sparse";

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
    context: { max_tokens: 32_000 },
    compressor: { enabled: false, rate: 0, model: "Xenova/distilroberta-base" },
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
  server.route("/user", () => ({ body: { config: {} } }));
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

const PROFILE = {
  enabled: true,
  rate: 0.65,
  keepTurns: 4,
  minChars: 80,
  chunkSize: 256,
  chunkOverlap: 10,
  model: "Xenova/distilroberta-base",
  quantize: "q8",
};

describe("COMPRESSION_FIELDS", () => {
  it("declares ten fields in two blocks, five of them under Advanced", () => {
    expect(COMPRESSION_FIELDS).toHaveLength(10);
    expect(COMPRESSION_FIELDS.filter((field) => field.block === "context")).toHaveLength(2);
    expect(COMPRESSION_FIELDS.filter((field) => field.block === "compressor")).toHaveLength(8);
    expect(COMPRESSION_FIELDS.filter((field) => field.advanced === true)).toHaveLength(5);
    expect(COMPRESSION_FIELDS.map((field) => field.key)).toEqual([
      "max_tokens",
      "rebuild_turns",
      "enabled",
      "rate",
      "keep_turns",
      "min_chars",
      "chunk_size",
      "chunk_overlap",
      "model",
      "quantize",
    ]);
    expect([...CONTEXT_KEYS, ...COMPRESSOR_KEYS]).toEqual(
      COMPRESSION_FIELDS.map((field) => field.key),
    );
    const rate = COMPRESSION_FIELDS.find((field) => field.key === "rate");
    expect([rate?.min, rate?.max, rate?.step, rate?.decimal]).toEqual([0, 1, 0.05, true]);
    const overlap = COMPRESSION_FIELDS.find((field) => field.key === "chunk_overlap");
    expect([overlap?.min, overlap?.max]).toEqual([0, 30]);
    const chunk = COMPRESSION_FIELDS.find((field) => field.key === "chunk_size");
    expect(chunk?.options?.map((option) => option.value)).toEqual(["128", "256", "512"]);
  });
});

describe("compressionValueFrom", () => {
  it("seeds only the owned keys of both blocks", () => {
    const value = compressionValueFrom({
      context: { max_tokens: 9000, other: 1 },
      compressor: { enabled: false, rate: 0, model: "m", ignored: true },
    });
    expect(value.context).toEqual({ values: { max_tokens: 9000 }, clear: [] });
    expect(value.compressor).toEqual({
      values: { enabled: false, rate: 0, model: "m" },
      clear: [],
    });
    expect(compressionValueFrom({})).toEqual({
      context: { values: {}, clear: [] },
      compressor: { values: {}, clear: [] },
    });
    expect(compressionIsEmpty(compressionValueFrom({}))).toBe(true);
    expect(compressionPatch(compressionValueFrom({}))).toBeNull();
  });
});

describe("profileCompressor and inheritedText", () => {
  it("reads the profile's camelCase compressor keys", () => {
    expect(profileCompressor({ config: { compressor: PROFILE } })).toEqual(PROFILE);
    expect(profileCompressor({ config: { compressor: { rate: "x", keepTurns: NaN } } })).toEqual(
      {},
    );
    expect(profileCompressor({})).toEqual({});
  });

  it("names the profile value, or inherit when there is none", () => {
    const profile = profileCompressor({ config: { compressor: PROFILE } });
    const text = (key: string): string => {
      const field = COMPRESSION_FIELDS.find((entry) => entry.key === key);
      if (!field) throw new Error(`no field ${key}`);
      return inheritedText(profile, field);
    };
    expect(text("max_tokens")).toBe("inherit");
    expect(text("rebuild_turns")).toBe("inherit");
    expect(text("enabled")).toBe("on");
    expect(text("rate")).toBe("0.65");
    expect(text("keep_turns")).toBe("4");
    expect(text("min_chars")).toBe("80");
    expect(text("chunk_size")).toBe("256");
    expect(text("chunk_overlap")).toBe("10");
    expect(text("model")).toBe("Xenova/distilroberta-base");
    expect(text("quantize")).toBe("q8");

    const empty: typeof profile = {};
    const emptyText = (key: string): string => {
      const field = COMPRESSION_FIELDS.find((entry) => entry.key === key);
      if (!field) throw new Error(`no field ${key}`);
      return inheritedText(empty, field);
    };
    expect(emptyText("enabled")).toBe("inherit");
    expect(emptyText("rate")).toBe("inherit");
    expect(emptyText("model")).toBe("inherit");
    // The profile normalizer's defaults are the resolved view of an unset key.
    expect(emptyText("chunk_size")).toBe("256");
    expect(emptyText("quantize")).toBe("auto");
  });
});

describe("validateCompression", () => {
  const check = (
    block: "context" | "compressor",
    key: string,
    raw: unknown,
  ): Record<string, string> | null => {
    const value: Record<string, unknown> = {
      context: { values: {}, clear: [] },
      compressor: { values: {}, clear: [] },
    };
    value[block] = { values: { [key]: raw }, clear: [] };
    return validateCompression(value);
  };

  it("accepts in-range overrides", () => {
    expect(check("context", "max_tokens", 9000)).toBeNull();
    expect(check("compressor", "enabled", true)).toBeNull();
    expect(check("compressor", "rate", 0.5)).toBeNull();
    expect(check("compressor", "rate", 0)).toBeNull();
    expect(check("compressor", "chunk_size", 512)).toBeNull();
    expect(check("compressor", "chunk_overlap", 30)).toBeNull();
    expect(check("compressor", "quantize", "q4f16")).toBeNull();
    expect(check("compressor", "model", "Xenova/x")).toBeNull();
  });

  it("rejects every out-of-range or malformed override", () => {
    expect(check("context", "max_tokens", -1)).toEqual({ max_tokens: "Use 0 or more." });
    expect(check("compressor", "rate", 1.5)).toEqual({ rate: "Use 0 to 1." });
    expect(check("compressor", "keep_turns", 1.5)).toEqual({
      keep_turns: "Use a whole number.",
    });
    expect(check("compressor", "chunk_overlap", 31)).toEqual({
      chunk_overlap: "Use 0 to 30.",
    });
    expect(check("compressor", "chunk_size", 64)).toEqual({
      chunk_size: "Choose one of the listed values.",
    });
    expect(check("compressor", "quantize", "q2")).toEqual({
      quantize: "Choose one of the listed values.",
    });
    expect(check("compressor", "enabled", "yes")).toEqual({
      enabled: "Choose inherit, on, or off.",
    });
    expect(check("compressor", "model", " ")).toEqual({ model: "Enter a model id." });
    expect(check("compressor", "rate", "half")).toEqual({ rate: "Use a number." });
  });
});

describe("compressionChannel", () => {
  it("loads both blocks from the shared session key", async () => {
    const channel = compressionChannel(CHAT, { client });
    const loaded = await channel.load();
    expect(channel.id).toBe(COMPRESSION_CHANNEL);
    expect(loaded.value).toEqual({
      context: { values: { max_tokens: 32_000 }, clear: [] },
      compressor: {
        values: { enabled: false, rate: 0, model: "Xenova/distilroberta-base" },
        clear: [],
      },
    });
    expect(writes()).toEqual([]);
  });

  it("saves both blocks in one PATCH and refreshes only the session row", async () => {
    const channel = compressionChannel(CHAT, { client });
    const loaded = await channel.load();
    let next = { ...loaded.value, context: setOverride(loaded.value.context, "max_tokens", 20_000) };
    next = { ...next, compressor: setOverride(next.compressor, "rate", 0.5) };
    const invalidate = vi.spyOn(client, "invalidateQueries");
    await channel.writer(next, loaded.token, { overwrite: false });

    expect(writes()).toEqual([
      {
        context: { max_tokens: 20_000 },
        compressor: { enabled: false, rate: 0.5, model: "Xenova/distilroberta-base" },
      },
    ]);
    expect(invalidate.mock.calls.map(([arg]) => arg?.queryKey)).toEqual([
      chatKeys.session(CHAT),
    ]);
    // The channel never writes the profile: the only non-GET is the chat PATCH.
    expect(
      server.requests.filter((request) => request.method !== "GET").map((request) => request.path),
    ).toEqual([`/chats/${CHAT}`]);
    invalidate.mockRestore();
  });

  it("sends one clear-only block per reset and both for reset-all", async () => {
    const channel = compressionChannel(CHAT, { client });
    const loaded = await channel.load();
    const oneField = resetOverride(loaded.value.context, "max_tokens");
    await channel.writer(
      { context: oneField, compressor: { values: {}, clear: [] } },
      loaded.token,
      { overwrite: false },
    );
    expect(writes()).toEqual([{ context: { clear: ["max_tokens"] } }]);

    await channel.writer(resetCompressionValue(), loaded.token, { overwrite: false });
    expect(writes()[1]).toEqual({
      context: { clear: [...CONTEXT_KEYS] },
      compressor: { clear: [...COMPRESSOR_KEYS] },
    });
    expect(sparsePayload(resetCompressionValue().compressor)).toEqual({
      clear: [...COMPRESSOR_KEYS],
    });
  });

  it("never turns a blank field into an override", async () => {
    const channel = compressionChannel(CHAT, { client });
    const loaded = await channel.load();
    const blank = setOverride(loaded.value.compressor, "model", "   ");
    // The seeded model is cleared (reset) by a blank, never stored as "".
    expect(blank.values).toEqual({ enabled: false, rate: 0 });
    expect(blank.clear).toEqual(["model"]);
    expect(sparsePayload(blank)).toEqual({
      enabled: false,
      rate: 0,
      clear: ["model"],
    });
  });
});
