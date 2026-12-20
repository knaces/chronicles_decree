import { describe, expect, it } from 'vitest';
import { errorMessage } from '../errors';

describe('errorMessage', () => {
  it('returns Error.message including Error subclasses', () => {
    expect(errorMessage(new Error('boom'))).toBe('boom');
    class CustomError extends Error {}
    expect(errorMessage(new CustomError('custom'))).toBe('custom');
  });

  it('does not consult fallback for non-empty Error messages', () => {
    expect(errorMessage(new Error('boom'), 'fallback')).toBe('boom');
  });

  it('uses fallback for blank Error messages and non-Error values', () => {
    expect(errorMessage(new Error(''), 'fallback')).toBe('fallback');
    expect(errorMessage('plain', 'fallback')).toBe('fallback');
    expect(errorMessage({ a: 1 }, 'fallback')).toBe('fallback');
    expect(errorMessage(null, 'fallback')).toBe('fallback');
  });

  it('stringifies non-Error values when no fallback is given', () => {
    expect(errorMessage('plain')).toBe('plain');
    expect(errorMessage(42)).toBe('42');
    expect(errorMessage(null)).toBe('null');
    expect(errorMessage(undefined)).toBe('undefined');
    expect(errorMessage({ a: 1 })).toBe('[object Object]');
    expect(errorMessage(new Error(''))).toBe('');
  });
});
