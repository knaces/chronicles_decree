import { describe, expect, it } from "vitest";
import {
  CONTEXT_SECTIONS,
  contextMetrics,
  formatTokens,
  groupContext,
  groupsForTab,
  meterText,
} from "./context";
import type { ContextBlock, ContextPayload } from "../api/types";

function block(patch: Partial<ContextBlock>): ContextBlock {
  return {
    section: "scroll",
    source: "chat-turn",
    tokens: 10,
    text: "t",
    ...patch,
  } as ContextBlock;
}

function payload(blocks: ContextBlock[], patch: Partial<ContextPayload> = {}): ContextPayload {
  return {
    blocks,
    total_tokens: blocks.reduce((sum, b) => sum + b.tokens, 0),
    max_window: 40000,
    rebuild_turns: 16,
    turns_since_rebuild: 4,
    ...patch,
  };
}

describe("context helpers", () => {
  it("groups blocks by section in prompt order and keeps block order", () => {
    const groups = groupContext(
      payload([
        block({ section: "volatile", source: "chat-turn", tokens: 5 }),
        block({ section: "static", source: "card-instruction", tokens: 7 }),
        block({ section: "static", source: "chat-define", tokens: 3 }),
        block({ section: "transient", source: "lorebook-transient", tokens: 2 }),
      ]),
    );
    expect(groups.map((g) => g.section)).toEqual(["static", "transient", "volatile"]);
    expect(CONTEXT_SECTIONS).toEqual(["static", "scroll", "transient", "volatile"]);
    expect(groups[0].tokens).toBe(10);
    expect(groups[0].blocks.map((b) => b.source)).toEqual(["card-instruction", "chat-define"]);
    expect(groups[2].blocks[0].tokens).toBe(5);
  });

  it("ignores unknown sections instead of misplacing them", () => {
    const groups = groupContext(payload([block({ section: "bogus" as never })]));
    expect(groups).toEqual([]);
  });

  it("splits groups by inspector tab", () => {
    const p = payload([
      block({ section: "static", source: "card-instruction" }),
      block({ section: "scroll", source: "chat-turn" }),
      block({ section: "transient", source: "lorebook-transient" }),
      block({ section: "volatile", source: "chat-turn" }),
    ]);
    expect(groupsForTab(p, "settings")).toEqual([]);
    expect(groupsForTab(p, "static").map((g) => g.section)).toEqual(["static", "scroll"]);
    expect(groupsForTab(p, "volatile").map((g) => g.section)).toEqual(["transient", "volatile"]);
  });

  it("computes budget metrics", () => {
    const m = contextMetrics(
      payload(
        [
          block({ tokens: 1000 }),
          block({ tokens: 2000, compressed: true }),
          block({ tokens: 500, source: "summary-head" }),
        ],
        { total_tokens: 3500, max_window: 10000, rebuild_turns: 16, turns_since_rebuild: 6 },
      ),
    );
    expect(m.used).toBe(3500);
    expect(m.max).toBe(10000);
    expect(m.percent).toBe(35);
    expect(m.rebuildIn).toBe(10);
    expect(m.compressedTurns).toBe(1);
    expect(m.summaryTokens).toBe(500);
  });

  it("clamps percent and survives an empty payload", () => {
    expect(contextMetrics(null).percent).toBe(0);
    const over = contextMetrics(payload([block({ tokens: 50000 })], { total_tokens: 50000, max_window: 40000 }));
    expect(over.percent).toBe(100);
  });

  it("formats compact token counts and the meter text", () => {
    expect(formatTokens(0)).toBe("0");
    expect(formatTokens(960)).toBe("960");
    expect(formatTokens(1234)).toBe("1.2k");
    expect(formatTokens(18400)).toBe("18.4k");
    expect(formatTokens(40000)).toBe("40k");
    expect(meterText(null)).toBe("");
    expect(
      meterText(payload([block({ tokens: 18400 })], { total_tokens: 18400, turns_since_rebuild: 4 })),
    ).toBe("ctx 46% (18.4k/40k) · rb 12/16");
  });
});
