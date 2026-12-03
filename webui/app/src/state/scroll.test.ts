import { describe, expect, it } from "vitest";
import { effectiveScroll, normalizeLore } from "./scroll";

describe("scroll settings", () => {
  it("reads grouping and lore from the stored profile value", () => {
    const stored = effectiveScroll({
      turn_grouping: "party_rows",
      party_turn_grouping: "full_round",
      lore: {
        tokens: 2200,
        percent: 30,
        transient_percent: 55,
        append_tokens: 400,
        append_percent: 15,
        allow_overage: true,
      },
    });
    expect(stored.turn_grouping).toBe("party_rows");
    expect(stored.party_turn_grouping).toBe("full_round");
    expect(stored.lore).toEqual({
      tokens: 2200,
      percent: 30,
      transient_percent: 55,
      append_tokens: 400,
      append_percent: 15,
      allow_overage: true,
    });
  });

  it("defaults missing lore leaves without reading a connection budget", () => {
    const stored = effectiveScroll({ lore: { percent: 40 } });
    expect(stored.turn_grouping).toBe("full_round");
    expect(stored.party_turn_grouping).toBe("party_rows");
    expect(stored.lore.percent).toBe(40);
    expect(stored.lore.tokens).toBe(0);
    expect(stored.lore.append_percent).toBe(10);
    expect(stored.lore.allow_overage).toBe(false);
  });

  it("clamps lore leaves to the server limits", () => {
    const lore = normalizeLore({
      tokens: -5,
      percent: 500,
      transient_percent: 200,
      append_tokens: 999999,
      append_percent: -1,
    });
    expect(lore.tokens).toBe(0);
    expect(lore.percent).toBe(80);
    expect(lore.transient_percent).toBe(100);
    expect(lore.append_tokens).toBe(64000);
    expect(lore.append_percent).toBe(0);
  });
});
