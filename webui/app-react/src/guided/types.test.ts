// Guided session vocabulary (ui-collections-guided.md 5.4): the key is the only
// session index, and a pristine state has all four kind slots.

import { describe, expect, it } from "vitest";
import {
  emptyGuidedState,
  getGuidedSession,
  guidedSessionKey,
  isGuidedKind,
  parseGuidedSessionKey,
} from "./types";

describe("guidedSessionKey", () => {
  it("round-trips host surface, host entity, and kind", () => {
    const key = guidedSessionKey("library:universes", "7L7_Harbor", "scenario");
    expect(key).toBe("library:universes#7L7_Harbor#scenario");
    expect(parseGuidedSessionKey(key)).toEqual({
      hostSurfaceId: "library:universes",
      hostEntityKey: "7L7_Harbor",
      kind: "scenario",
    });
  });

  it("rejects a malformed key or an unknown kind", () => {
    expect(parseGuidedSessionKey("library:universes#scenario")).toBeNull();
    expect(parseGuidedSessionKey("library:universes#Harbor#lore")).toBeNull();
    expect(parseGuidedSessionKey("#Harbor#scenario")).toBeNull();
    expect(parseGuidedSessionKey("library:universes##scenario")).toBeNull();
    expect(parseGuidedSessionKey("library:universes#Harbor")).toBeNull();
  });

  it("recognizes the closed kind set", () => {
    expect(isGuidedKind("greeting")).toBe(true);
    expect(isGuidedKind("lorebook")).toBe(false);
  });
});

describe("emptyGuidedState", () => {
  it("starts every kind slot blank and request-free", () => {
    const state = emptyGuidedState();
    for (const kind of ["universe", "character", "scenario", "greeting"] as const) {
      expect(state.byKind[kind].inputs).toEqual({
        connectionId: "",
        brief: "",
        refs: {},
        count: 1,
      });
      expect(state.byKind[kind].requests).toEqual([]);
    }
  });

  it("reads a session without creating one", () => {
    const session = emptyGuidedState();
    const state = { [guidedSessionKey("s", "e", "universe")]: session };
    expect(getGuidedSession(state, guidedSessionKey("s", "e", "universe"))).toBe(session);
    expect(getGuidedSession(state, guidedSessionKey("s", "other", "universe"))).toBeUndefined();
  });
});
