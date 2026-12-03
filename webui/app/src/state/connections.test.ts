import { describe, expect, it } from "vitest";
import {
  assignedDefaultRoles,
  connectionDefaultRoles,
  connectionNeedForRole,
  connectionOptions,
  connectionsFor,
  isChatCapable,
  isImageCapable,
  isImageTextCapable,
  profileConnectionDefaults,
  profileDefaultLabel,
  profileDefaultPatch,
  profileDefaultsPatch,
} from "./connections";
import type { Connection } from "../api/types";

function conn(patch: Partial<Connection>): Connection {
  return { id: 1, type: "chat", name: "c", api_id: 1, ...patch } as Connection;
}

describe("connection capability helpers", () => {
  it("treats multimodal as chat-capable", () => {
    expect(isChatCapable(conn({ type: "multimodal" }))).toBe(true);
    expect(isChatCapable(conn({ type: "chat" }))).toBe(true);
    expect(isChatCapable(conn({ type: "image" }))).toBe(false);
    expect(isChatCapable(conn({ type: "image_textgen" }))).toBe(false);
  });

  it("requires the multimodal image flag for image capability", () => {
    expect(isImageCapable(conn({ type: "image" }))).toBe(true);
    expect(isImageCapable(conn({ type: "multimodal", config: { multimodal: { image: true } } }))).toBe(true);
    expect(isImageCapable(conn({ type: "multimodal", config: { multimodal: { image: false } } }))).toBe(false);
    expect(isImageCapable(conn({ type: "multimodal" }))).toBe(false);
    expect(isImageCapable(conn({ type: "chat" }))).toBe(false);
  });

  it("treats chat, multimodal, and image_textgen as prompt-text capable", () => {
    expect(isImageTextCapable(conn({ type: "image_textgen" }))).toBe(true);
    expect(isImageTextCapable(conn({ type: "chat" }))).toBe(true);
    expect(isImageTextCapable(conn({ type: "multimodal" }))).toBe(true);
    expect(isImageTextCapable(conn({ type: "image" }))).toBe(false);
  });

  it("filters a mixed list per need", () => {
    const list = [
      conn({ id: 1, type: "chat" }),
      conn({ id: 2, type: "multimodal", config: { multimodal: { image: true } } }),
      conn({ id: 3, type: "image" }),
      conn({ id: 4, type: "image_textgen" }),
    ];
    expect(connectionsFor(list, "chat").map((c) => c.id)).toEqual([1, 2]);
    expect(connectionsFor(list, "image").map((c) => c.id)).toEqual([2, 3]);
    expect(connectionsFor(list, "image_text").map((c) => c.id)).toEqual([1, 2, 4]);
  });
});

describe("profile connection defaults", () => {
  it("reads the existing owners and leaves absent defaults unset", () => {
    expect(profileConnectionDefaults(undefined)).toEqual({
      chat: 0,
      party: 0,
      universe: 0,
      image: 0,
      image_text: 0,
    });
    const config = {
      connections: {
        chat_connection: 3,
        party_response_connection: 4,
        party_generation_connection: 5,
      },
      universe_generation: { party: { connection_id: 7 }, user: { header: "x" } },
      image: { image_connection: 6 },
    };
    expect(profileConnectionDefaults(config)).toEqual({
      chat: 3,
      party: 5,
      universe: 7,
      image: 6,
      image_text: 0,
    });
    // A legacy response-only party default still reads as the party default.
    expect(
      profileConnectionDefaults({ connections: { party_response_connection: 7 } }).party,
    ).toBe(7);
  });

  it("maps roles to the capability that serves them", () => {
    expect(connectionNeedForRole("chat")).toBe("chat");
    expect(connectionNeedForRole("party")).toBe("chat");
    expect(connectionNeedForRole("universe")).toBe("chat");
    expect(connectionNeedForRole("image")).toBe("image");
    expect(connectionNeedForRole("image_text")).toBe("image_text");
    expect(profileDefaultLabel("chat")).toBe("normal chat");
    expect(profileDefaultLabel("universe")).toBe("universe reaction");
  });

  it("lists assignable roles by capability", () => {
    expect(connectionDefaultRoles(conn({ type: "chat" }))).toEqual([
      "chat",
      "party",
      "universe",
      "image_text",
    ]);
    expect(connectionDefaultRoles(conn({ type: "image" }))).toEqual(["image"]);
    expect(connectionDefaultRoles(conn({ type: "image_textgen" }))).toEqual(["image_text"]);
    expect(
      connectionDefaultRoles(
        conn({ type: "multimodal", config: { multimodal: { image: true } } }),
      ),
    ).toEqual(["chat", "party", "universe", "image", "image_text"]);
    expect(connectionDefaultRoles(conn({ type: "multimodal" }))).toEqual([
      "chat",
      "party",
      "universe",
      "image_text",
    ]);
  });

  it("reports only roles where the connection is the stored default", () => {
    const defaults = { chat: 5, party: 1, universe: 2, image: 3, image_text: 4 };
    expect(assignedDefaultRoles(conn({ id: 1, type: "chat" }), defaults)).toEqual(["party"]);
    expect(
      assignedDefaultRoles(
        conn({ id: 2, type: "multimodal", config: { multimodal: { image: true } } }),
        defaults,
      ),
    ).toEqual(["universe"]);
    expect(assignedDefaultRoles(conn({ id: 3, type: "image" }), defaults)).toEqual(["image"]);
    expect(assignedDefaultRoles(conn({ id: 4, type: "chat" }), defaults)).toEqual([
      "image_text",
    ]);
    expect(assignedDefaultRoles(conn({ id: 5, type: "chat" }), defaults)).toEqual(["chat"]);
    expect(assignedDefaultRoles(conn({ id: 9, type: "chat" }), defaults)).toEqual([]);
  });

  it("writes only the selected type's owner keys", () => {
    expect(profileDefaultPatch("chat", 9)).toEqual({
      config: { connections: { chat_connection: 9 } },
      clear: [],
    });
    expect(profileDefaultPatch("party", 9)).toEqual({
      config: {
        connections: {
          party_response_connection: 9,
          party_generation_connection: 9,
        },
      },
      clear: [],
    });
    expect(profileDefaultPatch("universe", 4)).toEqual({
      config: { universe_generation: { party: { connection_id: 4 } } },
      clear: [],
    });
    expect(profileDefaultPatch("image", 3)).toEqual({
      config: { image: { image_connection: 3 } },
      clear: [],
    });
    expect(profileDefaultPatch("image_text", 8)).toEqual({
      config: { image: { image_text_connection: 8 } },
      clear: [],
    });
    // No absent sibling (party, image_text) appears in the image write.
    expect(Object.keys(profileDefaultPatch("image", 3).config)).toEqual(["image"]);
    expect(profileDefaultPatch("image", 3).config.image).not.toHaveProperty(
      "image_text_connection",
    );
  });

  it("clears only the selected type so an unset default stays unset", () => {
    expect(profileDefaultPatch("chat", 0)).toEqual({
      config: {},
      clear: ["connections.chat_connection"],
    });
    expect(profileDefaultPatch("universe", 0)).toEqual({
      config: {},
      clear: ["universe_generation.party.connection_id"],
    });
    expect(profileDefaultPatch("image", 0)).toEqual({
      config: {},
      clear: ["image.image_connection"],
    });
    expect(profileDefaultPatch("image_text", 0)).toEqual({
      config: {},
      clear: ["image.image_text_connection"],
    });
    expect(profileDefaultPatch("party", 0)).toEqual({
      config: {},
      clear: ["connections.party_response_connection", "connections.party_generation_connection"],
    });
  });

  it("writes several roles and omits unchanged ones against an initial read", () => {
    expect(
      profileDefaultsPatch({ chat: 6, party: 1, universe: 2, image: 3, image_text: 4 }),
    ).toEqual({
      config: {
        connections: {
          chat_connection: 6,
          party_response_connection: 1,
          party_generation_connection: 1,
        },
        universe_generation: { party: { connection_id: 2 } },
        image: { image_connection: 3, image_text_connection: 4 },
      },
      clear: [],
    });
    expect(
      profileDefaultsPatch(
        { chat: 6, party: 5, universe: 0, image: 3, image_text: 0 },
        { chat: 6, party: 5, universe: 2, image: 3, image_text: 4 },
      ),
    ).toEqual({
      config: {},
      clear: ["universe_generation.party.connection_id", "image.image_text_connection"],
    });
  });
});

describe("connection option builder", () => {
  it("builds select options with a configurable meta line", () => {
    const list = [
      conn({ id: 1, name: "chat-a", type: "chat", provider: "openai", config: { model: "gpt-4o" } }),
      conn({ id: 2, name: "image-a", type: "image", config: { model: "flux" } }),
    ];
    const full = connectionOptions(list);
    expect(full.map((option) => option.key)).toEqual(["1", "2"]);
    expect(full[0].meta).toBe("chat · openai · gpt-4o");
    expect(full[0].keywords).toEqual(["gpt-4o"]);

    const typed = connectionOptions(list, {
      head: [{ key: "0", label: "none" }],
      meta: ["type"],
      modelKeywords: false,
    });
    expect(typed[0]).toEqual({ key: "0", label: "none" });
    expect(typed[1]).toEqual({ key: "1", label: "chat-a", meta: "chat" });
    expect(typed[1].keywords).toBeUndefined();
  });
});
