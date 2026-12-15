// The chat-settings transport (ui-remaining-surfaces.md 13 P5.5 D-5a-4, C-13):
// one `PATCH /chats/{id}` and one invalidation of the session read, plus the two
// opt-in refreshes for the tabs whose payload the stream renders. The PATCH echo
// is never adopted as the session (`SessionInfo` has no `turns`).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { createFakeChatServer } from "../../test/chat-server";
import type { FakeChatServer } from "../../test/chat-server";
import { chatKeys } from "./keys";
import { invalidateChatSettings, patchChatSettings } from "./chat-settings";
import type { ChatSettingsPatch } from "./chat-settings";

let server: FakeChatServer;
let client: QueryClient;

beforeEach(() => {
  server = createFakeChatServer();
  vi.stubGlobal("fetch", server.fetch);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
  client.clear();
  vi.unstubAllGlobals();
});

function patches(): Array<{ path: string; method: string; body: unknown }> {
  return server.requests
    .filter((request) => request.method === "PATCH")
    .map((request) => ({ path: request.path, method: request.method, body: request.body }));
}

describe("patchChatSettings", () => {
  it("sends one PATCH to the chat row with exactly the patch", async () => {
    server.route("/chats/12", () => ({ body: { id: 12, universe: "vessel" } }));
    const patch: ChatSettingsPatch = {
      name: "New name",
      scenario: "rain",
      connection_id: 3,
      instructions: { tone: false },
      post_instructions: {},
      promptbook: { style: true },
      promptbook_refs: ["style", "voice"],
    };

    await patchChatSettings(12, patch);

    expect(patches()).toEqual([{ path: "/chats/12", method: "PATCH", body: patch }]);
  });

  it("carries a resettable block's clear list verbatim", async () => {
    server.route("/chats/12", () => ({ body: { id: 12 } }));
    await patchChatSettings(12, {
      image: { prompt_prefix: "ink", clear: ["seed"] },
      context: { max_tokens: 4096, clear: ["rebuild_turns"] },
      regex_disabled: ["rule-b"],
    });
    expect(patches()[0]?.body).toEqual({
      image: { prompt_prefix: "ink", clear: ["seed"] },
      context: { max_tokens: 4096, clear: ["rebuild_turns"] },
      regex_disabled: ["rule-b"],
    });
  });

  it("rejects with the server error and writes nothing else", async () => {
    server.route("/chats/12", () => ({ status: 400, body: { error: "bad name", code: "bad" } }));
    await expect(patchChatSettings(12, { name: "x" })).rejects.toThrow(/bad name/);
    expect(patches()).toHaveLength(1);
  });
});

describe("invalidateChatSettings", () => {
  function seed(): void {
    client.setQueryData(chatKeys.session(12), { id: 12, turns: 3 });
    client.setQueryData(chatKeys.turns(12), { pages: [] });
    client.setQueryData(chatKeys.images(12), { pages: [] });
    client.setQueryData(chatKeys.party(12), { party: [] });
  }

  it("refreshes the session only, so General never refetches turns or images", async () => {
    server.route("/chats/12", () => ({ body: { id: 12, universe: "vessel", turns: 4 } }));
    server.route("/chats/12/turns", () => ({ body: { turns: [], has_more: false, next_before: 0 } }));
    server.route("/chats/12/images", () => ({ body: { images: [], has_more: false } }));
    seed();
    const session = vi.spyOn(client, "invalidateQueries");

    await invalidateChatSettings(client, 12);

    const invalidated = session.mock.calls.map(([arg]) => arg?.queryKey);
    expect(invalidated).toEqual([chatKeys.session(12)]);
    expect(client.getQueryState(chatKeys.session(12))?.isInvalidated).toBe(true);
    expect(client.getQueryState(chatKeys.turns(12))?.isInvalidated).toBeFalsy();
    expect(client.getQueryState(chatKeys.images(12))?.isInvalidated).toBeFalsy();
    expect(client.getQueryState(chatKeys.party(12))?.isInvalidated).toBeFalsy();
    session.mockRestore();
  });

  it("adds turns and images only when a tab asks for them", async () => {
    seed();
    const session = vi.spyOn(client, "invalidateQueries");
    await invalidateChatSettings(client, 12, { turns: true, images: true });
    const invalidated = session.mock.calls.map(([arg]) => arg?.queryKey);
    expect(invalidated).toEqual([
      chatKeys.session(12),
      chatKeys.turns(12),
      chatKeys.images(12),
    ]);
    session.mockRestore();
  });

  it("does not adopt a PATCH echo as the session", async () => {
    // The server answers without `turns`; the cache keeps the row it had.
    server.route("/chats/12", () => ({ body: { id: 12, universe: "vessel" } }));
    client.setQueryData(chatKeys.session(12), { id: 12, turns: 7 });
    const spy = vi.spyOn(client, "setQueryData");

    await patchChatSettings(12, { name: "renamed" });

    expect(spy).not.toHaveBeenCalled();
    expect(client.getQueryData(chatKeys.session(12))).toEqual({ id: 12, turns: 7 });
    spy.mockRestore();
  });
});
