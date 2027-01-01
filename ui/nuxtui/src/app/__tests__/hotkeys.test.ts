import { describe, expect, it } from 'vitest';
import {
  SHORTCUTS,
  SHORTCUT_SCOPES,
  SHORTCUT_SCOPE_LABELS,
  allowsInput,
  detectPlatform,
  findShortcutByKeys,
  formatKeyCombo,
  isComposingKeyboardEvent,
  isEditableTarget,
  isInteractiveTarget,
  matchesKeyCombo,
  parseKeyCombo,
  shortcutBlocked,
  shortcutHelpGroups,
  shortcutKeys,
  shortcutsForScope,
  shouldHandleShortcut,
} from '../hotkeys';
import type { KeyEventLike, ShortcutEntry } from '../hotkeys';

const getShortcut = (id: string) => SHORTCUTS.find((entry) => entry.id === id);

const REGISTRY_IDS = [
  'global.spotlight',
  'global.settings',
  'global.toggleLeftRail',
  'global.toggleRightRail',
  'global.toggleJobs',
  'global.help',
  'chat.search',
  'chat.prevTurn',
  'chat.nextTurn',
  'chat.latestTurn',
  'chat.prevVariant',
  'chat.nextVariant',
  'chat.partyPause',
  'composer.send',
  'composer.newline',
  'composer.forceSend',
  'composer.escape',
  'editor.save',
  'editor.escape',
];

function keyEvent(overrides: Partial<KeyEventLike> & { key: string }): KeyEventLike {
  return {
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...overrides,
  };
}

describe('hotkey registry', () => {
  it('is frozen, ordered, and defines every id once (keydown bindings only)', () => {
    expect(Object.isFrozen(SHORTCUTS)).toBe(true);
    expect(SHORTCUTS.map((entry) => entry.id)).toEqual(REGISTRY_IDS);
    expect(new Set(REGISTRY_IDS).size).toBe(REGISTRY_IDS.length);
    for (const entry of SHORTCUTS) {
      expect(entry.keys.length).toBeGreaterThan(0);
      expect(entry.label.length).toBeGreaterThan(0);
      expect(['global', 'chat', 'composer', 'editor']).toContain(entry.scope);
      expect(getShortcut(entry.id)?.label).toBe(entry.label);
    }
    expect(getShortcut('missing')).toBeUndefined();
    // Caret-driven slash menu and unwired global Escape are not keydown entries.
    expect(getShortcut('composer.slash')).toBeUndefined();
    expect(getShortcut('global.escape')).toBeUndefined();
    expect(SHORTCUTS.some((entry) => entry.keys === '/' || entry.keys === 'Slash')).toBe(false);
    expect(SHORTCUTS.some((entry) => entry.id === 'global.escape')).toBe(false);
  });

  it('uses the nuxtui palette label and registry keys/labels per scope', () => {
    expect(getShortcut('global.spotlight')).toEqual({
      id: 'global.spotlight',
      keys: 'Mod+K',
      label: 'Open command palette',
      scope: 'global',
    });
    expect(getShortcut('global.settings')?.keys).toBe('Mod+,');
    expect(getShortcut('global.toggleLeftRail')).toMatchObject({
      keys: 'Mod+B',
      label: 'Toggle left panel',
    });
    expect(getShortcut('global.toggleRightRail')).toMatchObject({
      keys: 'Mod+Shift+B',
      label: 'Toggle right panel',
    });
    expect(getShortcut('global.toggleJobs')).toMatchObject({
      keys: 'Mod+J',
      label: 'Toggle activity',
    });
    expect(getShortcut('global.help')).toMatchObject({
      keys: '?',
      label: 'Show keyboard shortcuts',
    });
    expect(shortcutKeys('global.spotlight')).toBe('Mod+K');
    expect(shortcutKeys('editor.save')).toBe('Mod+S');
    expect(() => shortcutKeys('missing')).toThrow('Unknown shortcut id: missing');
    expect(getShortcut('chat.prevTurn')?.keys).toBe('Alt+ArrowUp');
    expect(getShortcut('chat.latestTurn')?.keys).toBe('Alt+End');
    expect(getShortcut('chat.nextVariant')?.keys).toBe('Alt+ArrowRight');
    expect(getShortcut('composer.send')?.keys).toBe('Enter');
    expect(getShortcut('composer.newline')?.keys).toBe('Shift+Enter');
    expect(getShortcut('composer.forceSend')?.keys).toBe('Mod+Enter');
    expect(getShortcut('composer.escape')).toMatchObject({
      keys: 'Escape',
      label: 'Dismiss menu, clear notice, or cancel inline edit',
      scope: 'composer',
    });
    expect(getShortcut('editor.save')?.keys).toBe('Mod+S');
  });

  it('filters entries by scope and exposes unique scope labels from one source', () => {
    expect(SHORTCUT_SCOPES).toEqual(['global', 'chat', 'composer', 'editor']);
    const labels = SHORTCUT_SCOPES.map((scope) => SHORTCUT_SCOPE_LABELS[scope]);
    expect(labels).toEqual(['Global', 'Chat', 'Composer', 'Editors']);
    expect(new Set(labels).size).toBe(SHORTCUT_SCOPES.length);
    expect(Object.keys(SHORTCUT_SCOPE_LABELS).sort()).toEqual([...SHORTCUT_SCOPES].sort());
    expect(shortcutsForScope('global').map((entry) => entry.id)).toEqual(
      REGISTRY_IDS.slice(0, 6),
    );
    expect(shortcutsForScope('chat')).toHaveLength(7);
    expect(shortcutsForScope('composer')).toHaveLength(4);
    expect(shortcutsForScope('editor')).toHaveLength(2);
    const total =
      shortcutsForScope('global').length +
      shortcutsForScope('chat').length +
      shortcutsForScope('composer').length +
      shortcutsForScope('editor').length;
    expect(total).toBe(SHORTCUTS.length);
  });
});

describe('combo parsing and formatting', () => {
  it('parses modifiers and the final key token', () => {
    expect(parseKeyCombo('Mod+K')).toEqual({
      key: 'K',
      mod: true,
      ctrl: false,
      meta: false,
      alt: false,
      shift: false,
    });
    expect(parseKeyCombo('Mod+Shift+B')).toMatchObject({ mod: true, shift: true, key: 'B' });
    expect(parseKeyCombo('Ctrl+Alt+ArrowUp')).toMatchObject({ ctrl: true, alt: true, key: 'ArrowUp' });
    expect(parseKeyCombo('Cmd+,').meta).toBe(true);
    expect(parseKeyCombo('Option+S').alt).toBe(true);
    expect(parseKeyCombo('?')).toMatchObject({ key: '?', mod: false });
    expect(parseKeyCombo('+').key).toBe('+');
    expect(parseKeyCombo('')).toMatchObject({ key: '', mod: false });
    expect(parseKeyCombo('  Mod + Shift + B  ')).toMatchObject({
      key: 'B',
      mod: true,
      shift: true,
    });
  });

  it('formats combos for the platform', () => {
    expect(formatKeyCombo('Mod+K', 'other')).toBe('Ctrl+K');
    expect(formatKeyCombo('Mod+K', 'mac')).toBe('Cmd+K');
    expect(formatKeyCombo('Mod+Shift+B', 'other')).toBe('Ctrl+Shift+B');
    expect(formatKeyCombo('Mod+Shift+B', 'mac')).toBe('Cmd+Shift+B');
    expect(formatKeyCombo('Mod+,', 'other')).toBe('Ctrl+,');
    expect(formatKeyCombo('Alt+ArrowUp', 'other')).toBe('Alt+Up');
    expect(formatKeyCombo('Alt+End', 'mac')).toBe('Alt+End');
    expect(formatKeyCombo('Escape', 'other')).toBe('Esc');
    expect(formatKeyCombo('Shift+Enter', 'other')).toBe('Shift+Enter');
    expect(formatKeyCombo('?', 'other')).toBe('?');
    expect(formatKeyCombo('/', 'other')).toBe('/');
    expect(formatKeyCombo('Mod+S', 'other')).toBe('Ctrl+S');
  });

  it('detects the platform defensively with an injectable hint', () => {
    expect(detectPlatform('MacIntel')).toBe('mac');
    expect(detectPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X)')).toBe('mac');
    expect(detectPlatform('iPhone')).toBe('mac');
    expect(detectPlatform('Linux x86_64')).toBe('other');
    expect(detectPlatform('Windows NT 10.0')).toBe('other');
    expect(['mac', 'other']).toContain(detectPlatform());
  });

  it('builds platform-formatted help groups in scope order', () => {
    const other = shortcutHelpGroups('other');
    expect(other.map((group) => group.scope)).toEqual(SHORTCUT_SCOPES);
    expect(other.map((group) => group.label)).toEqual(
      SHORTCUT_SCOPES.map((scope) => SHORTCUT_SCOPE_LABELS[scope]),
    );
    expect(other[0]?.label).toBe('Global');
    expect(other[0]?.entries.find((entry) => entry.id === 'global.spotlight')).toEqual({
      id: 'global.spotlight',
      label: 'Open command palette',
      keys: 'Ctrl+K',
    });
    expect(other[0]?.entries.find((entry) => entry.id === 'global.help')?.keys).toBe('?');
    expect(other[1]?.entries.find((entry) => entry.id === 'chat.prevTurn')?.keys).toBe('Alt+Up');
    expect(other[2]?.entries.find((entry) => entry.id === 'composer.forceSend')?.keys).toBe(
      'Ctrl+Enter',
    );
    expect(other[3]?.entries.find((entry) => entry.id === 'editor.save')?.keys).toBe('Ctrl+S');
    expect(other.flatMap((group) => group.entries)).toHaveLength(SHORTCUTS.length);
    const helpIds = other.flatMap((group) => group.entries.map((entry) => entry.id));
    expect(helpIds).not.toContain('composer.slash');
    expect(helpIds).not.toContain('global.escape');
    expect(other.flatMap((group) => group.entries).some((entry) => entry.keys === '/')).toBe(false);

    const mac = shortcutHelpGroups('mac');
    expect(mac[0]?.entries.find((entry) => entry.id === 'global.spotlight')?.keys).toBe('Cmd+K');
    expect(mac[2]?.entries.find((entry) => entry.id === 'composer.forceSend')?.keys).toBe(
      'Cmd+Enter',
    );
    expect(mac[3]?.entries.find((entry) => entry.id === 'editor.save')?.keys).toBe('Cmd+S');
  });
});

describe('registry lookup by keys', () => {
  it('matches parsed combos case/whitespace/modifier-order-insensitively', () => {
    expect(findShortcutByKeys('Mod+K')?.id).toBe('global.spotlight');
    expect(findShortcutByKeys('mod+k')?.id).toBe('global.spotlight');
    expect(findShortcutByKeys('  MOD + k ')?.id).toBe('global.spotlight');
    expect(findShortcutByKeys('shift+mod+b')?.id).toBe('global.toggleRightRail');
    expect(findShortcutByKeys('Alt+ArrowUp')?.id).toBe('chat.prevTurn');
    expect(findShortcutByKeys('alt+up')?.id).toBe('chat.prevTurn');
    expect(findShortcutByKeys('mod+enter')?.id).toBe('composer.forceSend');
    expect(findShortcutByKeys('Enter')?.id).toBe('composer.send');
    expect(findShortcutByKeys('shift+enter')?.id).toBe('composer.newline');
    expect(findShortcutByKeys('ESCAPE')?.id).toBe('composer.escape');
    expect(findShortcutByKeys('not-a-key')).toBeUndefined();
    expect(findShortcutByKeys('')).toBeUndefined();
    expect(findShortcutByKeys('Mod')).toBeUndefined();
    // Modifiers are part of the normalized match.
    expect(findShortcutByKeys('Ctrl+K')).toBeUndefined();
    expect(findShortcutByKeys('Mod+Shift+Enter')).toBeUndefined();
  });

  it('enforces the scope argument without cross-scope fallback', () => {
    expect(findShortcutByKeys('mod+s', 'editor')?.id).toBe('editor.save');
    expect(findShortcutByKeys('Escape', 'editor')?.id).toBe('editor.escape');
    expect(findShortcutByKeys('Escape', 'composer')?.id).toBe('composer.escape');
    expect(findShortcutByKeys('Mod+Enter', 'composer')?.id).toBe('composer.forceSend');
    expect(findShortcutByKeys('Mod+Enter', 'global')).toBeUndefined();
    expect(findShortcutByKeys('Mod+K', 'chat')).toBeUndefined();
    expect(findShortcutByKeys('Escape', 'global')).toBeUndefined();
    expect(findShortcutByKeys('Mod+S', 'composer')).toBeUndefined();
  });
});

describe('combo matching', () => {
  it('matches Mod as Ctrl on non-mac and Meta on mac', () => {
    expect(
      matchesKeyCombo(keyEvent({ key: 'k', ctrlKey: true }), 'Mod+K', 'other'),
    ).toBe(true);
    expect(
      matchesKeyCombo(keyEvent({ key: 'k', metaKey: true }), 'Mod+K', 'other'),
    ).toBe(false);
    expect(matchesKeyCombo(keyEvent({ key: 'k', metaKey: true }), 'Mod+K', 'mac')).toBe(true);
    expect(matchesKeyCombo(keyEvent({ key: 'k', ctrlKey: true }), 'Mod+K', 'mac')).toBe(false);
    expect(matchesKeyCombo(keyEvent({ key: 'k', ctrlKey: true }), 'Mod+K')).toBe(true);
  });

  it('requires exact modifiers and the exact key (with oracle aliases)', () => {
    expect(
      matchesKeyCombo(keyEvent({ key: 'B', ctrlKey: true, shiftKey: true }), 'Mod+Shift+B', 'other'),
    ).toBe(true);
    expect(
      matchesKeyCombo(keyEvent({ key: 'b', ctrlKey: true }), 'Mod+Shift+B', 'other'),
    ).toBe(false);
    expect(matchesKeyCombo(keyEvent({ key: 'S', ctrlKey: true, altKey: true }), 'Mod+S', 'other')).toBe(
      false,
    );
    expect(matchesKeyCombo(keyEvent({ key: ',' , ctrlKey: true }), 'Mod+,', 'other')).toBe(true);
    expect(matchesKeyCombo(keyEvent({ key: 'Esc' }), 'Escape', 'other')).toBe(true);
    expect(matchesKeyCombo(keyEvent({ key: 'ArrowUp', altKey: true }), 'Alt+ArrowUp', 'other')).toBe(
      true,
    );
    expect(matchesKeyCombo(keyEvent({ key: 'Up', altKey: true }), 'Alt+ArrowUp', 'other')).toBe(
      true,
    );
    expect(matchesKeyCombo(keyEvent({ key: 'ArrowDown', altKey: true }), 'Alt+ArrowUp', 'other')).toBe(
      false,
    );
    expect(matchesKeyCombo(keyEvent({ key: 'Enter', shiftKey: true }), 'Shift+Enter', 'other')).toBe(
      true,
    );
    expect(matchesKeyCombo(keyEvent({ key: 'Enter' }), 'Enter', 'other')).toBe(true);
  });

  it('matches ? with or without Shift and rejects extra modifiers', () => {
    expect(matchesKeyCombo(keyEvent({ key: '?' }), '?', 'other')).toBe(true);
    expect(matchesKeyCombo(keyEvent({ key: '?', shiftKey: true }), '?', 'other')).toBe(true);
    expect(matchesKeyCombo(keyEvent({ key: '?', ctrlKey: true }), '?', 'other')).toBe(false);
    expect(matchesKeyCombo(keyEvent({ key: 'q', shiftKey: true }), '?', 'other')).toBe(false);
  });
});

describe('shared shortcut blocker', () => {
  it('blocks handled events and IME composition without a combo', () => {
    expect(shortcutBlocked({})).toBe(false);
    expect(shortcutBlocked({ defaultPrevented: false })).toBe(false);
    expect(shortcutBlocked({ defaultPrevented: true })).toBe(true);
    expect(shortcutBlocked({ isComposing: true })).toBe(true);
    expect(shortcutBlocked({ keyCode: 229 })).toBe(true);
    expect(shortcutBlocked({ isComposing: false, keyCode: 13 })).toBe(false);
  });

  it('requires exact key and modifiers when a combo is provided', () => {
    const save = keyEvent({ key: 's', ctrlKey: true });
    expect(shortcutBlocked(save, 'Mod+S', { platform: 'other' })).toBe(false);
    expect(shortcutBlocked(save, 'Mod+S')).toBe(false);
    expect(shortcutBlocked(keyEvent({ key: 'S', ctrlKey: true }), 'Mod+S')).toBe(false);
    expect(
      shortcutBlocked(keyEvent({ key: 's', ctrlKey: true, defaultPrevented: true }), 'Mod+S'),
    ).toBe(true);
    expect(
      shortcutBlocked(keyEvent({ key: 's', ctrlKey: true, isComposing: true }), 'Mod+S'),
    ).toBe(true);
    expect(
      shortcutBlocked({ key: 's', ctrlKey: true, keyCode: 229 }, 'Mod+S'),
    ).toBe(true);
    // Extra modifiers reject the combo.
    expect(
      shortcutBlocked(keyEvent({ key: 's', ctrlKey: true, shiftKey: true }), 'Mod+S'),
    ).toBe(true);
    expect(
      shortcutBlocked(keyEvent({ key: 's', ctrlKey: true, altKey: true }), 'Mod+S'),
    ).toBe(true);
    expect(
      shortcutBlocked(keyEvent({ key: 's', ctrlKey: true, metaKey: true }), 'Mod+S'),
    ).toBe(true);
    // Wrong key and missing required modifiers reject the combo.
    expect(shortcutBlocked(keyEvent({ key: 'Enter', shiftKey: true }), 'Enter')).toBe(true);
    expect(shortcutBlocked(keyEvent({ key: 'k', ctrlKey: true }), 'Mod+Shift+K')).toBe(true);
    expect(shortcutBlocked(keyEvent({ key: 'Escape', ctrlKey: true }), 'Escape')).toBe(true);
    expect(shortcutBlocked(keyEvent({ key: 'Esc' }), 'Escape')).toBe(false);
    // Platform resolves Mod.
    expect(
      shortcutBlocked(keyEvent({ key: 's', metaKey: true }), 'Mod+S', { platform: 'mac' }),
    ).toBe(false);
    expect(
      shortcutBlocked(keyEvent({ key: 's', ctrlKey: true }), 'Mod+S', { platform: 'mac' }),
    ).toBe(true);
  });
});

function contentEditableNode(
  tagName: string,
  value: string | null,
  parentElement: unknown = null,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    tagName,
    parentElement,
    getAttribute: (name: string) => (name === 'contenteditable' ? value : null),
    ...extra,
  };
}

describe('editable target detection', () => {
  it('detects text-entry elements and contenteditable targets', () => {
    expect(isEditableTarget({ tagName: 'INPUT' })).toBe(true);
    expect(isEditableTarget({ tagName: 'input' })).toBe(true);
    expect(isEditableTarget({ tagName: 'TEXTAREA' })).toBe(true);
    expect(isEditableTarget({ tagName: 'SELECT' })).toBe(true);
    expect(isEditableTarget({ tagName: 'BUTTON' })).toBe(false);
    expect(isEditableTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);
    expect(isEditableTarget({ tagName: 'DIV', isContentEditable: false })).toBe(false);
    expect(
      isEditableTarget({
        tagName: 'DIV',
        getAttribute: (name: string) => (name === 'contenteditable' ? 'true' : null),
      }),
    ).toBe(true);
    expect(
      isEditableTarget({
        tagName: 'DIV',
        getAttribute: (name: string) => (name === 'contenteditable' ? '' : null),
      }),
    ).toBe(true);
    expect(
      isEditableTarget({
        tagName: 'DIV',
        getAttribute: (name: string) => (name === 'contenteditable' ? 'plaintext-only' : null),
      }),
    ).toBe(true);
    expect(
      isEditableTarget({
        tagName: 'DIV',
        getAttribute: (name: string) => (name === 'contenteditable' ? 'false' : null),
      }),
    ).toBe(false);
    // Attribute values are normalized (trim/lowercase).
    expect(isEditableTarget(contentEditableNode('DIV', '  TRUE  '))).toBe(true);
    expect(isEditableTarget(contentEditableNode('DIV', '\tPLAINTEXT-ONLY\n'))).toBe(true);
    expect(isEditableTarget(contentEditableNode('DIV', '  FALSE '))).toBe(false);
    expect(isEditableTarget(contentEditableNode('DIV', 'bogus'))).toBe(false);
  });

  it('walks ancestors with nearest-contenteditable island semantics', () => {
    const editable = contentEditableNode('DIV', 'true');
    expect(isEditableTarget({ tagName: 'SPAN', parentElement: editable })).toBe(true);
    expect(isEditableTarget(contentEditableNode('SPAN', null, editable))).toBe(true);

    const editableOuter = contentEditableNode('DIV', '');
    const island = contentEditableNode('DIV', '  FALSE ', editableOuter);
    const islandChild = { tagName: 'SPAN', parentElement: island };
    expect(isEditableTarget(island)).toBe(false);
    expect(isEditableTarget(islandChild)).toBe(false);

    // A sibling outside the island inherits editability from the outer ancestor.
    expect(isEditableTarget({ tagName: 'SPAN', parentElement: editableOuter })).toBe(true);

    // A nearer explicit editable descendant still wins over a false island.
    const innerEditable = contentEditableNode('DIV', ' plaintext-only ', island);
    expect(isEditableTarget({ tagName: 'B', parentElement: innerEditable })).toBe(true);

    // Uppercase/whitespace ancestor attribute.
    const upperAncestor = contentEditableNode('SECTION', '  TRUE  ');
    expect(isEditableTarget({ tagName: 'SPAN', parentElement: upperAncestor })).toBe(true);

    // The island also stops island descendants when nested deeper.
    const nestedIslandChild = { tagName: 'EM', parentElement: islandChild };
    expect(isEditableTarget(nestedIslandChild)).toBe(false);
  });

  it('resolves shadow DOM retargeting through composedPath', () => {
    const host = contentEditableNode('HOST-CUSTOM', null);
    const innerEditable = contentEditableNode('DIV', 'true');
    const shadowRootLike = { host };
    expect(
      isEditableTarget({
        target: host,
        composedPath: () => [innerEditable, shadowRootLike, host, { tagName: 'BODY' }],
      }),
    ).toBe(true);

    // A false island inside the composed path stops editable host ancestors.
    const island = contentEditableNode('DIV', 'false', innerEditable);
    expect(
      isEditableTarget({ target: host, composedPath: () => [island, host] }),
    ).toBe(false);

    const innerInput = { tagName: 'INPUT' };
    expect(
      isEditableTarget({ target: host, composedPath: () => [innerInput, host] }),
    ).toBe(true);

    // Broken/empty composedPath falls back to the target without throwing.
    expect(isEditableTarget({ target: null, composedPath: () => [] })).toBe(false);
    expect(
      isEditableTarget({
        target: host,
        composedPath: () => {
          throw new Error('closed shadow root');
        },
      }),
    ).toBe(false);
    expect(
      isEditableTarget({
        target: { tagName: 'INPUT' },
        composedPath: () => {
          throw new Error('closed shadow root');
        },
      }),
    ).toBe(true);
  });

  it('handles non-Element and null targets safely', () => {
    expect(isEditableTarget(null)).toBe(false);
    expect(isEditableTarget(undefined)).toBe(false);
    expect(isEditableTarget('input')).toBe(false);
    expect(isEditableTarget(42)).toBe(false);
    expect(isEditableTarget({})).toBe(false);
    expect(isEditableTarget({ tagName: 'BUTTON', closest: () => null })).toBe(false);
    expect(isEditableTarget({ target: null })).toBe(false);
    expect(isEditableTarget({ target: undefined })).toBe(false);
    expect(isEditableTarget({ composedPath: () => [null, undefined, {}] })).toBe(false);
    expect(
      isEditableTarget({
        tagName: 'DIV',
        getAttribute: () => {
          throw new Error('synthetic');
        },
      }),
    ).toBe(false);
  });
});

describe('IME composition helper', () => {
  it('detects isComposing and legacy keyCode 229 events', () => {
    expect(isComposingKeyboardEvent({ isComposing: true })).toBe(true);
    expect(isComposingKeyboardEvent({ keyCode: 229 })).toBe(true);
    expect(isComposingKeyboardEvent({ isComposing: false, keyCode: 13 })).toBe(false);
    expect(isComposingKeyboardEvent({})).toBe(false);
  });
});

describe('interactive target detection', () => {
  it('flags buttons, links, role controls, non-text inputs, and editable content', () => {
    expect(isInteractiveTarget({ tagName: 'BUTTON' })).toBe(true);
    expect(isInteractiveTarget({ tagName: 'A' })).toBe(true);
    expect(isInteractiveTarget({ tagName: 'TEXTAREA' })).toBe(true);
    expect(isInteractiveTarget({ tagName: 'SELECT' })).toBe(true);
    expect(isInteractiveTarget({ tagName: 'INPUT', type: 'checkbox' })).toBe(true);
    expect(isInteractiveTarget({ tagName: 'INPUT', type: 'submit' })).toBe(true);
    expect(
      isInteractiveTarget({
        tagName: 'DIV',
        getAttribute: (name: string) => (name === 'role' ? 'button' : null),
      }),
    ).toBe(true);
    expect(
      isInteractiveTarget({
        tagName: 'DIV',
        getAttribute: (name: string) => (name === 'role' ? ' link ' : null),
      }),
    ).toBe(true);
    expect(isInteractiveTarget(contentEditableNode('DIV', 'true'))).toBe(true);
    expect(isInteractiveTarget(contentEditableNode('DIV', ' plaintext-only '))).toBe(true);
    expect(isInteractiveTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);
  });

  it('allows text inputs and ignores editable=false islands and ancestors of buttons', () => {
    expect(isInteractiveTarget({ tagName: 'INPUT' })).toBe(false);
    expect(isInteractiveTarget({ tagName: 'INPUT', type: 'text' })).toBe(false);
    expect(isInteractiveTarget({ tagName: 'INPUT', type: 'password' })).toBe(false);
    expect(isInteractiveTarget(contentEditableNode('DIV', 'false'))).toBe(false);
    const editable = contentEditableNode('DIV', 'true');
    const island = contentEditableNode('DIV', ' false ', editable);
    expect(isInteractiveTarget(island)).toBe(false);
    expect(isInteractiveTarget({ tagName: 'SPAN', parentElement: editable })).toBe(true);
    expect(isInteractiveTarget({ tagName: 'SPAN', parentElement: { tagName: 'BUTTON' } })).toBe(true);
  });

  it('walks event composed paths and handles non-element inputs safely', () => {
    const button = { tagName: 'BUTTON' };
    const input = { tagName: 'INPUT', type: 'text' };
    expect(isInteractiveTarget({ target: input, composedPath: () => [input] })).toBe(false);
    expect(isInteractiveTarget({ target: input, composedPath: () => [input, button] })).toBe(true);
    expect(isInteractiveTarget({ target: button })).toBe(true);
    expect(isInteractiveTarget({ target: input })).toBe(false);
    expect(isInteractiveTarget(null)).toBe(false);
    expect(isInteractiveTarget(undefined)).toBe(false);
    expect(isInteractiveTarget('button')).toBe(false);
    expect(isInteractiveTarget({})).toBe(false);
    expect(
      isInteractiveTarget({
        tagName: 'BUTTON',
        closest: () => {
          throw new Error('synthetic');
        },
      }),
    ).toBe(true);
    expect(isInteractiveTarget({ composedPath: () => [null, undefined, {}] })).toBe(false);
  });
});

describe('shortcut dispatch guards', () => {
  const spotlight = getShortcut('global.spotlight') as ShortcutEntry;
  const help = getShortcut('global.help') as ShortcutEntry;

  it('dispatches a matching shortcut in the requested scope', () => {
    const event = keyEvent({ key: 'k', ctrlKey: true });
    expect(shouldHandleShortcut(event, spotlight, { scope: 'global' })).toBe(true);
    expect(shouldHandleShortcut(event, spotlight, { scope: 'chat' })).toBe(false);
    expect(shouldHandleShortcut(event, 'Mod+K', { scope: 'global' })).toBe(true);
    expect(shouldHandleShortcut(event, 'Mod+K', { scope: 'chat' })).toBe(false);
    expect(shouldHandleShortcut(keyEvent({ key: 'k' }), 'Mod+K', { scope: 'global' })).toBe(false);
  });

  it('respects platform for Mod combos', () => {
    expect(
      shouldHandleShortcut(keyEvent({ key: 'k', metaKey: true }), spotlight, {
        platform: 'mac',
        scope: 'global',
      }),
    ).toBe(true);
    expect(
      shouldHandleShortcut(keyEvent({ key: 'k', ctrlKey: true }), spotlight, {
        platform: 'mac',
        scope: 'global',
      }),
    ).toBe(false);
  });

  it('ignores handled, IME-composing, and repeated events', () => {
    const base = keyEvent({ key: 'k', ctrlKey: true });
    expect(shouldHandleShortcut({ ...base, defaultPrevented: true }, spotlight)).toBe(false);
    expect(shouldHandleShortcut({ ...base, isComposing: true }, spotlight)).toBe(false);
    expect(shouldHandleShortcut({ ...base, keyCode: 229 }, spotlight)).toBe(false);
    expect(shouldHandleShortcut({ ...base, repeat: true }, spotlight)).toBe(false);
    expect(
      shouldHandleShortcut({ ...base, repeat: true }, { ...spotlight, allowRepeat: true }),
    ).toBe(true);
    expect(shouldHandleShortcut({ ...base, repeat: true }, spotlight, { allowRepeat: true })).toBe(
      true,
    );
  });

  it('blocks bare keys in editable targets but keeps Mod combos active', () => {
    const inputTarget = { tagName: 'INPUT' };
    expect(shouldHandleShortcut(keyEvent({ key: '?', target: inputTarget }), help)).toBe(false);
    expect(
      shouldHandleShortcut(keyEvent({ key: '?', shiftKey: true, target: inputTarget }), help),
    ).toBe(false);
    expect(
      shouldHandleShortcut(keyEvent({ key: '?', target: inputTarget }), '?', {
        editable: true,
        allowInEditable: true,
      }),
    ).toBe(true);

    const modEvent = keyEvent({ key: 'k', ctrlKey: true, target: inputTarget });
    expect(allowsInput(spotlight)).toBe(true);
    expect(allowsInput(help)).toBe(false);
    expect(shouldHandleShortcut(modEvent, spotlight)).toBe(true);
    expect(shouldHandleShortcut(modEvent, spotlight, { allowInEditable: false })).toBe(false);
    expect(
      shouldHandleShortcut({ ...modEvent, target: { tagName: 'BUTTON' } }, spotlight),
    ).toBe(true);
  });

  it('allows ? outside inputs regardless of Shift and blocks non-editable repeat', () => {
    expect(shouldHandleShortcut(keyEvent({ key: '?' }), help)).toBe(true);
    expect(shouldHandleShortcut(keyEvent({ key: '?' }), help, { scope: 'global' })).toBe(true);
    expect(shouldHandleShortcut(keyEvent({ key: '?', shiftKey: true }), help)).toBe(true);
    expect(shouldHandleShortcut(keyEvent({ key: 'Escape' }), 'Escape', { scope: 'composer' })).toBe(
      true,
    );
    // Scope enforcement is strict: no global Escape fallback entry exists.
    expect(shouldHandleShortcut(keyEvent({ key: 'Escape' }), 'Escape', { scope: 'global' })).toBe(
      false,
    );
    expect(shouldHandleShortcut(keyEvent({ key: 'Escape', repeat: true }), 'Escape')).toBe(false);
    expect(
      shouldHandleShortcut(keyEvent({ key: 'k', ctrlKey: true }), 'mod+k', { scope: 'global' }),
    ).toBe(true);
  });
});
