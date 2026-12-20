import { describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import {
  formatConfirmDeleteError,
  normalizeConfirmDeleteError,
  useConfirmDelete,
} from '../use-confirm-delete';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('useConfirmDelete', () => {
  it('resolves the CAS revision at confirm time and closes only after the success hook', async () => {
    const gate = deferred<boolean>();
    let revision = 3;
    const run = vi.fn(async () => gate.promise);
    const onSuccess = vi.fn();
    const deletion = useConfirmDelete<{ id: string }>({
      fallbackMessage: 'Failed to delete.',
      revision: () => revision,
      run,
      onSuccess,
    });

    expect(deletion.open.value).toBe(false);
    expect(deletion.payload.value).toBeNull();
    expect(deletion.request({ id: 'a' })).toBe(true);
    expect(deletion.open.value).toBe(true);
    expect(deletion.payload.value).toEqual({ id: 'a' });

    // Revision is read from the source at confirm time, not request time.
    revision = 7;
    const confirming = deletion.confirm();
    expect(deletion.busy.value).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith({ id: 'a' }, 7);
    expect(onSuccess).not.toHaveBeenCalled();

    // Busy blocks double-confirm, new requests, cancel, and dialog dismissal.
    await expect(deletion.confirm()).resolves.toBe(false);
    expect(deletion.request({ id: 'b' })).toBe(false);
    deletion.cancel();
    deletion.onOpen(false);
    expect(deletion.open.value).toBe(true);
    expect(deletion.payload.value).toEqual({ id: 'a' });
    expect(run).toHaveBeenCalledTimes(1);

    gate.resolve(true);
    await expect(confirming).resolves.toBe(true);
    expect(deletion.busy.value).toBe(false);
    expect(deletion.open.value).toBe(false);
    expect(deletion.payload.value).toBeNull();
    expect(deletion.error.value).toBeNull();
    expect(onSuccess).toHaveBeenCalledWith({ id: 'a' }, 7);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('keeps the dialog open with an inline error and no success hook on failure', async () => {
    const onSuccess = vi.fn();
    const failures: Array<unknown> = [
      new Error('network down'),
      { message: 'asset is in use', code: 'conflict', requestId: 'req-42' },
      'plain reason',
    ];
    const deletion = useConfirmDelete<void>({
      fallbackMessage: 'Fallback failure',
      run: async () => {
        const next = failures.shift();
        throw next;
      },
      onSuccess,
    });
    deletion.request();

    expect(await deletion.confirm()).toBe(false);
    expect(deletion.open.value).toBe(true);
    expect(deletion.busy.value).toBe(false);
    expect(deletion.error.value).toBe('network down');
    expect(deletion.errorInfo.value).toEqual({
      message: 'network down',
      code: null,
      requestId: null,
    });
    expect(onSuccess).not.toHaveBeenCalled();

    expect(await deletion.confirm()).toBe(false);
    expect(deletion.open.value).toBe(true);
    expect(deletion.errorInfo.value).toEqual({
      message: 'asset is in use',
      code: 'conflict',
      requestId: 'req-42',
    });
    expect(deletion.error.value).toBe(
      'asset is in use (Code: conflict - Request ID: req-42)',
    );

    expect(await deletion.confirm()).toBe(false);
    expect(deletion.error.value).toBe('plain reason');

    // Cancel closes and clears the inline error; onOpen(false) is the same path.
    deletion.cancel();
    expect(deletion.open.value).toBe(false);
    expect(deletion.error.value).toBeNull();
    expect(deletion.errorInfo.value).toBeNull();
  });

  it('maps boolean false and structured failure outcomes to inline errors without closing', async () => {
    const outcomes: Array<
      false | { ok: false; error?: unknown; reason?: string }
    > = [
      false,
      { ok: false, error: { message: 'blocked', code: 'conflict' } },
      { ok: false, reason: 'Nothing was selected.' },
      { ok: false, reason: '' },
    ];
    const onSuccess = vi.fn();
    const deletion = useConfirmDelete<void>({
      fallbackMessage: 'Delete failed',
      run: async () => outcomes.shift()!,
      onSuccess,
    });
    deletion.request();

    const expected = [
      'Delete failed',
      'blocked (Code: conflict)',
      'Nothing was selected.',
      'Delete failed',
    ];
    for (const message of expected) {
      expect(await deletion.confirm()).toBe(false);
      expect(deletion.open.value).toBe(true);
      expect(deletion.error.value).toBe(message);
    }
    expect(deletion.busy.value).toBe(false);
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('disables confirm with a precondition reason and can re-evaluate on payload changes', async () => {
    let blocked = ref(true);
    const run = vi.fn(async () => true);
    const deletion = useConfirmDelete<{ id: string }>({
      fallbackMessage: 'Failed',
      precondition: () => (blocked.value ? 'Save the draft before deleting.' : ''),
      run,
    });
    deletion.request({ id: 'a' });
    expect(deletion.disabledReason.value).toBe('Save the draft before deleting.');
    expect(deletion.confirmDisabled.value).toBe(true);
    expect(await deletion.confirm()).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(deletion.open.value).toBe(true);

    blocked.value = false;
    expect(deletion.disabledReason.value).toBe('');
    expect(deletion.confirmDisabled.value).toBe(false);
    expect(await deletion.confirm()).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
    expect(deletion.open.value).toBe(false);
  });

  it('supports cancel and dialog close only when idle and clears errors on re-request', async () => {
    const onSuccess = vi.fn();
    const deletion = useConfirmDelete<number>({
      fallbackMessage: 'Failed',
      run: async () => false,
      onSuccess,
    });
    // Cancel/onOpen while closed are no-ops.
    deletion.cancel();
    deletion.onOpen(false);
    expect(deletion.open.value).toBe(false);

    deletion.request(1);
    expect(deletion.request(2)).toBe(true);
    expect(deletion.payload.value).toBe(2);
    expect(await deletion.confirm()).toBe(false);
    expect(deletion.error.value).toBe('Failed');

    // New request clears the previous inline error.
    deletion.request(3);
    expect(deletion.error.value).toBeNull();
    expect(deletion.payload.value).toBe(3);

    // onOpen(true) is not a close; onOpen(false) cancels and clears.
    deletion.onOpen(true);
    expect(deletion.open.value).toBe(true);
    deletion.onOpen(false);
    expect(deletion.open.value).toBe(false);
    expect(deletion.error.value).toBeNull();
  });

  it('clears errors explicitly and resets pending state without a success hook', async () => {
    const onSuccess = vi.fn();
    const deletion = useConfirmDelete<void>({
      fallbackMessage: 'Failed',
      run: async () => false,
      onSuccess,
    });
    deletion.request();
    await deletion.confirm();
    expect(deletion.error.value).toBe('Failed');
    deletion.clearError();
    expect(deletion.error.value).toBeNull();
    expect(deletion.open.value).toBe(true);
    deletion.reset();
    expect(deletion.open.value).toBe(false);
    expect(deletion.error.value).toBeNull();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('normalizes and formats message/code/request-id metadata', () => {
    const info = normalizeConfirmDeleteError(
      { message: 'blocked', code: 'conflict', request_id: 'req-9' },
      'fallback',
    );
    expect(info).toEqual({ message: 'blocked', code: 'conflict', requestId: 'req-9' });
    expect(formatConfirmDeleteError(info)).toBe(
      'blocked (Code: conflict - Request ID: req-9)',
    );
    expect(
      normalizeConfirmDeleteError(undefined, 'fallback'),
    ).toEqual({ message: 'fallback', code: null, requestId: null });
    expect(normalizeConfirmDeleteError(new Error(''), 'fallback').message).toBe(
      'Request failed',
    );
    expect(formatConfirmDeleteError({ message: 'plain', code: null, requestId: null })).toBe(
      'plain',
    );
  });
});
