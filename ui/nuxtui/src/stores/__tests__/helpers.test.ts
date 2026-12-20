import { describe, expect, it } from 'vitest';
import {
  formatUiErrorMeta,
  retryAfterSecondsOf,
  throttleRetryMessage,
  toUiError,
} from '../helpers';

describe('toUiError retry_after mapping', () => {
  it('carries retryAfter from worker shapes, wire envelopes, and nested details', () => {
    expect(
      toUiError({ status: 429, code: 'throttled', message: 'slow down', retryAfter: 30 }),
    ).toMatchObject({ status: 429, code: 'throttled', retryAfter: 30 });
    expect(
      toUiError({ status: 429, code: 'throttled', message: 'slow down', retry_after: 12 }),
    ).toMatchObject({ retryAfter: 12 });
    expect(
      toUiError({ status: 429, code: 'throttled', message: 'slow down', details: { retry_after: 7 } }),
    ).toMatchObject({ retryAfter: 7 });
  });

  it('omits retryAfter when absent, non-numeric, or negative', () => {
    for (const error of [
      { status: 429, code: 'throttled', message: 'slow down' },
      { status: 429, code: 'throttled', message: 'slow down', retryAfter: 'soon' },
      { status: 429, code: 'throttled', message: 'slow down', retryAfter: -1 },
    ]) {
      expect('retryAfter' in toUiError(error)).toBe(false);
    }
  });
});

describe('throttleRetryMessage', () => {
  it('formats a retry_after wait hint for throttled/429 errors', () => {
    expect(throttleRetryMessage({ message: 'slow', code: 'throttled', retryAfter: 30 })).toBe(
      'Too many attempts. Try again in 30 seconds.',
    );
    expect(
      throttleRetryMessage({ message: 'slow', code: 'error', status: 429, retryAfter: 2.2 }),
    ).toBe('Too many attempts. Try again in 3 seconds.');
    expect(retryAfterSecondsOf({ retryAfter: 0 })).toBeNull();
    expect(retryAfterSecondsOf({ retryAfter: 4 })).toBe(4);
  });

  it('falls back to the server message without retry_after and ignores non-throttle errors', () => {
    expect(throttleRetryMessage({ message: 'slow down', code: 'throttled' })).toBe('slow down');
    expect(throttleRetryMessage({ message: '', code: 'throttled' })).toBe(
      'Too many attempts. Try again later.',
    );
    expect(
      throttleRetryMessage({ message: 'wrong password', code: 'unauthorized', status: 401 }),
    ).toBeNull();
    expect(throttleRetryMessage(null)).toBeNull();
  });
});

describe('formatUiErrorMeta', () => {
  it('renders human message + code + request id in deterministic order', () => {
    const meta = formatUiErrorMeta({
      message: '  Save failed  ',
      code: ' conflict ',
      requestId: ' req-1 ',
    });
    expect(meta).toEqual({
      message: 'Save failed',
      code: 'conflict',
      requestId: 'req-1',
      meta: 'Code: conflict - Request ID: req-1',
      text: 'Save failed (Code: conflict - Request ID: req-1)',
    });
  });

  it('omits absent code/request id parts and accepts wire request_id', () => {
    expect(formatUiErrorMeta({ message: 'Only message' })).toEqual({
      message: 'Only message',
      code: null,
      requestId: null,
      meta: '',
      text: 'Only message',
    });
    expect(formatUiErrorMeta({ message: 'Code only', code: 'upstream' })).toEqual({
      message: 'Code only',
      code: 'upstream',
      requestId: null,
      meta: 'Code: upstream',
      text: 'Code only (Code: upstream)',
    });
    expect(formatUiErrorMeta({ message: 'Request only', request_id: 'req-wire' })).toEqual({
      message: 'Request only',
      code: null,
      requestId: 'req-wire',
      meta: 'Request ID: req-wire',
      text: 'Request only (Request ID: req-wire)',
    });
  });

  it('returns null when no displayable fields exist and applies fallback message', () => {
    expect(formatUiErrorMeta(null)).toBeNull();
    expect(formatUiErrorMeta(undefined)).toBeNull();
    expect(formatUiErrorMeta({})).toBeNull();
    expect(formatUiErrorMeta({ message: ' ', code: ' ', requestId: '' })).toBeNull();
    expect(formatUiErrorMeta({ code: 'internal' }, 'Request failed')).toEqual({
      message: 'Request failed',
      code: 'internal',
      requestId: null,
      meta: 'Code: internal',
      text: 'Request failed (Code: internal)',
    });
  });
});
