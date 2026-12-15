// @vitest-environment happy-dom
// Search hit -> turn resolution (ui-remaining-surfaces.md 13 P5.4a row 12,
// D-4a-3). A user hit names its own boundary; any other hit resolves to the
// nearest boundary at or before its position among the loaded pages, and an
// unloaded owner resolves to null so the caller can page or report "Turn not
// loaded". `jumpToTurn` is the one jump path.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChatTurn, SearchHit } from "../../chat/data/wire";
import { clearTurnJump, takeTurnJump } from "../../chat/state/turn-jump";
import { jumpToTurn, resolveHitTurnKey } from "./jump";

function row(overrides: Partial<ChatTurn> & { id: number; position: number }): ChatTurn {
  return {
    ts: 1_000,
    role: "assistant",
    member: null,
    text: "",
    compressed: false,
    ...overrides,
  };
}

function opener(id: number, position: number): ChatTurn {
  return row({ id, position, role: "user", member: 0, meta: { owner_kind: "user" } });
}

function hit(overrides: Partial<SearchHit> & { turn_id: number; position: number }): SearchHit {
  return {
    role: "assistant",
    created_at: 1_000,
    score: 1,
    snippet: "match",
    chat_id: 1,
    chat_name: "Chat",
    owner: "",
    ...overrides,
  };
}

const NEWEST = [
  opener(12, 100),
  row({ id: 13, position: 110 }),
  opener(20, 200),
  row({ id: 21, position: 210 }),
];

const OLDER = [opener(2, 10), row({ id: 3, position: 20 })];

beforeEach(() => {
  clearTurnJump();
  window.history.replaceState(null, "", "/react/chat/1");
});

afterEach(() => {
  window.history.replaceState(null, "", "/");
});

describe("resolveHitTurnKey", () => {
  it("resolves a user hit to its own row", () => {
    expect(resolveHitTurnKey(NEWEST, hit({ turn_id: 12, position: 100, role: "user" }))).toBe(12);
  });

  it("resolves an assistant hit to the nearest preceding boundary", () => {
    expect(resolveHitTurnKey(NEWEST, hit({ turn_id: 21, position: 210 }))).toBe(20);
    expect(resolveHitTurnKey(NEWEST, hit({ turn_id: 13, position: 110 }))).toBe(12);
  });

  it("resolves a greeting hit to the greeting row itself", () => {
    const rows = [
      opener(12, 100),
      row({ id: 13, position: 110 }),
      row({ id: 40, position: 200, origin: "greeting" }),
    ];
    expect(resolveHitTurnKey(rows, hit({ turn_id: 40, position: 200 }))).toBe(40);
  });

  it("resolves an older hit only after its owning page is loaded", () => {
    const olderHit = hit({ turn_id: 3, position: 20 });
    expect(resolveHitTurnKey(NEWEST, olderHit)).toBeNull();
    expect(resolveHitTurnKey([...NEWEST, ...OLDER], olderHit)).toBe(2);
  });

  it("answers null when no boundary precedes the hit at all", () => {
    expect(resolveHitTurnKey(NEWEST, hit({ turn_id: 1, position: 5 }))).toBeNull();
    expect(resolveHitTurnKey([], hit({ turn_id: 1, position: 5 }))).toBeNull();
  });

  it("rejects a non-positive user turn id instead of jumping to it", () => {
    expect(resolveHitTurnKey(NEWEST, hit({ turn_id: 0, position: 100, role: "user" }))).toBeNull();
  });
});

describe("jumpToTurn", () => {
  it("writes the master's one-shot jump target for the opener id", () => {
    jumpToTurn(1, 9);
    expect(takeTurnJump(1)).toBe("turn:9");
    // One shot: the same call never delivers twice.
    expect(takeTurnJump(1)).toBeNull();
  });
});
