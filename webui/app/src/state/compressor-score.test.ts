import { describe, expect, it } from "vitest";
import { keepTokenIds, sigmoidKeep, tokenSalience } from "./compressor-score";

describe("compressor token salience", () => {
  it("keeps the highest LLMLingua keep/drop probabilities", () => {
    // Three tokens; token index 1 has the highest keep probability.
    const logits = {
      dims: [1, 3, 2],
      data: [
        5, -5, // token 0: drop
        -5, 5, // token 1: keep
        1, 0, // token 2: ~0.27 keep
      ],
    };
    const ids = [10, 11, 12];
    const scores = tokenSalience(logits, ids);
    expect(scores[1]).toBeGreaterThan(scores[2]!);
    expect(scores[2]).toBeGreaterThan(scores[0]!);
    expect(keepTokenIds(logits, ids, 1 / 3)).toEqual([11]);
    expect(sigmoidKeep(0, 0)).toBeCloseTo(0.5);
  });

  it("scores base-model vocabulary logits by token entropy", () => {
    const logits = {
      dims: [1, 3, 4],
      data: [
        10, 0, 0, 0, // confident prediction: low entropy
        0, 0, 0, 0, // uniform: ln(4)
        2, 2, 0, 0, // mildly uncertain
      ],
    };
    const ids = [0, 1, 2];
    const scores = tokenSalience(logits, ids);
    expect(scores[1]).toBeGreaterThan(scores[2]!);
    expect(scores[2]).toBeGreaterThan(scores[0]!);
    expect(keepTokenIds(logits, ids, 1 / 3)).toEqual([1]);
  });

  it("always keeps special tokens", () => {
    const logits = {
      dims: [1, 2, 4],
      data: [
        10, 0, 0, 0, // low entropy
        0, 0, 0, 0, // high entropy
      ],
    };
    expect(keepTokenIds(logits, [0, 1], 0.5, new Set([0]))).toContain(0);
  });
});
