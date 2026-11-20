import { describe, expect, it } from "vitest";
import { partyDraftFor } from "./party";
import type { DraftState } from "../api/types";

function draft(patch: Partial<DraftState>): DraftState {
  return {
    draft_key: "k",
    group_id: "g",
    slot: "s",
    kind: "party",
    owner_kind: "party",
    target_kind: "party",
    variants: ["v"],
    index: 0,
    total: 1,
    dirty: false,
    stale: false,
    can_regenerate: true,
    position: 1000,
    ...patch,
  };
}

describe("party draft selection", () => {
  it("returns the live draft for the member", () => {
    const drafts = {
      a: draft({ draft_key: "a", owner_member: 1 }),
      b: draft({ draft_key: "b", owner_member: 2 }),
    };
    expect(partyDraftFor(drafts, 1)?.draft_key).toBe("a");
    expect(partyDraftFor(drafts, 3)).toBeNull();
  });

  it("ignores pending placeholders and non-party drafts", () => {
    const drafts = {
      pending: draft({ draft_key: "pending", owner_member: 1, total: 0 }),
      main: draft({ draft_key: "main", owner_member: 1, kind: "reply" }),
    };
    expect(partyDraftFor(drafts, 1)).toBeNull();
  });
});
