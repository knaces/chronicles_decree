import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  INTERACTION_WINDOW_MS,
  PRESENCE_REPORT_THROTTLE_MS,
  evaluatePresenceGate,
  getPresenceWindowId,
  isActivePresenceInteraction,
  presenceClearPayload,
} from '../presence-gate';
import type { PresenceGateInput } from '../presence-gate';

const NOW = 1_700_000_000_000;

function input(overrides: Partial<PresenceGateInput> = {}): PresenceGateInput {
  return {
    visible: true,
    interactionKind: 'typing',
    lastInteractionAt: NOW - 1_000,
    now: NOW,
    windowId: 'window-1',
    chatId: 'c1',
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('presence gate', () => {
  it('activates only when visible with a recent real interaction', () => {
    for (const kind of ['typing', 'scroll', 'wheel', 'pointer', 'key'] as const) {
      const result = evaluatePresenceGate(input({ interactionKind: kind }));
      expect(result.active).toBe(true);
      expect(result.payload).toEqual({
        window_id: 'window-1',
        visible: true,
        interaction: kind,
      });
    }
  });

  it('never activates when hidden, idle-expired, or missing a timestamp', () => {
    expect(evaluatePresenceGate(input({ visible: false })).active).toBe(false);
    expect(evaluatePresenceGate(input({ visible: false })).payload).toBeNull();
    expect(
      evaluatePresenceGate(input({ lastInteractionAt: NOW - INTERACTION_WINDOW_MS - 1 }))
        .active,
    ).toBe(false);
    expect(evaluatePresenceGate(input({ lastInteractionAt: null })).active).toBe(false);
    expect(evaluatePresenceGate(input({ lastInteractionAt: undefined })).active).toBe(false);
    // Future timestamps (clock skew) do not count as recent.
    expect(evaluatePresenceGate(input({ lastInteractionAt: NOW + 1 })).active).toBe(false);
  });

  it('treats the interaction window boundary as expired', () => {
    expect(
      evaluatePresenceGate(input({ lastInteractionAt: NOW - INTERACTION_WINDOW_MS })).active,
    ).toBe(false);
    expect(
      evaluatePresenceGate(input({ lastInteractionAt: NOW - INTERACTION_WINDOW_MS + 1 }))
        .active,
    ).toBe(true);
  });

  it('never activates on focus or composer-focus alone', () => {
    expect(
      evaluatePresenceGate(input({ interactionKind: 'composer-focus', focused: true })).active,
    ).toBe(false);
    expect(evaluatePresenceGate(input({ interactionKind: 'composer-focus' })).payload).toBeNull();
    expect(evaluatePresenceGate(input({ interactionKind: 'none', focused: true })).active).toBe(
      false,
    );
    expect(isActivePresenceInteraction('composer-focus')).toBe(false);
    expect(isActivePresenceInteraction('none')).toBe(false);
    expect(isActivePresenceInteraction('typing')).toBe(true);
    expect(isActivePresenceInteraction('bogus')).toBe(false);
    expect(isActivePresenceInteraction(undefined)).toBe(false);
  });

  it('requires a chat id and a window id', () => {
    expect(evaluatePresenceGate(input({ chatId: null })).active).toBe(false);
    expect(evaluatePresenceGate(input({ chatId: '  ' })).active).toBe(false);
    expect(evaluatePresenceGate(input({ windowId: '' })).active).toBe(false);
    expect(evaluatePresenceGate(input({ windowId: '   ' })).active).toBe(false);
  });

  it('documents the server-aligned windows', () => {
    // Server presence TTL default is activity_window_secs=60.
    expect(INTERACTION_WINDOW_MS).toBe(60_000);
    expect(PRESENCE_REPORT_THROTTLE_MS).toBe(10_000);
  });

  it('builds clear payloads that remove the server peer entry', () => {
    expect(presenceClearPayload('window-1', false)).toEqual({
      window_id: 'window-1',
      visible: false,
      interaction: 'none',
    });
    expect(presenceClearPayload('window-1', true)).toEqual({
      window_id: 'window-1',
      visible: true,
      interaction: 'none',
    });
  });
});

describe('presence window id', () => {
  it('is a stable lazy singleton within one document realm', () => {
    let counter = 0;
    vi.stubGlobal('crypto', {
      randomUUID: () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`,
    });
    const first = getPresenceWindowId();
    const second = getPresenceWindowId();
    expect(first).toBe(second);
    expect(first).toContain('00000000-0000-4000-8000-');
    expect(counter).toBe(1);
  });

  it('differs across fresh module instances (independent tabs/popouts)', async () => {
    let counter = 0;
    vi.stubGlobal('crypto', {
      randomUUID: () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`,
    });
    const firstModule = await import('../presence-gate');
    const first = firstModule.getPresenceWindowId();
    expect(firstModule.getPresenceWindowId()).toBe(first);

    vi.resetModules();
    const secondModule = await import('../presence-gate');
    const second = secondModule.getPresenceWindowId();
    expect(second).not.toBe(first);
    expect(secondModule.getPresenceWindowId()).toBe(second);
    expect(second.length).toBeLessThanOrEqual(64);
    expect(second.trim().length).toBeGreaterThan(0);
  });
});
