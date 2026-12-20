import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UiError } from '../types';

const mocks = vi.hoisted(() => ({
  withStepUp: vi.fn(),
}));

vi.mock('../step-up', () => ({
  withStepUp: mocks.withStepUp,
}));

import { conflictFromUi, runStoreMutation } from '../mutation';

function conflictError(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    status: 409,
    code: 'conflict',
    message: 'stale revision',
    current: { id: 'u1', revision: 2 },
    ...overrides,
  };
}

beforeEach(() => {
  mocks.withStepUp.mockReset();
  mocks.withStepUp.mockImplementation((run: () => Promise<unknown>) => run());
});

describe('runStoreMutation', () => {
  it('runs through withStepUp and returns ok with value/onSuccess', async () => {
    const run = vi.fn(async () => 42);
    const onSuccess = vi.fn();
    const onError = vi.fn();
    const onConflict = vi.fn();

    const result = await runStoreMutation(run, { onSuccess, onError, onConflict });

    expect(result).toEqual({ ok: true, value: 42 });
    expect(mocks.withStepUp).toHaveBeenCalledTimes(1);
    expect(onSuccess).toHaveBeenCalledWith(42);
    expect(onError).not.toHaveBeenCalled();
    expect(onConflict).not.toHaveBeenCalled();
  });

  it('normalizes non-conflict errors into UiError and calls onError', async () => {
    const error = { status: 422, code: 'validation', message: 'bad input', requestId: 'req-1' };
    const onSuccess = vi.fn();
    const onError = vi.fn();
    const onConflict = vi.fn();
    const onStaleConflict = vi.fn();

    const result = await runStoreMutation(() => Promise.reject(error), {
      onSuccess,
      onError,
      onConflict,
      onStaleConflict,
    });

    expect(result).toEqual({ ok: false, error });
    expect(onError).toHaveBeenCalledWith(error);
    expect(onConflict).not.toHaveBeenCalled();
    expect(onStaleConflict).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('routes conflict errors to onConflict with conflict fields and not onError', async () => {
    const error = conflictError();
    const onError = vi.fn();
    const onConflict = vi.fn();
    const onSuccess = vi.fn();

    const result = await runStoreMutation(() => Promise.reject(error), {
      onError,
      onConflict,
      onSuccess,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.status).toBe(409);
      expect(result.error.current).toEqual({ id: 'u1', revision: 2 });
    }
    expect(onConflict).toHaveBeenCalledWith(error, {
      message: 'stale revision',
      code: 'conflict',
      current: { id: 'u1', revision: 2 },
    });
    expect(onError).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('respects isCurrent for successes, errors, and conflicts', async () => {
    let current = false;
    const onSuccess = vi.fn();
    const onError = vi.fn();
    const onConflict = vi.fn();
    const onStaleConflict = vi.fn();
    const base = { isCurrent: () => current, onSuccess, onError, onConflict, onStaleConflict };

    const ok = await runStoreMutation(async () => 'value', base);
    expect(ok).toEqual({ ok: true, value: 'value' });
    expect(onSuccess).not.toHaveBeenCalled();

    const failed = await runStoreMutation(() => Promise.reject({ status: 500, code: 'internal', message: 'boom' }), base);
    expect(failed.ok).toBe(false);
    expect(onError).not.toHaveBeenCalled();

    const staleConflict = await runStoreMutation(() => Promise.reject(conflictError()), base);
    expect(staleConflict.ok).toBe(false);
    expect(onConflict).not.toHaveBeenCalled();
    expect(onStaleConflict).toHaveBeenCalledWith(
      expect.objectContaining({ status: 409, code: 'conflict' }),
      { message: 'stale revision', code: 'conflict', current: { id: 'u1', revision: 2 } },
    );

    current = true;
    await runStoreMutation(async () => 'fresh', base);
    expect(onSuccess).toHaveBeenCalledWith('fresh');
    await runStoreMutation(() => Promise.reject({ status: 400, code: 'validation', message: 'nope' }), base);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: 'validation' }));
    await runStoreMutation(() => Promise.reject(conflictError()), base);
    expect(onConflict).toHaveBeenCalledTimes(1);
  });
});

describe('conflictFromUi', () => {
  it('maps 409 and conflict-coded errors to conflict fields and ignores others', () => {
    expect(conflictFromUi({ message: 'revision', code: 'conflict', status: 409, current: { revision: 3 } })).toEqual({
      message: 'revision',
      code: 'conflict',
      current: { revision: 3 },
    });
    expect(conflictFromUi({ message: 'generation', code: 'busy' })).toEqual({
      message: 'generation',
      code: 'busy',
      current: undefined,
    });
    expect(conflictFromUi({ message: 'bad', code: 'validation', status: 422 } as UiError)).toBeNull();
    expect(conflictFromUi({ message: 'server', code: 'internal', status: 500 } as UiError)).toBeNull();
  });
});
