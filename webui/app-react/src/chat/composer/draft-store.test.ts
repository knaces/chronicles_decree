// draft-store: per-chat persisted composer draft (ui-composer-jobs.md C-8,
// section 11 Phase 1 rows `draft-survives-chat-switch`,
// `draft-survives-reload`, `draft-cleared-on-accept` storage side).

import { describe, expect, it } from "vitest";
import type { StateStorage } from "zustand/middleware";
import {
  DRAFT_MAX_CHATS,
  DRAFT_TTL_MS,
  createDraftStore,
  draftStorageKey,
  insertComposerText,
  pruneDrafts,
  useDraftStore,
} from "./draft-store";
import type { DraftEntry } from "./draft-store";

interface TestStorage {
  storage: StateStorage;
  raw: () => string | null;
}

function testStorage(): TestStorage {
  let raw: string | null = null;
  return {
    storage: {
      getItem: () => raw,
      setItem: (_name, value) => {
        raw = value;
      },
      removeItem: () => {
        raw = null;
      },
    },
    raw: () => raw,
  };
}

describe("draftStorageKey", () => {
  it("defaults to the documented profile scope", () => {
    expect(draftStorageKey()).toBe("chronicles.draft.default");
    expect(draftStorageKey("alice")).toBe("chronicles.draft.alice");
  });
});

describe("draft-survives-chat-switch", () => {
  it("keeps each chat isolated", () => {
    const store = createDraftStore({ storage: null, listen: false });
    store.getState().setText(1, "alpha");
    store.getState().setText(2, "beta");

    expect(store.getState().byChat["1"]?.text).toBe("alpha");
    expect(store.getState().byChat["2"]?.text).toBe("beta");
    expect(store.getState().byChat["1"]?.text).not.toBe("beta");
  });

  it("removes only the cleared chat", () => {
    const store = createDraftStore({ storage: null, listen: false });
    store.getState().setText(1, "alpha");
    store.getState().setText(2, "beta");
    store.getState().clear(1);

    expect(store.getState().byChat["1"]).toBeUndefined();
    expect(store.getState().byChat["2"]?.text).toBe("beta");
  });
});

describe("draft-survives-reload", () => {
  it("hydrates a second store synchronously from shared storage", () => {
    const shared = testStorage();
    const now = 1_700_000_000_000;
    const first = createDraftStore({ storage: shared.storage, listen: false, now: () => now });
    first.getState().setText(1, "alpha");

    const second = createDraftStore({ storage: shared.storage, listen: false, now: () => now });
    expect(second.getState().byChat["1"]).toEqual({ text: "alpha", updatedAt: now });
    expect(second.getState().activeChat).toBeNull();
  });

  it("prunes stale entries while hydrating", () => {
    const shared = testStorage();
    const now = 1_700_000_000_000;
    const stale = createDraftStore({
      storage: shared.storage,
      listen: false,
      now: () => now - DRAFT_TTL_MS - 1,
    });
    stale.getState().setText(1, "stale");

    const fresh = createDraftStore({ storage: shared.storage, listen: false, now: () => now });
    expect(fresh.getState().byChat).toEqual({});
  });
});

describe("empty text", () => {
  it("deletes the entry instead of storing an empty draft", () => {
    const store = createDraftStore({ storage: null, listen: false });
    store.getState().setText(1, "alpha");
    store.getState().setText(1, "");
    expect(store.getState().byChat["1"]).toBeUndefined();
  });
});

describe("insertComposerText", () => {
  it("appends the text behind a blank line and never replaces the draft", () => {
    const store = createDraftStore({ storage: null, listen: false, now: () => 111 });
    store.getState().setText(1, "first line");
    store.getState().insertComposerText(1, "second line");

    expect(store.getState().byChat["1"]).toEqual({
      text: "first line\n\nsecond line",
      updatedAt: 111,
    });
  });

  it("trims trailing whitespace from the current draft before adding the separator", () => {
    const store = createDraftStore({ storage: null, listen: false });
    store.getState().setText(1, "keep me  \n\t ");
    store.getState().insertComposerText(1, "note body");

    expect(store.getState().byChat["1"]?.text).toBe("keep me\n\nnote body");
  });

  it("writes the text alone when there is no draft or only whitespace", () => {
    const store = createDraftStore({ storage: null, listen: false });
    store.getState().insertComposerText(1, "solo");
    expect(store.getState().byChat["1"]?.text).toBe("solo");

    store.getState().setText(2, "   ");
    store.getState().insertComposerText(2, "clean");
    expect(store.getState().byChat["2"]?.text).toBe("clean");
  });

  it("is a no-op for empty text and a non-positive chat", () => {
    const store = createDraftStore({ storage: null, listen: false });
    store.getState().setText(1, "keep me");
    store.getState().insertComposerText(1, "");
    expect(store.getState().byChat["1"]?.text).toBe("keep me");

    store.getState().insertComposerText(0, "junk");
    store.getState().insertComposerText(-2, "junk");
    expect(store.getState().byChat["0"]).toBeUndefined();
    expect(store.getState().byChat["-2"]).toBeUndefined();
  });

  it("binds the module export to the document store", () => {
    useDraftStore.setState({ byChat: {}, activeChat: null });
    useDraftStore.getState().insertComposerText(9, "base");
    insertComposerText(9, "added");
    expect(useDraftStore.getState().byChat["9"]?.text).toBe("base\n\nadded");
  });
});

describe("pruneDrafts", () => {
  it("drops entries older than the TTL", () => {
    const now = 1_700_000_000_000;
    const byChat: Record<string, DraftEntry> = {
      fresh: { text: "a", updatedAt: now - 60_000 },
      edge: { text: "b", updatedAt: now - DRAFT_TTL_MS },
      stale: { text: "c", updatedAt: now - DRAFT_TTL_MS - 1 },
    };
    const pruned = pruneDrafts(byChat, now);
    expect(Object.keys(pruned).sort()).toEqual(["edge", "fresh"]);
    expect(byChat.stale).toBeDefined();
  });

  it("keeps the newest 50 chats", () => {
    const now = 1_700_000_000_000;
    const byChat = Object.fromEntries(
      Array.from({ length: DRAFT_MAX_CHATS + 10 }, (_, index) => [
        String(index),
        { text: `t${index}`, updatedAt: now - index },
      ]),
    );
    const pruned = pruneDrafts(byChat, now);
    expect(Object.keys(pruned)).toHaveLength(DRAFT_MAX_CHATS);
    expect(pruned["0"]?.text).toBe("t0");
    expect(pruned[String(DRAFT_MAX_CHATS - 1)]).toBeDefined();
    expect(pruned[String(DRAFT_MAX_CHATS)]).toBeUndefined();
  });
});

describe("partialize", () => {
  it("persists byChat only", () => {
    const shared = testStorage();
    const store = createDraftStore({ storage: shared.storage, listen: false });
    store.getState().setActive(7);
    store.getState().setText(1, "alpha");

    const payload = JSON.parse(shared.raw() ?? "null") as {
      state?: Record<string, unknown>;
      version?: number;
    };
    expect(payload.version).toBe(1);
    expect(payload.state).toEqual({
      byChat: { "1": { text: "alpha", updatedAt: expect.any(Number) } },
    });
    expect(payload.state && "activeChat" in payload.state).toBe(false);
  });
});

describe("quota failure", () => {
  it("keeps the previous snapshot and never throws", () => {
    let raw: string | null = null;
    let denyWrites = false;
    const storage: StateStorage = {
      getItem: () => raw,
      setItem: (_name, value) => {
        if (denyWrites) throw new Error("quota exceeded");
        raw = value;
      },
      removeItem: () => {
        raw = null;
      },
    };
    const store = createDraftStore({ storage, listen: false });
    store.getState().setText(1, "first");
    const snapshot = raw;

    denyWrites = true;
    expect(() => store.getState().setText(1, "second")).not.toThrow();
    expect(store.getState().byChat["1"]?.text).toBe("second");
    expect(raw).toBe(snapshot);
  });
});
