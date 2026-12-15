// Character channels (ui-collections-guided.md 5.2, 6.7, 7.2): the revision
// token rides `expected_updated_at`, a gallery/child write adopts the returned
// token, create has no token, and a 404 at Save rejects instead of recreating.

import { afterEach, describe, expect, it, vi } from "vitest";
import type { Character } from "../../../api/entities";
import type { LibrarySurfaceContext } from "../../surface";
import { adoptCharacterToken, characterChannels } from "./channel";
import { blankCharacter } from "./payload";

interface Request {
  method: string;
  url: string;
  body?: Record<string, unknown> | undefined;
}

function respond(body: unknown, status = 200): Response {
  const text = JSON.stringify(body ?? null);
  return {
    ok: status < 400,
    status,
    json: async () => body,
    text: async () => text,
  } as unknown as Response;
}

function fakeContext(): LibrarySurfaceContext {
  return {
    isAdmin: false,
    kind: "characters",
    surfaceId: "library:characters",
    chatId: null,
  };
}

function sheet(overrides: Partial<Character> = {}): Character {
  return {
    ...blankCharacter(),
    id: 7,
    name: "7L7_Mira",
    updated_at: 41,
    updated_at_token: "rev-41",
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("character channels", () => {
  it("loads the revision token and sends expected_updated_at", async () => {
    const requests: Request[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: { method?: string; body?: string }) => {
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : undefined;
      requests.push({ method, url, body });
      if (url === "/characters/7" && method === "GET") return respond(sheet());
      if (url === "/characters/7" && method === "PATCH") {
        return respond({ ...sheet(), updated_at: 42 });
      }
      return respond({ error: `unexpected ${method} ${url}` }, 500);
    });

    const [channel] = characterChannels(fakeContext(), "character:7");
    expect(channel).toBeDefined();
    if (!channel) return;
    const loaded = await channel.load();
    expect(loaded.token).toBe("41");

    const echo = await channel.writer(
      { ...(loaded.value as Character), note: "Edited." },
      loaded.token,
      { overwrite: false },
    );
    expect(echo.token).toBe("42");
    expect(requests.at(-1)?.body?.expected_updated_at).toBe("41");
  });

  it("adopts a child write's token so the next Save does not 409", async () => {
    const requests: Request[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: { method?: string; body?: string }) => {
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : undefined;
      requests.push({ method, url, body });
      if (method === "GET") return respond(sheet());
      return respond(sheet({ updated_at: 43 }));
    });

    const [channel] = characterChannels(fakeContext(), "character:7");
    if (!channel) throw new Error("missing channel");
    await channel.load();
    adoptCharacterToken(channel.id, sheet({ updated_at: 77 }));
    await channel.writer(sheet(), "41", { overwrite: false });
    expect(requests.at(-1)?.body?.expected_updated_at).toBe("77");
  });

  it("creates with POST and no token", async () => {
    const requests: Request[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: { method?: string; body?: string }) => {
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : undefined;
      requests.push({ method, url, body });
      if (url === "/characters" && method === "POST") {
        return respond({ ...blankCharacter(), id: 9, name: "Asha", updated_at: 1 });
      }
      return respond({ error: `unexpected ${method} ${url}` }, 500);
    });

    const [channel] = characterChannels(fakeContext(), "character:new");
    if (!channel) throw new Error("missing create channel");
    const blank = await channel.load();
    expect(blank.token).toBe("");
    await channel.writer({ ...blankCharacter(), name: "Asha" }, "", { overwrite: false });
    expect(requests.at(-1)?.method).toBe("POST");
    expect(requests.at(-1)?.body?.expected_updated_at).toBeUndefined();
  });

  it("rejects a 404 at Save and never posts a create", async () => {
    const requests: Request[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: { method?: string; body?: string }) => {
      const method = init?.method ?? "GET";
      requests.push({ method, url });
      if (method === "GET") return respond(sheet());
      if (method === "PATCH") return respond({ error: "not found" }, 404);
      if (url === "/characters" && method === "POST") return respond({ id: 1, name: "x" });
      return respond({ error: `unexpected ${method} ${url}` }, 500);
    });

    const [channel] = characterChannels(fakeContext(), "character:7");
    if (!channel) throw new Error("missing channel");
    await channel.load();
    await expect(
      channel.writer(sheet({ note: "gone" }), "41", { overwrite: false }),
    ).rejects.toMatchObject({ status: 404 });
    expect(requests.some((request) => request.method === "POST")).toBe(false);
  });
});
