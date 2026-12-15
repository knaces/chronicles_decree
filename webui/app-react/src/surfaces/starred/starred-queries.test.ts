// @vitest-environment happy-dom
// Starred queries (ui-remaining-surfaces.md 13 P5.4b rows 10-12, D-4b-4): the
// list path, every write path/body, the after-write invalidation (favorites, and
// the book list for the note create), and the `note <n>` prefill rule. The fake
// server asserts the transport; a mounted probe asserts the hook invalidates.

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { chatKeys } from "../../chat/data/keys";
import type { FavoriteView } from "../../chat/data/wire";
import { createFakeChatServer } from "../../test/chat-server";
import type { FakeChatServer, FakeRequest } from "../../test/chat-server";
import { waitUntil } from "../../test/wait-for";
import { LOREBOOK_BOOKS_KEY } from "../lore/lore-queries";
import {
  FAVORITES_CAP,
  LEGACY_NOTE_SPEC,
  addFavorite,
  createNoteEntry,
  fetchFavorites,
  firstFreeNoteName,
  invalidateFavorites,
  invalidateNoteCreate,
  removeFavorite,
  reorderFavorites,
  useStarredWrites,
} from "./starred-queries";
import type { StarredWrites } from "./starred-queries";

vi.setConfig({ testTimeout: 20_000 });

function favorite(overrides: Partial<FavoriteView> & { id: number; name: string }): FavoriteView {
  return {
    scope: "chat",
    book: "1",
    position: overrides.id * 10,
    spec: { ...LEGACY_NOTE_SPEC, description: `note ${overrides.name}`, transient: false },
    ...overrides,
  };
}

const FAVORITES: FavoriteView[] = [
  favorite({ id: 1, name: "note 1", position: 10 }),
  favorite({ id: 2, name: "note 2", position: 20 }),
];

let server: FakeChatServer;

function lastRequest(): FakeRequest {
  const request = server.requests.at(-1);
  if (request === undefined) throw new Error("no request recorded");
  return request;
}

beforeEach(() => {
  server = createFakeChatServer();
  server.route("/chats/1/favorites", (request) =>
    request.method === "POST"
      ? { status: 201, body: favorite({ id: 9, name: "note 9" }) }
      : { body: { favorites: FAVORITES } },
  );
  server.route("/chats/1/favorites/2", () => ({ status: 204 }));
  server.route("/chats/1/favorites/reorder", () => ({ status: 204 }));
  server.route("/lorebook/entry", () => ({ status: 201, body: { id: 1, name: "note 1" } }));
  vi.stubGlobal("fetch", server.fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("favorites transport", () => {
  it("reads the list from the chat path", async () => {
    await expect(fetchFavorites(1)).resolves.toEqual(FAVORITES);
    expect(lastRequest()).toMatchObject({ method: "GET", path: "/chats/1/favorites" });
  });

  it("stars a chat entry with the chat scope and book", async () => {
    await addFavorite(1, "note 2");
    expect(lastRequest()).toEqual({
      method: "POST",
      path: "/chats/1/favorites",
      search: "",
      body: { scope: "chat", book: "1", entry: "note 2" },
    });
  });

  it("unstars by favorite id", async () => {
    await removeFavorite(1, 2);
    expect(lastRequest()).toMatchObject({ method: "DELETE", path: "/chats/1/favorites/2" });
  });

  it("reorders with the whole new order in one write", async () => {
    await reorderFavorites(1, [2, 1]);
    expect(lastRequest()).toEqual({
      method: "POST",
      path: "/chats/1/favorites/reorder",
      search: "",
      body: { ids: [2, 1] },
    });
  });

  it("creates a chat entry over the legacy note defaults", async () => {
    await createNoteEntry(1, "note 1", "my note");
    const request = lastRequest();
    expect(request.method).toBe("POST");
    expect(request.path).toBe("/lorebook/entry");
    const params = new URLSearchParams(request.search);
    expect(params.get("scope")).toBe("chat");
    expect(params.get("lorebook")).toBe("1");
    expect(params.get("entry")).toBe("note 1");
    expect(request.body).toEqual({ ...LEGACY_NOTE_SPEC, description: "my note" });
  });

  it("mirrors the server cap", () => {
    expect(FAVORITES_CAP).toBe(24);
  });
});

describe("after-write invalidation", () => {
  it("invalidates the favorites key and, for a note create, the book list", async () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries").mockResolvedValue(undefined);

    await invalidateFavorites(client, 1);
    expect(invalidate).toHaveBeenLastCalledWith({ queryKey: chatKeys.favorites(1) });

    await invalidateNoteCreate(client, 1);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: chatKeys.favorites(1) });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: LOREBOOK_BOOKS_KEY });
  });

  it("invalidates after each successful write, before the promise resolves", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    const invalidate = vi.spyOn(client, "invalidateQueries").mockResolvedValue(undefined);
    const holder: { writes: StarredWrites | null } = { writes: null };

    function Probe(): null {
      holder.writes = useStarredWrites(1);
      return null;
    }

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(createElement(QueryClientProvider, { client }, createElement(Probe)));
    });

    try {
      await waitUntil(() => holder.writes !== null);
      const writes = holder.writes as StarredWrites;

      await act(async () => {
        await writes.add("note 1");
      });
      expect(invalidate).toHaveBeenLastCalledWith({ queryKey: chatKeys.favorites(1) });
      expect(lastRequest()).toMatchObject({ method: "POST", path: "/chats/1/favorites" });

      invalidate.mockClear();
      await act(async () => {
        await writes.createNote("note 1", "body");
      });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: chatKeys.favorites(1) });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: LOREBOOK_BOOKS_KEY });
    } finally {
      await act(async () => {
        root.unmount();
      });
      client.clear();
      container.remove();
    }
  });
});

describe("firstFreeNoteName", () => {
  it("starts at 1 and skips every starred note name", () => {
    expect(firstFreeNoteName([])).toBe("note 1");
    expect(firstFreeNoteName(["note 1", "note 3", "hero"])).toBe("note 2");
    expect(firstFreeNoteName(["note 1", "note 2"])).toBe("note 3");
  });

  it("ignores names outside the exact `note <n>` shape", () => {
    expect(firstFreeNoteName(["Note 1", "note 0", "note x", "note 01x"])).toBe("note 1");
  });
});
