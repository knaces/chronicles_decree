import { describe, expect, it } from 'vitest';
import type { AdminLoadResponse, UsageTotals } from '@/contracts/wire.generated';
import { lastActiveLabel, loadFigures, processorShare, usageLabel } from '../admin/admin-users-core';

const totals = (values: Partial<UsageTotals>) =>
  ({
    calls: 1, prompt_tokens: 0, completion_tokens: 0, est_prompt_tokens: 0, est_completion_tokens: 0,
    images: 0, cost_calls: 0, cost_usd: 0, priced_calls: 0, est_cost_usd: 0, ...values,
  }) as UsageTotals;

const reading = (at: number, cpu_ms: number): AdminLoadResponse => ({
  at,
  server: { cpu_ms, cpus: 4, memory_bytes: 1024, disk_free_bytes: 0 },
  accounts: [{ account_id: 'a', online: true, running: 0, waiting: 0 }],
});

describe('admin user overview texts', () => {
  it('says when an account was last active', () => {
    const now = 10_000_000_000;
    expect(lastActiveLabel(0, false, now)).toBe('Never');
    expect(lastActiveLabel(0, true, now)).toBe('Online now');
    expect(lastActiveLabel(now - 30_000, false, now)).toBe('Just now');
    expect(lastActiveLabel(now - 26 * 3_600_000, false, now)).toBe('1 day ago');
  });

  it('names tokens and cost, and marks estimates', () => {
    expect(usageLabel(totals({ calls: 0 }))).toBe('None');
    expect(usageLabel(totals({ prompt_tokens: 1_200_000, completion_tokens: 34_000, cost_calls: 1, cost_usd: 3.2 }))).toBe(
      '1.2M tokens, $3.200',
    );
    expect(usageLabel(totals({ est_prompt_tokens: 900, priced_calls: 1, est_cost_usd: 0.5 }))).toBe('~900 tokens, ~$0.500');
  });

  it('reads the processor share from two readings', () => {
    expect(processorShare(reading(0, 0), reading(1000, 1000))).toBe(25);
    // A restarted server counts from zero again.
    expect(processorShare(reading(0, 5000), reading(1000, 10))).toBeNull();
    const figures = Object.fromEntries(loadFigures(null, reading(0, 0)).map((entry) => [entry.key, entry.value]));
    expect(figures).toEqual({ online: '1', work: 'none', processor: '...', memory: '1.00 KiB', disk: 'unknown' });
  });
});
