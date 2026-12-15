// Entity wire layer (ui-collections-guided.md 5.2, 7.1). The point is the
// transport contract: envelopes unwrap, conditional writes send
// `expected_updated_at` only when the token is non-empty, overwrite is the
// explicit query, and a 409 reaches the caller as the untouched ApiError.

import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./http";
import {
  copyUniverse,
  getUniverse,
  listBooks,
  listSecrets,
  patchAPI,
  putBook,
  regexPatchBody,
  reissueInvite,
  saveUniverse,
  uploadUniverseImage,
} from "./entities";
import type { APIInput, UniverseCard } from "./entities";

interface FetchCall {
  url: string;
  method: string;
  body: unknown;
  headers: Record<string, string> | undefined;
}

interface StubResponse {
  status?: number;
  body?: unknown;
}

/** Minimal `fetch` double: `apiJSON` and `apiUpload` share the response shape. */
function stubFetch(handler: (call: FetchCall) => StubResponse): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.stubGlobal(
    "fetch",
    async (url: string, init?: { method?: string; body?: unknown; headers?: Record<string, string> }) => {
      const body =
        typeof init?.body === "string" && init.body !== ""
          ? JSON.parse(init.body)
          : init?.body;
      const call: FetchCall = {
        url,
        method: init?.method ?? "GET",
        body,
        headers: init?.headers,
      };
      calls.push(call);
      const { status = 200, body: reply } = handler(call);
      return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => reply,
        text: async () => (reply === undefined ? "" : JSON.stringify(reply)),
      };
    },
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const API_INPUT: APIInput = {
  name: "OpenRouter",
  connection: "openai",
  protocol: "openai",
  config: { endpoint: { mode: "api" } },
};

describe("entity wire layer", () => {
  it("unwraps list envelopes", async () => {
    stubFetch(() => ({
      body: { secrets: [{ name: "key", account: "acct" }] },
    }));
    await expect(listSecrets()).resolves.toEqual([{ name: "key", account: "acct" }]);
  });

  it("sends expected_updated_at only for a non-empty token", async () => {
    const calls = stubFetch(() => ({ body: { id: 4, ...API_INPUT } }));
    await patchAPI(4, API_INPUT, "tok-1");
    await patchAPI(4, API_INPUT, "");

    expect(calls[0].method).toBe("PATCH");
    expect(calls[0].body).toEqual({ ...API_INPUT, expected_updated_at: "tok-1" });
    expect(Object.prototype.hasOwnProperty.call(calls[1].body, "expected_updated_at")).toBe(
      false,
    );
  });

  it("keeps overwrite unconditional beside the explicit query", async () => {
    const calls = stubFetch(() => ({ body: { name: "Harbor" } }));
    const card: UniverseCard = { name: "Harbor" };
    await saveUniverse("Harbor", card, { overwrite: true, expectedUpdatedAt: "stale" });
    await saveUniverse("Harbor", card, { overwrite: false, expectedUpdatedAt: "t1" });
    await saveUniverse("Harbor", card, { overwrite: false, expectedUpdatedAt: "" });

    expect(calls[0].url).toBe("/universes/Harbor?overwrite=true");
    expect(Object.prototype.hasOwnProperty.call(calls[0].body, "expected_updated_at")).toBe(
      false,
    );
    expect(calls[1].url).toBe("/universes/Harbor");
    expect(calls[1].body).toEqual({ name: "Harbor", expected_updated_at: "t1" });
    expect(Object.prototype.hasOwnProperty.call(calls[2].body, "expected_updated_at")).toBe(
      false,
    );
  });

  it("encodes names and builds the lorebook list query", async () => {
    const calls = stubFetch(() => ({ body: { books: [] } }));
    await getUniverse("7L7 Harbor");
    await listBooks({ scope: "user", return: "entries", q: "fog", chat: 12 });

    expect(calls[0].url).toBe("/universes/7L7%20Harbor");
    expect(calls[1].url).toBe("/lorebooks?scope=user&return=entries&q=fog&chat=12");
  });

  it("writes a whole book behind the conditional token", async () => {
    const calls = stubFetch(() => ({ body: { type: "user", id: "lore", name: "Lore", entries: {} } }));
    await putBook("user", "lore", { bell: { description: "Rings." } }, "t2");

    expect(calls[0].method).toBe("PUT");
    expect(calls[0].url).toBe("/lorebook?scope=user&lorebook=lore");
    expect(calls[0].body).toEqual({
      entries: { bell: { description: "Rings." } },
      expected_updated_at: "t2",
    });
  });

  it("builds the one regex profile patch body", () => {
    expect(regexPatchBody({ from_provider: [] }, "t3")).toEqual({
      config: { regex: { from_provider: [] } },
      expected_updated_at: "t3",
    });
    expect(Object.prototype.hasOwnProperty.call(regexPatchBody({}, ""), "expected_updated_at")).toBe(
      false,
    );
  });

  it("posts a raw image with tags and note in the query", async () => {
    const calls = stubFetch(() => ({ body: { name: "Harbor" } }));
    const file = new Blob(["png"]);
    await uploadUniverseImage("Harbor", file, ["cover", "wide"], "front");

    expect(calls[0].method).toBe("POST");
    expect(calls[0].url).toBe("/universes/Harbor/images?tags=cover%2Cwide&note=front");
    expect(calls[0].body).toBe(file);
    expect(calls[0].headers?.["Content-Type"]).toBe("application/octet-stream");
  });

  it("posts a universe copy name and reads the invite envelope", async () => {
    const calls = stubFetch((call) =>
      call.url.endsWith("/copy")
        ? { body: { name: "Copy" } }
        : {
            body: {
              user: { id: 2, username: "ann", role: "user", password_set: false, created_at: 1 },
              invite: { token: "x", url: "/i/x", expires_at: 9 },
            },
          },
    );
    await copyUniverse("Harbor", "Copy");
    const invite = await reissueInvite(2);

    expect(calls[0].url).toBe("/universes/Harbor/copy");
    expect(calls[0].body).toEqual({ name: "Copy" });
    expect(calls[1].url).toBe("/users/2/invite");
    expect(invite.invite.token).toBe("x");
  });

  it("lets a 409 reach the caller with its current row", async () => {
    stubFetch(() => ({
      status: 409,
      body: { error: "changed", code: "conflict", current: { id: 4, updated_at: "z" } },
    }));
    const failure = await patchAPI(4, API_INPUT, "stale").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).current).toEqual({ id: 4, updated_at: "z" });
  });
});
