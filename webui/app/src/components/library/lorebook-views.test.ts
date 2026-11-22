// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { entryItems } from "./lorebook-views";
import type { LorebookBookDetail } from "../../api/types";

function book(): LorebookBookDetail {
  return {
    type: "user",
    id: "notes",
    name: "notes",
    entries: {
      gate: {
        description: "A sealed gate.",
        enabled: true,
        match: { keyword: { list: ["gate"], fuzzy: true } },
      },
      omen: {
        description: "A bad omen.",
        enabled: false,
        transient: true,
        probability: 20,
      },
    },
  };
}

describe("lorebook entry rows", () => {
  it("uses a leading toggle for the enabled gate and keeps transient on the right", () => {
    const [gate, omen] = entryItems(book());
    expect(gate.toggle).toEqual({ checked: true, title: "Enable or disable this entry" });
    expect(gate.badges).toEqual([]);
    expect(omen.toggle?.checked).toBe(false);
    expect(omen.badges).toEqual(["transient"]);
    // The old on/off badge is gone: the switch carries that state.
    expect(gate.badges).not.toContain("on");
    expect(omen.badges).not.toContain("off");
  });
});
