import { describe, expect, it } from 'vitest';
import {
  createRetryableBoot,
  shouldReconcileChatOnJob,
  uiStateFrameSeq,
} from '../worker-core';

describe('createRetryableBoot', () => {
  it('latches successful runs and resets after false results or errors', async () => {
    let calls = 0;
    let succeeds = false;
    const boot = createRetryableBoot(async () => {
      calls++;
      return succeeds;
    });

    await boot.ensure();
    expect(calls).toBe(1);
    // Failed run did not latch: next caller retries.
    succeeds = true;
    await boot.ensure();
    expect(calls).toBe(2);
    // Successful run latches: further callers reuse the promise.
    await boot.ensure();
    expect(calls).toBe(2);

    boot.reset();
    await boot.ensure();
    expect(calls).toBe(3);
  });

  it('dedupes concurrent callers and resets when the run throws', async () => {
    let calls = 0;
    let fail = true;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const boot = createRetryableBoot(async () => {
      calls++;
      await gate;
      if (fail) throw new Error('network down');
      return true;
    });

    const first = boot.ensure();
    const second = boot.ensure();
    release();
    await expect(first).rejects.toThrow('network down');
    await expect(second).rejects.toThrow('network down');
    expect(calls).toBe(1);

    fail = false;
    await boot.ensure();
    expect(calls).toBe(2);
  });
});

describe('shouldReconcileChatOnJob', () => {
  it('triggers for regenerate/party jobs and not ordinary sends/images', () => {
    expect(shouldReconcileChatOnJob({ kind: 'regenerate' })).toBe(true);
    expect(shouldReconcileChatOnJob({ kind: 'party' })).toBe(true);
    expect(shouldReconcileChatOnJob({ operation: 'regenerate' })).toBe(true);
    expect(shouldReconcileChatOnJob({ operation: 'party' })).toBe(true);
    expect(shouldReconcileChatOnJob({ actionType: 'regenerate' })).toBe(true);
    expect(shouldReconcileChatOnJob({ actionType: 'party' })).toBe(true);
    expect(shouldReconcileChatOnJob({ kind: 'reply', operation: 'send' })).toBe(false);
    expect(shouldReconcileChatOnJob({ kind: 'image' })).toBe(false);
  });
});

describe('uiStateFrameSeq', () => {
  it('reads numeric frame ids and JSON payload seq values, ignoring invalid ones', () => {
    expect(uiStateFrameSeq({ id: '12', data: 'not-json' })).toBe(12);
    expect(uiStateFrameSeq({ data: JSON.stringify({ seq: 9 }) })).toBe(9);
    expect(uiStateFrameSeq({ id: '0', data: '{}' })).toBeNull();
    expect(uiStateFrameSeq({ id: 'bad', data: '{}' })).toBeNull();
    expect(uiStateFrameSeq({ data: 'not-json' })).toBeNull();
  });
});

