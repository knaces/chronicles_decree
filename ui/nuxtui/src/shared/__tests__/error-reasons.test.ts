import { describe, expect, it } from 'vitest';
import { errorWithReasons } from '../errors';

describe('errorWithReasons', () => {
  it('adds the reason the server gives, when there is one', () => {
    expect(errorWithReasons({ message: 'invalid card regex', details: { detail: 'rule "a": bad' } })).toBe(
      'invalid card regex: rule "a": bad',
    );
    expect(errorWithReasons({ message: 'Failed', details: { retry_after: 3 } })).toBe('Failed');
    expect(errorWithReasons({ message: 'Failed', details: null })).toBe('Failed');
  });
});
