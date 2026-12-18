import { describe, expect, it } from 'vitest';
import {
  SHORTCUTS,
  SHORTCUT_SCOPES,
  allowsInput,
  detectPlatform,
  formatKeyCombo,
  getShortcut,
  isEditableTarget,
  matchesKeyCombo,
  parseKeyCombo,
  shortcutsForScope,
  shouldHandleShortcut,
  shouldIgnoreShortcut,
} from '../shortcuts';
import type { KeyEventLike, Platform } from '../shortcuts';

function keyEvent(overrides: Partial<KeyEventLike> & { key: string }): KeyEventLike {
  return {
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...overrides,
  };
}

const OTHER: Platform = 'other';
const MAC: Platform = 'mac';

describe('shortcut registry', () => {
  it('has unique ids and known scopes', () => {
    const ids = SHORTCUTS.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const entry of SHORTCUTS) {
      expect(SHORTCUT_SCOPES).toContain(entry.scope);
      expect(entry.keys.length).toBeGreaterThan(0);
      expect(entry.label.length).toBeGreaterThan(0);
    }
  });

  it('declares the required global shortcuts', () => {
    expect(getShortcut('global.spotlight')?.keys).toBe('Mod+K');
    expect(getShortcut('global.settings')?.keys).toBe('Mod+,');
    expect(getShortcut('global.toggleLeftRail')?.keys).toBe('Mod+B');
    expect(getShortcut('global.toggleRightRail')?.keys).toBe('Mod+Shift+B');
    expect(getShortcut('global.toggleJobs')?.keys).toBe('Mod+J');
    expect(getShortcut('global.help')?.keys).toBe('?');
  });

  it('lists chat, composer, and editor shortcuts for help', () => {
    expect(shortcutsForScope('chat').map((entry) => entry.keys)).toContain('Alt+ArrowUp');
    expect(shortcutsForScope('composer').length).toBeGreaterThan(0);
    expect(shortcutsForScope('editor').map((entry) => entry.id)).toContain('editor.save');
  });
});

describe('parseKeyCombo', () => {
  it('parses modifiers and key', () => {
    expect(parseKeyCombo('Mod+Shift+B')).toEqual({
      key: 'B',
      mod: true,
      ctrl: false,
      meta: false,
      alt: false,
      shift: true,
    });
    expect(parseKeyCombo('?')).toEqual({
      key: '?',
      mod: false,
      ctrl: false,
      meta: false,
      alt: false,
      shift: false,
    });
    expect(parseKeyCombo('Mod+,').key).toBe(',');
  });
});

describe('formatKeyCombo', () => {
  it('formats Mod per platform', () => {
    expect(formatKeyCombo('Mod+K', OTHER)).toBe('Ctrl+K');
    expect(formatKeyCombo('Mod+K', MAC)).toBe('Cmd+K');
    expect(formatKeyCombo('Mod+Shift+B', OTHER)).toBe('Ctrl+Shift+B');
    expect(formatKeyCombo('Mod+Shift+B', MAC)).toBe('Cmd+Shift+B');
  });

  it('formats named and punctuation keys', () => {
    expect(formatKeyCombo('?', OTHER)).toBe('?');
    expect(formatKeyCombo('Mod+,', OTHER)).toBe('Ctrl+,');
    expect(formatKeyCombo('Alt+ArrowUp', OTHER)).toBe('Alt+Up');
    expect(formatKeyCombo('Alt+ArrowDown', MAC)).toBe('Alt+Down');
    expect(formatKeyCombo('Escape', OTHER)).toBe('Esc');
  });

  it('detects platforms from the hint', () => {
    expect(detectPlatform('MacIntel')).toBe('mac');
    expect(detectPlatform('Mozilla/5.0 (iPhone)')).toBe('mac');
    expect(detectPlatform('Win32')).toBe('other');
    expect(detectPlatform('Linux x86_64')).toBe('other');
  });
});

describe('matchesKeyCombo', () => {
  it('matches Mod+K on non-mac with Ctrl and on mac with Meta', () => {
    const ctrlK = keyEvent({ key: 'k', ctrlKey: true });
    const metaK = keyEvent({ key: 'k', metaKey: true });
    expect(matchesKeyCombo(ctrlK, 'Mod+K', OTHER)).toBe(true);
    expect(matchesKeyCombo(metaK, 'Mod+K', OTHER)).toBe(false);
    expect(matchesKeyCombo(ctrlK, 'Mod+K', MAC)).toBe(false);
    expect(matchesKeyCombo(metaK, 'Mod+K', MAC)).toBe(true);
  });

  it('distinguishes Mod+B from Mod+Shift+B', () => {
    const ctrlB = keyEvent({ key: 'b', ctrlKey: true });
    const ctrlShiftB = keyEvent({ key: 'B', ctrlKey: true, shiftKey: true });
    expect(matchesKeyCombo(ctrlB, 'Mod+B', OTHER)).toBe(true);
    expect(matchesKeyCombo(ctrlB, 'Mod+Shift+B', OTHER)).toBe(false);
    expect(matchesKeyCombo(ctrlShiftB, 'Mod+Shift+B', OTHER)).toBe(true);
    expect(matchesKeyCombo(ctrlShiftB, 'Mod+B', OTHER)).toBe(false);
  });

  it('matches ? whether or not Shift is reported', () => {
    expect(matchesKeyCombo(keyEvent({ key: '?', shiftKey: true }), '?', OTHER)).toBe(true);
    expect(matchesKeyCombo(keyEvent({ key: '?', shiftKey: false }), '?', OTHER)).toBe(true);
    expect(matchesKeyCombo(keyEvent({ key: '/' }), '?', OTHER)).toBe(false);
  });

  it('matches Alt+ArrowUp and rejects extra modifiers', () => {
    const altUp = keyEvent({ key: 'ArrowUp', altKey: true });
    expect(matchesKeyCombo(altUp, 'Alt+ArrowUp', OTHER)).toBe(true);
    expect(matchesKeyCombo(keyEvent({ key: 'ArrowUp' }), 'Alt+ArrowUp', OTHER)).toBe(false);
    const altCtrlUp = keyEvent({ key: 'ArrowUp', altKey: true, ctrlKey: true });
    expect(matchesKeyCombo(altCtrlUp, 'Alt+ArrowUp', OTHER)).toBe(false);
  });

  it('matches Mod+, punctuation', () => {
    expect(matchesKeyCombo(keyEvent({ key: ',', ctrlKey: true }), 'Mod+,', OTHER)).toBe(true);
  });
});

describe('input guard and dispatch rules', () => {
  it('detects editable targets', () => {
    expect(isEditableTarget({ tagName: 'INPUT' })).toBe(true);
    expect(isEditableTarget({ tagName: 'textarea' })).toBe(true);
    expect(isEditableTarget({ tagName: 'SELECT' })).toBe(true);
    expect(isEditableTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);
    expect(isEditableTarget({ tagName: 'DIV', getAttribute: () => 'true' })).toBe(true);
    expect(isEditableTarget({ tagName: 'DIV', getAttribute: () => null })).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });

  it('allows Ctrl/Cmd combos inside inputs but ignores bare keys', () => {
    const spotlight = getShortcut('global.spotlight');
    const help = getShortcut('global.help');
    expect(spotlight).toBeDefined();
    expect(help).toBeDefined();
    if (!spotlight || !help) return;
    expect(allowsInput(spotlight)).toBe(true);
    expect(allowsInput(help)).toBe(false);
    const ctrlK = keyEvent({ key: 'k', ctrlKey: true });
    const question = keyEvent({ key: '?', shiftKey: true });
    expect(shouldHandleShortcut(ctrlK, spotlight, true, OTHER)).toBe(true);
    expect(shouldHandleShortcut(question, help, true, OTHER)).toBe(false);
    expect(shouldShouldIgnore(question, help, true)).toBe(true);
    expect(shouldHandleShortcut(question, help, false, OTHER)).toBe(true);
  });

  it('ignores IME composition, repeats, handled events, and non-global entries', () => {
    const leftRail = getShortcut('global.toggleLeftRail');
    const chatPrev = getShortcut('chat.prevTurn');
    expect(leftRail).toBeDefined();
    expect(chatPrev).toBeDefined();
    if (!leftRail || !chatPrev) return;
    const ctrlB = keyEvent({ key: 'b', ctrlKey: true });
    expect(shouldHandleShortcut(ctrlB, leftRail, false, OTHER)).toBe(true);
    expect(shouldHandleShortcut({ ...ctrlB, isComposing: true }, leftRail, false, OTHER)).toBe(false);
    expect(shouldHandleShortcut({ ...ctrlB, repeat: true }, leftRail, false, OTHER)).toBe(false);
    expect(shouldHandleShortcut({ ...ctrlB, defaultPrevented: true }, leftRail, false, OTHER)).toBe(false);
    expect(shouldHandleShortcut(keyEvent({ key: 'ArrowUp', altKey: true }), chatPrev, false, OTHER)).toBe(false);
    expect(shouldShouldIgnore({ ...ctrlB, repeat: true }, leftRail, false)).toBe(true);
  });
});

function shouldShouldIgnore(
  event: KeyEventLike,
  entry: NonNullable<ReturnType<typeof getShortcut>>,
  editable: boolean,
): boolean {
  return shouldIgnoreShortcut(event, entry, editable, OTHER);
}

describe('shortcut scope dispatch', () => {
  it('defaults to global scope and rejects entries outside the requested scope', () => {
    const chatPrev = getShortcut('chat.prevTurn');
    const leftRail = getShortcut('global.toggleLeftRail');
    expect(chatPrev).toBeDefined();
    expect(leftRail).toBeDefined();
    if (!chatPrev || !leftRail) return;
    const altUp = keyEvent({ key: 'ArrowUp', altKey: true });
    const ctrlB = keyEvent({ key: 'b', ctrlKey: true });

    // Default scope is global: chat entries are rejected unless chat scope is requested.
    expect(shouldHandleShortcut(altUp, chatPrev, false, OTHER)).toBe(false);
    expect(shouldHandleShortcut(altUp, chatPrev, false, OTHER, 'chat')).toBe(true);
    expect(shouldHandleShortcut(altUp, chatPrev, false, OTHER, 'composer')).toBe(false);

    expect(shouldHandleShortcut(ctrlB, leftRail, false, OTHER)).toBe(true);
    expect(shouldHandleShortcut(ctrlB, leftRail, false, OTHER, 'global')).toBe(true);
    expect(shouldHandleShortcut(ctrlB, leftRail, false, OTHER, 'chat')).toBe(false);

    expect(shouldIgnoreShortcut(altUp, chatPrev, false, OTHER)).toBe(true);
    expect(shouldIgnoreShortcut(altUp, chatPrev, false, OTHER, 'chat')).toBe(false);
    expect(shouldIgnoreShortcut(ctrlB, leftRail, false, OTHER, 'chat')).toBe(true);

    // Input/IME/repeat guards still apply within a matching scope.
    expect(shouldHandleShortcut(altUp, chatPrev, true, OTHER, 'chat')).toBe(false);
    expect(
      shouldHandleShortcut({ ...altUp, isComposing: true }, chatPrev, false, OTHER, 'chat'),
    ).toBe(false);
    expect(
      shouldHandleShortcut({ ...altUp, repeat: true }, chatPrev, false, OTHER, 'chat'),
    ).toBe(false);
  });
});
