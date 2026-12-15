// The Images channel (ui-remaining-surfaces.md 13 P5.5 D-5a-6, contract row 12):
// the value is the chat's override keys only, each field's inherited value is the
// pre-chat layer, a per-field reset names exactly one key in `clear`, reset-all
// names every key, a changed value sends only what the user touched, a blank is
// never an override, and one Save is one `{image}` block plus one session
// invalidation.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatKeys } from "../../../chat/data/keys";
import { getChatQueryClient } from "../../../chat/data/query-client";
import type { ConnectionRow } from "../../../settings/page-kit";
import { createFakeChatServer } from "../../../test/chat-server";
import type { FakeChatServer } from "../../../test/chat-server";
import {
  IMAGES_CHANNEL,
  IMAGE_FIELDS,
  IMAGE_KEYS,
  connectionsForTarget,
  imagesChannel,
  imagesInherited,
  imagesValueFrom,
  validateImages,
} from "./images";
import {
  isOverridden,
  resetAllOverrides,
  resetOverride,
  setOverride,
  sparseFrom,
  sparsePayload,
} from "./sparse";

const CHAT = 12;

let server: FakeChatServer;
let session: Record<string, unknown>;
let client = getChatQueryClient();

function inherited(): Record<string, unknown> {
  return {
    image_connection: 3,
    image_text_connection: 4,
    image_style: "ink wash",
    focus: "env",
    focus_text: "",
    max_tokens: 4000,
    max_turns: 8,
    image_textgen_pre: "pre",
    image_textgen_post: "post",
    image_width: 1024,
    image_height: 768,
    image_steps: 28,
    image_cfg: 6.5,
    image_prompt: "{{prompt}}",
    image_negativeprompt: "blurry",
    trust_proxy: false,
    image_focus_instructions: { env: "the setting" },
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
    image: inherited(),
    image_inherited: inherited(),
    image_overrides: { image_style: "chat style", image_steps: 40 },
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

describe("IMAGE_FIELDS", () => {
  it("declares exactly the sixteen override fields, in order", () => {
    expect(IMAGE_FIELDS.map((field) => field.key)).toEqual([...IMAGE_KEYS]);
    expect(IMAGE_KEYS).toHaveLength(16);
    expect(IMAGE_KEYS).toEqual([
      "image_connection",
      "image_text_connection",
      "image_style",
      "focus",
      "focus_text",
      "max_tokens",
      "max_turns",
      "image_textgen_pre",
      "image_textgen_post",
      "image_width",
      "image_height",
      "image_steps",
      "image_cfg",
      "image_prompt",
      "image_negativeprompt",
      "trust_proxy",
    ]);
    for (const field of IMAGE_FIELDS) {
      expect(field.label, field.key).not.toBe("");
      expect(field.help, field.key).not.toBe("");
    }
    // The focus map has no control: a per-chat value would replace it wholesale.
    expect(IMAGE_KEYS).not.toContain("image_focus_instructions");
  });
});

describe("imagesValueFrom", () => {
  it("seeds only the owned override keys and drops junk", () => {
    const value = imagesValueFrom({
      image_overrides: {
        image_style: "chat style",
        image_steps: 40,
        image_focus_instructions: { env: "x" },
        focus_text: "   ",
        image_width: null,
      },
    });
    expect(value.values).toEqual({ image_style: "chat style", image_steps: 40 });
    expect(value.clear).toEqual([]);
    expect(sparsePayload(value)).toEqual({ image_style: "chat style", image_steps: 40 });
  });

  it("reads the inherited layer, falling back to the effective block", () => {
    expect(imagesInherited({ image_inherited: { focus: "npc" } })).toEqual({ focus: "npc" });
    expect(imagesInherited({ image: { focus: "user" } })).toEqual({ focus: "user" });
    expect(imagesInherited({})).toEqual({});
    expect(imagesInherited({ image_inherited: { trust_proxy: true } }).trust_proxy).toBe(true);
  });

  it("treats an empty session as no overrides", () => {
    expect(imagesValueFrom({}).values).toEqual({});
    expect(imagesValueFrom(null).values).toEqual({});
    expect(sparsePayload(imagesValueFrom(null))).toBeNull();
  });
});

describe("sparse overrides", () => {
  it("keeps one touched key and drops it from clear when it is set again", () => {
    const seeded = imagesValueFrom(sessionObj());
    const one = setOverride(seeded, "image_style", "new style");
    expect(one.values).toEqual({ image_style: "new style", image_steps: 40 });

    const inClear = resetOverride(one, "image_style");
    expect(inClear.values).toEqual({ image_steps: 40 });
    expect(inClear.clear).toEqual(["image_style"]);

    const restored = setOverride(inClear, "image_style", "third style");
    expect(restored.values).toEqual({ image_style: "third style", image_steps: 40 });
    expect(restored.clear).toEqual([]);
  });

  it("never records a blank value as an override", () => {
    const seeded = imagesValueFrom(sessionObj());
    const untouched = { values: {}, clear: [] };
    // A blank typed into a field that inherits is a no-op, not an override.
    expect(setOverride(untouched, "focus_text", "")).toBe(untouched);
    expect(setOverride(untouched, "focus_text", "   ")).toBe(untouched);
    // A blank typed over a stored override resets it (the only way back).
    const cleared = setOverride(seeded, "image_style", "");
    expect(cleared.values).toEqual({ image_steps: 40 });
    expect(cleared.clear).toEqual(["image_style"]);
    expect(isOverridden(cleared, "image_style")).toBe(false);
  });

  it("names every key on reset-all and sends nothing else", () => {
    const all = resetAllOverrides(IMAGE_KEYS);
    expect(all.values).toEqual({});
    expect(all.clear).toEqual([...IMAGE_KEYS]);
    expect(sparsePayload(all)).toEqual({ clear: [...IMAGE_KEYS] });
  });

  it("sends only the touched keys plus a non-empty clear list", () => {
    const seeded = sparseFrom({ image_steps: 40 }, IMAGE_KEYS);
    expect(sparsePayload(seeded)).toEqual({ image_steps: 40 });
    const next = resetOverride(setOverride(seeded, "max_tokens", 1200), "image_steps");
    expect(sparsePayload(next)).toEqual({ max_tokens: 1200, clear: ["image_steps"] });
  });
});

function sessionObj(): Record<string, unknown> {
  return { image_overrides: { image_style: "chat style", image_steps: 40 } };
}

describe("validateImages", () => {
  it("rejects bounds, wrong types, and unknown focus values", () => {
    expect(validateImages({ values: {}, clear: [] })).toBeNull();
    expect(
      validateImages({ values: { max_tokens: 0, image_width: -1 }, clear: [] }),
    ).toEqual({
      max_tokens: "Use a whole number of 1 or more.",
      image_width: "Use a whole number of 0 or more.",
    });
    expect(validateImages({ values: { focus: "moon" }, clear: [] })).toEqual({
      focus: "Choose one of the listed values.",
    });
    expect(validateImages({ values: { trust_proxy: "yes" }, clear: [] })).toEqual({
      trust_proxy: "This switch is either on or off.",
    });
    expect(validateImages({ values: { image_connection: -1 }, clear: [] })).toEqual({
      image_connection: "Choose a connection, 0, or inherit.",
    });
    expect(
      validateImages({
        values: { image_cfg: 7.5, image_steps: 30, focus: "env", trust_proxy: true },
        clear: [],
      }),
    ).toBeNull();
  });
});

describe("connectionsForTarget", () => {
  const rows: ConnectionRow[] = [
    { id: 1, name: "Chat", type: "chat" },
    { id: 2, name: "Pictures", type: "image" },
    { id: 3, name: "Both", type: "multimodal", config: { multimodal: { image: true } } },
    { id: 4, name: "Text only", type: "multimodal", config: { multimodal: { image: false } } },
    { id: 5, name: "Textgen", type: "image_textgen" },
  ];

  it("filters image pickers to image-capable connections", () => {
    expect(connectionsForTarget(rows, "image").map((row) => row.name)).toEqual([
      "Pictures",
      "Both",
    ]);
  });

  it("filters image-text pickers to text generators", () => {
    expect(connectionsForTarget(rows, "image_text").map((row) => row.name)).toEqual([
      "Chat",
      "Both",
      "Text only",
      "Textgen",
    ]);
  });
});

describe("imagesChannel", () => {
  it("loads the override layer from the shared session key", async () => {
    const channel = imagesChannel(CHAT, { client });
    const loaded = await channel.load();
    expect(channel.id).toBe(IMAGES_CHANNEL);
    expect(loaded.value.values).toEqual({ image_style: "chat style", image_steps: 40 });
    expect(client.getQueryData(chatKeys.session(CHAT))).toBeDefined();
    expect(writes()).toEqual([]);
  });

  it("sends one image block and returns the next sparse override object", async () => {
    const channel = imagesChannel(CHAT, { client });
    const loaded = await channel.load();
    const next = resetOverride(setOverride(loaded.value, "max_tokens", 1200), "image_style");
    const echo = await channel.writer(next, loaded.token, { overwrite: false });

    expect(writes()).toEqual([
      { image: { image_steps: 40, max_tokens: 1200, clear: ["image_style"] } },
    ]);
    // The server merged the block: only the values remain, nothing to clear.
    expect(echo).toEqual({
      value: { values: { image_steps: 40, max_tokens: 1200 }, clear: [] },
      token: "",
    });
    // Image pages are untouched: only future generations change.
    const state = client.getQueryState(chatKeys.session(CHAT));
    expect(state?.isInvalidated).toBe(true);
  });

  it("sends nothing when the draft holds no override", async () => {
    const channel = imagesChannel(CHAT, { client });
    const loaded = await channel.load();
    const echo = await channel.writer({ values: {}, clear: [] }, loaded.token, {
      overwrite: false,
    });
    expect(writes()).toEqual([]);
    expect(echo.value).toEqual({ values: {}, clear: [] });
  });
});
