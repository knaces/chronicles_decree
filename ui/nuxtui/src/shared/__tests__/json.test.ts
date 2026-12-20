import { describe, expect, it, vi } from 'vitest';
import { cloneValue, isPlainJsonObject, isRecord } from '../json';

describe('isRecord / isPlainJsonObject', () => {
  it('accepts plain objects and rejects arrays/null/primitives', () => {
    expect(isRecord({ a: 1 })).toBe(true);
    expect(isPlainJsonObject({ a: 1 })).toBe(true);
    expect(isRecord(Object.create(null))).toBe(true);
    expect(isPlainJsonObject({ nested: { ok: true } })).toBe(true);

    for (const bad of [[], null, undefined, 1, 'x', true, () => undefined]) {
      expect(isRecord(bad)).toBe(false);
      expect(isPlainJsonObject(bad)).toBe(false);
    }
  });
});

describe('cloneValue', () => {
  it('returns null/undefined unchanged', () => {
    expect(cloneValue(undefined)).toBeUndefined();
    expect(cloneValue(null)).toBeNull();
  });

  it('deep-clones JSON-compatible values independently', () => {
    const value = { a: [1, { b: 'x' }], c: true };
    const copy = cloneValue(value);
    expect(copy).toEqual(value);
    expect(copy).not.toBe(value);
    expect(copy.a).not.toBe(value.a);
    expect(copy.a[1]).not.toBe(value.a[1]);
    copy.a[0] = 99;
    expect(value.a[0]).toBe(1);
  });

  it('falls back to JSON clone when structuredClone throws', () => {
    const spy = vi.fn(() => {
      throw new Error('uncloneable');
    });
    vi.stubGlobal('structuredClone', spy);
    try {
      const value = { ok: 1, fn: () => undefined };
      expect(cloneValue(value)).toEqual({ ok: 1 });
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('falls back to JSON clone when structuredClone is unavailable', () => {
    vi.stubGlobal('structuredClone', undefined);
    try {
      expect(cloneValue({ a: [1, 2], b: 'x' })).toEqual({ a: [1, 2], b: 'x' });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
