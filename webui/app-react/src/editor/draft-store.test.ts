// draft-store: one module-level slice per surface id, one baseline per channel,
// one opaque token per channel (ui-editor-shell.md 4.6, E-03/E-04). The store is
// a registry, not an editor: dirty arrives from `@mantine/form` and is carried
// here verbatim, so these tests assert it never computes a verdict of its own.

import { describe, expect, it } from "vitest";
import {
  clearDraft,
  draftSnapshot,
  getChannelState,
  getDraftSlice,
  opaqueToken,
  setChannelState,
  subscribeDraft,
} from "./draft-store";
import type { DraftChannelState } from "./draft-store";

function state(overrides: Partial<DraftChannelState> = {}): DraftChannelState {
  return { values: {}, initial: {}, token: "", status: "clean", dirty: false, ...overrides };
}

describe("opaqueToken", () => {
  it("keeps strings, stringifies numbers, and maps absent values to empty", () => {
    expect(opaqueToken("rev-42")).toBe("rev-42");
    expect(opaqueToken("")).toBe("");
    expect(opaqueToken(7)).toBe("7");
    expect(opaqueToken(0)).toBe("0");
    expect(opaqueToken(-3)).toBe("-3");
    expect(opaqueToken(null)).toBe("");
    expect(opaqueToken(undefined)).toBe("");
    expect(opaqueToken(Number.NaN)).toBe("");
    expect(opaqueToken(Number.POSITIVE_INFINITY)).toBe("");
    expect(opaqueToken({ rev: 1 })).toBe("");
    expect(opaqueToken(true)).toBe("");
  });
});

describe("channel state", () => {
  it("carries the form's dirty verdict without computing one", () => {
    // Values equal the baseline but the form said dirty: carried verbatim.
    setChannelState("settings:verdict", "history", state({
      values: { pull: 2 },
      initial: { pull: 2 },
      dirty: true,
      status: "dirty",
    }));
    expect(getChannelState("settings:verdict", "history")?.dirty).toBe(true);
    // Values differ from the baseline but the form said clean: also verbatim.
    setChannelState("settings:verdict", "appearance", state({
      values: { scheme: "light" },
      initial: { scheme: "dark" },
      dirty: false,
      status: "clean",
    }));
    expect(getChannelState("settings:verdict", "appearance")?.dirty).toBe(false);
    clearDraft("settings:verdict");
  });

  it("stores a mirrored flag change without touching values", () => {
    const values = { pull: 2 };
    const initial = { pull: 2 };
    setChannelState("settings:mirror", "history", state({ values, initial, dirty: false }));
    setChannelState("settings:mirror", "history", state({
      values,
      initial,
      dirty: true,
      status: "dirty",
    }));
    const mirrored = getChannelState("settings:mirror", "history");
    expect(mirrored).toMatchObject({ values, initial, dirty: true, status: "dirty" });
    clearDraft("settings:mirror");
  });

  it("skips a write that changes no field", () => {
    const first = state({ values: { a: 1 }, initial: { a: 1 }, token: "rev-1", dirty: false });
    setChannelState("settings:same", "history", first);
    setChannelState("settings:same", "history", { ...first });
    expect(getChannelState("settings:same", "history")).toBe(first);
    clearDraft("settings:same");
  });
});

describe("draft slices", () => {
  it("survives an unmount/remount of the same surface id until the owner clears it", () => {
    setChannelState("settings:history", "history", state({
      values: { pull: 5 },
      initial: { pull: 2 },
      token: "rev-4",
      status: "dirty",
      dirty: true,
    }));
    // A host transfer unmounts the tree; nothing here keys on a component, so
    // "remount" is a fresh read of the same slice.
    const remounted = getDraftSlice("settings:history");
    expect(remounted?.history).toMatchObject({
      values: { pull: 5 },
      initial: { pull: 2 },
      token: "rev-4",
      status: "dirty",
      dirty: true,
    });
    expect(draftSnapshot("settings:history")).toBe(remounted);
    clearDraft("settings:history");
  });

  it("clearDraft removes only its own surface", () => {
    setChannelState("settings:one", "history", state({ values: { a: 1 }, initial: { a: 1 } }));
    setChannelState("settings:two", "history", state({ values: { b: 2 }, initial: { b: 2 } }));
    clearDraft("settings:one");
    expect(getDraftSlice("settings:one")).toBeUndefined();
    expect(getChannelState("settings:one", "history")).toBeUndefined();
    expect(getDraftSlice("settings:two")?.history.values).toEqual({ b: 2 });
    clearDraft("settings:two");
    expect(draftSnapshot("settings:two")).toBeUndefined();
  });
});

describe("subscribeDraft", () => {
  it("notifies only for its own surface and stops after unsubscribe", () => {
    let one = 0;
    let two = 0;
    const offOne = subscribeDraft("settings:s1", () => {
      one += 1;
    });
    const offTwo = subscribeDraft("settings:s2", () => {
      two += 1;
    });
    setChannelState("settings:s1", "history", state());
    expect(one).toBe(1);
    expect(two).toBe(0);
    setChannelState("settings:s2", "history", state());
    expect(one).toBe(1);
    expect(two).toBe(1);
    offOne();
    setChannelState("settings:s1", "appearance", state());
    expect(one).toBe(1);
    offTwo();
    clearDraft("settings:s1");
    clearDraft("settings:s2");
  });
});
