import { afterEach, describe, expect, it, vi } from 'vitest';
import { prefixedId, randomToken } from '../ids';

const UUID = '123e4567-e89b-12d3-a456-426614174000';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('randomToken', () => {
  it('uses crypto.randomUUID when available', () => {
    vi.stubGlobal('crypto', { randomUUID: () => UUID });
    expect(randomToken()).toBe(UUID);
  });

  it('falls back to timestamp-random base36 token when randomUUID is absent', () => {
    vi.stubGlobal('crypto', {});
    const now = 1_700_000_000_123;
    vi.spyOn(Date, 'now').mockReturnValue(now);
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const rawSuffix = (0.5).toString(36).slice(2, 10);
    const token = randomToken();
    expect(token).toBe(`${now.toString(36)}-${rawSuffix}`);
    expect(token).toMatch(/^[a-z0-9]+-[a-z0-9]+$/);
  });
});

describe('prefixedId', () => {
  it('formats `<prefix>:<token>` with the same generator', () => {
    vi.stubGlobal('crypto', { randomUUID: () => UUID });
    expect(prefixedId('intent')).toBe(`intent:${UUID}`);
    expect(prefixedId('action:send')).toBe(`action:send:${UUID}`);
    expect(prefixedId()).toBe(`id:${UUID}`);
  });
});
