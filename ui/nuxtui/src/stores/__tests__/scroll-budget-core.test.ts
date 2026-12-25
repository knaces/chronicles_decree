import { describe, expect, it } from 'vitest';
import { budgetSplit, replyReserve } from '../scroll-budget-core';

const from = (values: Record<string, unknown>) => (key: string) => values[key];

describe('budgetSplit', () => {
  it('moves the Auto split between the ramp ends', () => {
    const small = budgetSplit(4096, from({}));
    expect(small.reserved).toBeCloseTo(0.15);
    expect(small.verbatim).toBeCloseTo(0.55);
    const large = budgetSplit(200000, from({}));
    expect(large.reserved).toBeCloseTo(0.2);
    expect(large.compression).toBeCloseTo(0.25);
    expect(large.summary).toBeCloseTo(0.1);
  });

  it('gives Traditional everything but the reserve, word for word', () => {
    expect(budgetSplit(4096, from({ preset: 'traditional' }))).toEqual({
      reserved: 0.15, verbatim: 0.85, compression: 0, summary: 0,
    });
  });

  it('reads advanced shares as percent or fractions and leaves the rest to the summary', () => {
    const shares = (r: number, v: number, c: number) =>
      from({ mode: 'advanced', 'shares.reserved': r, 'shares.verbatim': v, 'shares.compression': c });
    expect(budgetSplit(8192, shares(20, 50, 20)).summary).toBeCloseTo(0.1);
    expect(budgetSplit(8192, shares(0.2, 0.5, 0.2)).summary).toBeCloseTo(0.1);
    // Over 100 the server uses the simple split.
    expect(budgetSplit(8192, shares(50, 50, 20)).reserved).toBeCloseTo(0.15);
  });

  it('hands the compression share to the summary when compression is off', () => {
    expect(budgetSplit(4096, from({ compression: 'off' })).summary).toBeCloseTo(0.3);
  });
});

describe('replyReserve', () => {
  it('starts at 4,096, less when the context is small or the model answers with less', () => {
    expect(replyReserve(200000, null)).toBe(4096);
    expect(replyReserve(8192, null)).toBe(2048);
    expect(replyReserve(200000, 3000)).toBe(3000);
  });
});
