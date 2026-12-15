// Leaf-scoped profile-config writes (ui-editor-shell.md 9.2.3, A-18). The point
// of these tests is what is NOT sent: a channel that owns `history.*` never
// rewrites `history` wholesale, and a sibling root is never touched.

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildNestedPatch,
  configFieldKey,
  createConfigChannel,
  createIdentityChannel,
  pickPaths,
  readConfigPath,
} from "./profile-config";

interface FetchCall {
  url: string;
  method: string;
  body: unknown;
}

interface StubResponse {
  status?: number;
  body?: unknown;
}

/** Minimal `fetch` double: responses are JSON bodies, as `apiJSON` expects. */
function stubFetch(handler: (call: FetchCall) => StubResponse): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: { method?: string; body?: string }) => {
    const call: FetchCall = {
      url,
      method: init?.method ?? "GET",
      body: init?.body === undefined ? undefined : JSON.parse(init.body),
    };
    calls.push(call);
    const { status = 200, body } = handler(call);
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
      text: async () => (body === undefined ? "" : JSON.stringify(body)),
    };
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const PROFILE = {
  name: "Ann",
  note: "meta",
  config: {
    history: { main_turns: 5, main_images: 2, older_turns: 3 },
    image: { image_style: "anime", focus: "face" },
  },
  updated_at: "2026-01-01T00:00:00.000000001Z",
};

describe("config path helpers", () => {
  it("reads one dotted leaf and rejects a non-object parent", () => {
    expect(readConfigPath(PROFILE.config, "history.main_turns")).toBe(5);
    expect(readConfigPath(PROFILE.config, "history.missing")).toBeUndefined();
    expect(readConfigPath("nope", "history.main_turns")).toBeUndefined();
  });

  it("picks only the named leaves, keyed below the config root", () => {
    expect(
      pickPaths(PROFILE.config, ["history.main_turns", "image.focus"]),
    ).toEqual({ main_turns: 5, focus: "face" });
    expect(pickPaths(PROFILE.config, ["history.missing"])).toEqual({});
  });

  it("rebuilds one nested partial from the suffix-keyed value", () => {
    expect(
      buildNestedPatch(
        ["history.main_turns", "image.image_style"],
        { main_turns: 9, image_style: "real" },
      ),
    ).toEqual({ history: { main_turns: 9 }, image: { image_style: "real" } });
  });

  it("keys a dotless path by itself and copies the whole root value", () => {
    const config = { characters: ["Mira", "Bea"], image: { focus: "face" } };
    expect(configFieldKey("characters")).toBe("characters");
    expect(configFieldKey("party.enabled")).toBe("enabled");
    expect(configFieldKey("universe_generation.user.header")).toBe("user.header");
    expect(pickPaths(config, ["characters"])).toEqual({ characters: ["Mira", "Bea"] });
    expect(pickPaths(config, ["characters", "image.focus"])).toEqual({
      characters: ["Mira", "Bea"],
      focus: "face",
    });
    expect(buildNestedPatch(["characters"], { characters: ["Cato"] })).toEqual({
      characters: ["Cato"],
    });
  });

  it("rejects a duplicate key across a root and a dotted suffix", () => {
    expect(() =>
      createConfigChannel({ id: "bad", paths: ["characters", "image.characters"] }),
    ).toThrow(/duplicate/);
    expect(() =>
      createConfigChannel({ id: "bad", paths: ["history.main_turns", "image.main_turns"] }),
    ).toThrow(/duplicate/);
    // A dotless path is a root now, not an error.
    expect(() =>
      createConfigChannel({ id: "cast", paths: ["characters"] }),
    ).not.toThrow();
  });
});

describe("createConfigChannel", () => {
  it("loads and writes only its own leaves, never the whole root", async () => {
    const calls = stubFetch((call) => {
      if (call.method === "PATCH") {
        return {
          body: {
            ...PROFILE,
            config: {
              ...PROFILE.config,
              history: { main_turns: 8, main_images: 2, older_turns: 3 },
            },
            updated_at: "2026-01-01T00:00:00.000000002Z",
          },
        };
      }
      return { body: PROFILE };
    });

    const channel = createConfigChannel({
      id: "history",
      paths: ["history.main_turns", "history.main_images"],
    });
    const loaded = await channel.load();
    expect(loaded.value).toEqual({ main_turns: 5, main_images: 2 });
    expect(loaded.token).toBe(PROFILE.updated_at);

    const echo = await channel.writer(
      { main_turns: 8, main_images: 2 },
      loaded.token,
      { overwrite: false },
    );

    const patch = calls.find((call) => call.method === "PATCH");
    expect(patch?.url).toBe("/user");
    expect(patch?.body).toEqual({
      config: { history: { main_turns: 8, main_images: 2 } },
    });
    // The sibling leaf and the sibling root were not sent.
    expect(JSON.stringify(patch?.body)).not.toContain("older_turns");
    expect((patch?.body as { config: Record<string, unknown> }).config).not.toHaveProperty(
      "image",
    );
    // The baseline advances to the server echo, not the request body.
    expect(echo.value).toEqual({ main_turns: 8, main_images: 2 });
    expect(echo.token).toBe("2026-01-01T00:00:00.000000002Z");
  });

  it("round-trips a root array whole through load and write", async () => {
    const profile = {
      ...PROFILE,
      config: { ...PROFILE.config, characters: ["Mira", "Bea"], promptbook: ["Lore"] },
    };
    const calls = stubFetch((call) => {
      if (call.method === "PATCH") {
        const body = call.body as { config?: Record<string, unknown> };
        return {
          body: {
            ...profile,
            config: { ...profile.config, ...body.config },
            updated_at: "2026-01-01T00:00:00.000000002Z",
          },
        };
      }
      return { body: profile };
    });

    const channel = createConfigChannel({ id: "cast", paths: ["characters"] });
    const loaded = await channel.load();
    expect(loaded.value).toEqual({ characters: ["Mira", "Bea"] });

    const echo = await channel.writer(
      { characters: ["Mira", "Bea", "Cato"] },
      loaded.token,
      { overwrite: false },
    );
    const patch = calls.find((call) => call.method === "PATCH");
    expect(patch?.body).toEqual({ config: { characters: ["Mira", "Bea", "Cato"] } });
    // Only the owned root is sent; the sibling promptbook root is untouched.
    expect((patch?.body as { config: Record<string, unknown> }).config).not.toHaveProperty(
      "promptbook",
    );
    expect(echo.value).toEqual({ characters: ["Mira", "Bea", "Cato"] });
    expect(echo.token).toBe("2026-01-01T00:00:00.000000002Z");
  });

  it("sends a clear list instead of writing the cleared leaves", async () => {
    const calls = stubFetch((call) =>
      call.method === "PATCH" ? { body: PROFILE } : { body: PROFILE },
    );
    const channel = createConfigChannel({
      id: "roles",
      paths: ["connections.chat_connection", "connections.party_response_connection"],
      clear: (next) =>
        next.chat_connection === 0 ? ["connections.chat_connection"] : [],
    });

    await channel.writer(
      { chat_connection: 0, party_response_connection: 4 },
      "",
      { overwrite: false },
    );
    const patch = calls.find((call) => call.method === "PATCH");
    expect(patch?.body).toEqual({
      config: { connections: { party_response_connection: 4 } },
      clear: ["connections.chat_connection"],
    });
  });

  it("fills absent leaves before the baseline lands", async () => {
    stubFetch(() => ({ body: { ...PROFILE, config: { history: {} } } }));
    const channel = createConfigChannel({
      id: "history",
      paths: ["history.main_turns"],
      fill: (current) => ({ main_turns: 4, ...current }),
    });
    expect((await channel.load()).value).toEqual({ main_turns: 4 });
  });

  it("re-reads instead of writing when there is nothing to send", async () => {
    const calls = stubFetch(() => ({ body: PROFILE }));
    const channel = createConfigChannel({
      id: "history",
      paths: ["history.missing"],
    });
    await channel.writer({}, "", { overwrite: false });
    expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(0);
    expect(calls.filter((call) => call.method === "GET")).toHaveLength(1);
  });
});

describe("createIdentityChannel", () => {
  it("loads name/note, validates a blank name, and patches the identity", async () => {
    const calls = stubFetch((call) =>
      call.method === "PATCH"
        ? { body: { ...PROFILE, name: "Bea", note: "hi" } }
        : { body: PROFILE },
    );
    const channel = createIdentityChannel();

    expect((await channel.load()).value).toEqual({ name: "Ann", note: "meta" });
    expect(channel.validate?.({ name: "  ", note: "" })).toEqual({
      name: "Name is required",
    });

    const echo = await channel.writer({ name: "Bea", note: "hi" }, "", {
      overwrite: false,
    });
    expect(calls.find((call) => call.method === "PATCH")?.body).toEqual({
      name: "Bea",
      note: "hi",
    });
    expect(echo.value).toEqual({ name: "Bea", note: "hi" });
  });
});
