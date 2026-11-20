import { describe, expect, it } from "vitest";
import { describeDiff, diffPrompts } from "./prompt-diff";

const scene = [
  { role: "system", content: "static prefix" },
  { role: "user", content: "hello" },
  { role: "assistant", content: "hi" },
];

describe("prompt diff", () => {
  it("reports identical sequences", () => {
    const diff = diffPrompts(scene, scene);
    expect(diff.kind).toBe("same");
    expect(diff.shared).toBe(3);
    expect(diff.firstDivergence).toBeNull();
    expect(describeDiff(diff)).toContain("identical");
  });

  it("finds the first differing message", () => {
    const party = [
      { role: "system", content: "static prefix" },
      { role: "user", content: "hello" },
      { role: "system", content: "party instructions" },
    ];
    const diff = diffPrompts(scene, party);
    expect(diff.kind).toBe("content");
    expect(diff.shared).toBe(2);
    expect(diff.sharedChars).toBe("static prefix".length + "hello".length);
    expect(diff.firstDivergence).toBe(2);
    expect(describeDiff(diff)).toBe("shares 2 message(s) · diverges at #3");
  });

  it("treats a shorter sequence as a prefix", () => {
    const diff = diffPrompts(scene, scene.slice(0, 2));
    expect(diff.kind).toBe("prefix");
    expect(diff.shared).toBe(2);
    expect(diff.firstDivergence).toBeNull();
    expect(describeDiff(diff)).toBe("shares 2 message(s) · 1 extra message(s)");
  });

  it("diverges immediately on a role change", () => {
    const diff = diffPrompts(scene, [{ role: "user", content: "static prefix" }]);
    expect(diff.firstDivergence).toBe(0);
    expect(diff.shared).toBe(0);
    expect(diff.sharedChars).toBe(0);
  });
});
