import { describe, expect, it } from 'vitest';
import serverCases from '../../../../../server/internal/scroll/testdata/budget_split.json';
import { budgetSplit, calculatedBudgetValue, percentShares, sharesWith } from '../scroll-budget-core';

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

  it('gives the room of a COT that is off to verbatim turns', () => {
    const off = budgetSplit(4096, from({ mode: 'advanced', cot: false }));
    expect(off.summary).toBe(0);
    expect(off.reserved).toBeCloseTo(0.15);
    expect(off.verbatim).toBeCloseTo(0.65);
    expect(off.compression).toBeCloseTo(0.2);
    // Simple knows no switch of its own.
    expect(budgetSplit(4096, from({ cot: false })).summary).toBeCloseTo(0.1);
    const full = { 'shares.reserved': 20, 'shares.verbatim': 50, 'shares.compression': 30 };
    expect(budgetSplit(4096, from({ mode: 'advanced', cot: true, ...full })).summary).toBe(0);
  });

  it('gives the room of compressed turns that are off to verbatim turns', () => {
    const off = budgetSplit(4096, from({ mode: 'advanced', compression: 'off' }));
    expect(off.verbatim).toBeCloseTo(0.75);
    expect(off.summary).toBeCloseTo(0.1);
    expect(budgetSplit(4096, from({ compression: 'off' })).compression).toBeCloseTo(0.2);
  });
});

describe('shares in percent', () => {
  const total = (split: Record<string, number>) => Object.values(split).reduce((n, share) => n + share, 0);
  const saved = (r: number, v: number, c: number, more = {}) =>
    from({ mode: 'advanced', 'shares.reserved': r, 'shares.verbatim': v, 'shares.compression': c, ...more });

  it('always add up to 100, whatever is switched off', () => {
    for (let size = 4000; size < 70000; size += 777) {
      for (const cot of [true, false]) {
        for (const compression of ['balanced', 'off']) {
          const { set, used } = percentShares(size, from({ mode: 'advanced', cot, compression }));
          expect(total({ ...set })).toBeCloseTo(100);
          expect(total({ ...used })).toBeCloseTo(100);
        }
      }
    }
    expect(percentShares(8192, from({ mode: 'advanced' })).used).toEqual({
      reserved: 15, verbatim: 55, compression: 20, summary: 10,
    });
    expect(percentShares(8192, saved(0.2, 0.5, 0.2)).used).toEqual({
      reserved: 20, verbatim: 50, compression: 20, summary: 10,
    });
  });

  it('leave the rest to COT when one of them changes', () => {
    const budget = saved(15, 55, 20);
    const { set } = percentShares(8192, budget);
    expect(sharesWith(set, budget, 'verbatim', 60)).toEqual({ reserved: 15, verbatim: 60, compression: 20 });
  });

  it('keep the share of a part that is off for when it comes back', () => {
    const noCompressed = saved(15, 55, 20, { compression: 'off' });
    const first = percentShares(8192, noCompressed);
    expect(first.used).toEqual({ reserved: 15, verbatim: 75, compression: 0, summary: 10 });
    expect(sharesWith(first.set, noCompressed, 'verbatim', 80)).toEqual({ reserved: 15, verbatim: 60, compression: 20 });
    expect(sharesWith(first.set, noCompressed, 'verbatim', 12)).toEqual({ reserved: 15, verbatim: 0, compression: 12 });

    const noCot = saved(15, 55, 20, { cot: false });
    const second = percentShares(8192, noCot);
    expect(second.used).toEqual({ reserved: 15, verbatim: 65, compression: 20, summary: 0 });
    expect(sharesWith(second.set, noCot, 'compression', 40)).toEqual({ reserved: 15, verbatim: 35, compression: 40 });
    expect(sharesWith(second.set, noCot, 'reserved', 80)).toEqual({ reserved: 80, verbatim: 0, compression: 20 });
  });
});

describe('calculated values', () => {
  it('follow the context size', () => {
    expect(calculatedBudgetValue(128000, 'rebuild_turns')).toBe(32);
    expect(calculatedBudgetValue(4000, 'rebuild_turns')).toBe(4);
    expect(calculatedBudgetValue(4000, 'recent_rounds')).toBe(4);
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
      expect(calculatedBudgetValue(size, 'rebuild_turns')).toBe(rebuild_turns);
    }
  });
});
