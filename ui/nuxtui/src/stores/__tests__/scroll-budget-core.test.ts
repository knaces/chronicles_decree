import { describe, expect, it } from 'vitest';
import serverCases from '../../../../../server/internal/scroll/testdata/budget_split.json';
import { budgetSplit, calculatedBudgetValue } from '../scroll-budget-core';

const from = (values: Record<string, unknown>) => (key: string) => values[key];

describe('budgetSplit', () => {
  it('moves the Auto split with the context size', () => {
    const small = budgetSplit(4096, from({}));
    expect(small.reserved).toBeCloseTo(0.15);
    expect(small.verbatim).toBeCloseTo(0.55);
    const large = budgetSplit(200000, from({}));
    expect(large.reserved).toBeCloseTo(0.2);
    expect(large.compression).toBeCloseTo(0.25);
    expect(large.summary).toBeCloseTo(0.1);
  });

  it('gives Traditional everything but the reserve, word for word', () => {
    const split = { reserved: 0.15, verbatim: 0.85, compression: 0, summary: 0 };
    expect(budgetSplit(4096, from({ preset: 'traditional' }))).toEqual(split);
    expect(budgetSplit(4096, from({ mode: 'advanced', preset: 'traditional' }))).toEqual(split);
  });

  it('reads advanced shares as percent or fractions and leaves the rest to the summary', () => {
    const shares = (r: number, v: number, c: number) =>
      from({ mode: 'advanced', 'shares.reserved': r, 'shares.verbatim': v, 'shares.compression': c });
    expect(budgetSplit(8192, shares(20, 50, 20)).summary).toBeCloseTo(0.1);
    expect(budgetSplit(8192, shares(0.2, 0.5, 0.2)).summary).toBeCloseTo(0.1);
    // Over 100 the server uses the simple split.
    expect(budgetSplit(8192, shares(50, 50, 20)).reserved).toBeCloseTo(0.15);
  });

  it('gives the room of a COT that is off, or has none, to the other parts', () => {
    const off = budgetSplit(4096, from({ mode: 'advanced', cot: false }));
    expect(off.summary).toBe(0);
    expect(off.reserved).toBeCloseTo(0.15);
    expect(off.verbatim / off.compression).toBeCloseTo(0.55 / 0.2);
    expect(off.verbatim + off.compression).toBeCloseTo(0.85);
    // Simple knows no switch of its own.
    expect(budgetSplit(4096, from({ cot: false })).summary).toBeCloseTo(0.1);
    const full = { 'shares.reserved': 20, 'shares.verbatim': 50, 'shares.compression': 30 };
    expect(budgetSplit(4096, from({ mode: 'advanced', cot: true, ...full })).summary).toBe(0);
  });

  it('hands the compression share to the summary when compression is off', () => {
    expect(budgetSplit(4096, from({ mode: 'advanced', compression: 'off' })).summary).toBeCloseTo(0.3);
    expect(budgetSplit(4096, from({ compression: 'off' })).summary).toBeCloseTo(0.1);
  });
});

describe('calculated values', () => {
  it('follow the context size, and the shares never pass 100', () => {
    const at = (size: number, key: string) => calculatedBudgetValue(size, key, from({ mode: 'advanced' }));
    expect(at(8192, 'shares.reserved')).toBe(15);
    expect(at(65536, 'shares.verbatim')).toBe(45);
    expect(at(128000, 'rebuild_turns')).toBe(32);
    expect(at(4000, 'rebuild_turns')).toBe(4);
    for (let size = 4000; size < 70000; size += 777) {
      const sum = ['reserved', 'verbatim', 'compression'].reduce((n, key) => n + at(size, `shares.${key}`)!, 0);
      expect(sum).toBeLessThanOrEqual(100);
    }
  });

  it('give the same split as the server', () => {
    const cases = serverCases as {
      budget: Record<string, unknown> & { shares: Record<string, number> };
      context_size: number;
      targets: Record<string, number>;
      rebuild_turns: number;
    }[];
    expect(cases.length).toBeGreaterThan(40);
    for (const { budget, context_size: size, targets, rebuild_turns } of cases) {
      const read = (key: string) =>
        key.startsWith('shares.') ? budget.shares[key.slice('shares.'.length)] : budget[key];
      const split = budgetSplit(size, read);
      for (const [name, tokens] of Object.entries(targets)) {
        // The server rounds each share and gives the rest to the summary.
        expect(Math.abs(split[name as keyof typeof split] * size - tokens), `${JSON.stringify(budget)} ${size} ${name}`)
          .toBeLessThanOrEqual(2);
      }
      expect(calculatedBudgetValue(size, 'rebuild_turns', read)).toBe(rebuild_turns);
    }
  });
});
