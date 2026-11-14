import { describe, expect, it } from "vitest";
import { currentGenerationTurns, latestGenerationByMember } from "./generations";
import type { ChatTurn } from "../api/types";

function turn(partial: Partial<ChatTurn>): ChatTurn {
  return {
    id: 0,
    ts: 0,
    role: "assistant",
    member: null,
    text: "",
    compressed: false,
    position: 0,
    ...partial,
  };
}

describe("generations", () => {
  it("ignores the greeting before any user turn", () => {
    const turns = [turn({ id: 1, role: "assistant", text: "greeting" })];
    expect(currentGenerationTurns(turns)).toEqual([]);
    expect(latestGenerationByMember(turns).size).toBe(0);
  });

  it("keeps only responses after the last user turn", () => {
    const turns = [
      turn({ id: 1, role: "user", text: "first" }),
      turn({ id: 2, role: "assistant", member: 0, text: "old" }),
      turn({ id: 3, role: "user", text: "second" }),
      turn({ id: 4, role: "assistant", member: 0, text: "universe" }),
      turn({ id: 5, role: "assistant", member: 2, origin: "party", text: "party" }),
    ];
    const current = currentGenerationTurns(turns);
    expect(current.map((t) => t.id)).toEqual([4, 5]);
    const latest = latestGenerationByMember(turns);
    expect(latest.get(0)?.text).toBe("universe");
    expect(latest.get(2)?.text).toBe("party");
  });

  it("uses the latest response per member", () => {
    const turns = [
      turn({ id: 1, role: "user" }),
      turn({ id: 2, role: "assistant", member: 0, text: "first" }),
      turn({ id: 3, role: "assistant", member: 0, text: "second" }),
    ];
    expect(latestGenerationByMember(turns).get(0)?.text).toBe("second");
  });
});
