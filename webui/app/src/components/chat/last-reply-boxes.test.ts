import { describe, expect, it } from "vitest";
import { canSwipe, greetingTurn, pendingBoxes } from "./last-reply-boxes";
import type { ChatTurn, PartyJob } from "../../api/types";

function turn(patch: Partial<ChatTurn>): ChatTurn {
  return { id: 1, role: "assistant", text: "t", position: 1000, ...patch } as ChatTurn;
}

describe("last-reply box builders", () => {
  it("renders the live main buffer and party jobs", () => {
    const boxes = pendingBoxes({
      jobs: { 4: { state: "generating", text: "partial" } as PartyJob },
      streaming: true,
      buffer: "main text",
      reasoning: "why",
      partyVisible: true,
      memberName: (id) => `m${id}`,
    });
    expect(boxes.map((box) => box.key)).toEqual(["main", "job:4"]);
    expect(boxes[0]).toMatchObject({ name: "Universe", text: "main text", state: "generating" });
    expect(boxes[1]).toMatchObject({ name: "m4", text: "partial", state: "generating" });
  });

  it("classifies swipes and greetings", () => {
    expect(canSwipe(turn({ role: "assistant" }))).toBe(true);
    expect(canSwipe(turn({ role: "user" }))).toBe(false);
    expect(canSwipe(turn({ meta: { system: true } } as never))).toBe(false);
    expect(greetingTurn(turn({ meta: { owner_kind: "greeting" } } as never))).toBe(true);
  });
});
