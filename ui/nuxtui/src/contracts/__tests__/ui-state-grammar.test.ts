import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  UI_DEFAULT_SCOPE,
  UI_ID_RE,
  UI_KEY_RE,
  UI_NAMESPACE_RE,
  UI_SCOPE_RE,
  isValidUiId,
  isValidUiKey,
  isValidUiNamespace,
  isValidUiScope,
  normalizeUiScope,
} from '../ui-state-grammar';
import {
  UI_KEY_RE as STORE_UI_KEY_RE,
  UI_NAMESPACE_RE as STORE_UI_NAMESPACE_RE,
  isValidUiKey as storeIsValidUiKey,
  isValidUiNamespace as storeIsValidUiNamespace,
  isValidUiScope as storeIsValidUiScope,
  normalizeScope as storeNormalizeScope,
} from '../../stores/uistate-core';
import { uiStateMessageKey, uiStateRowPath } from '../../sync/ui-state';

// Fixture sets mirror server/internal/uistate/uistate.go address grammar; the
// server regexes are the authority (mirrored here without a Go import).
const VALID_UI_IDS = [
  'ui_alpha',
  'default',
  'a',
  'pl4in',
  'UI',
  '0start',
  'a'.repeat(64),
];
const INVALID_UI_IDS = [
  '',
  '-lead',
  '_lead',
  '.lead',
  'has space',
  'a/b',
  'a:b',
  'a'.repeat(65),
];

const VALID_NAMESPACES = ['ns_one', 'ns-one', 'ns.one', 'a', 'n'.repeat(48)];
const INVALID_NAMESPACES = ['', 'Ns', '1ns', 'ns one', 'ns:one', 'n'.repeat(49)];

const VALID_KEYS = ['k.1', 'k-1', '0start', 'safeMode', 'A', 'k'.repeat(64)];
const INVALID_KEYS = ['', '_lead', '.lead', '-lead', 'has space', 'chat:7', 'k'.repeat(65)];

const VALID_SCOPES = [
  'ui',
  'chat:7',
  'chat:A-b_c.1',
  'kind123456789012:1',
  'a:1',
  'chat:' + 'A'.repeat(64),
  'ui:abc',
];
const INVALID_SCOPES = [
  '',
  'UI',
  'chat:',
  'chat',
  ':7',
  'chat: space',
  'Chat:7',
  'a2345678901234567:1',
  'entity:character:1',
  'entity:universe:u1',
  'chat:bad/id',
  'chat_x:1',
  'chat-x:1',
  'chat.x:1',
  '1chat:7',
  'chat:-id',
  'chat:.id',
  'chat:_id',
  'chat:' + 'A'.repeat(65),
];

describe('UI-state wire address grammar (server parity)', () => {
  it('exposes the server default scope literal', () => {
    expect(UI_DEFAULT_SCOPE).toBe('ui');
    expect(UI_ID_RE.test('nuxtui')).toBe(true);
    expect(UI_NAMESPACE_RE.test('ui.prefs')).toBe(true);
    expect(UI_KEY_RE.test('theme')).toBe(true);
    expect(UI_SCOPE_RE.test('chat:7')).toBe(true);
  });

  it.each(VALID_UI_IDS)('accepts valid ui id %j', (ui) => {
    expect(isValidUiId(ui)).toBe(true);
    expect(UI_ID_RE.test(ui)).toBe(true);
  });

  it.each(INVALID_UI_IDS)('rejects invalid ui id %j', (ui) => {
    expect(isValidUiId(ui)).toBe(false);
    expect(UI_ID_RE.test(ui)).toBe(false);
  });

  it.each(VALID_NAMESPACES)('accepts valid namespace %j', (namespace) => {
    expect(isValidUiNamespace(namespace)).toBe(true);
    expect(UI_NAMESPACE_RE.test(namespace)).toBe(true);
  });

  it.each(INVALID_NAMESPACES)('rejects invalid namespace %j', (namespace) => {
    expect(isValidUiNamespace(namespace)).toBe(false);
    expect(UI_NAMESPACE_RE.test(namespace)).toBe(false);
  });

  it.each(VALID_KEYS)('accepts valid key %j', (key) => {
    expect(isValidUiKey(key)).toBe(true);
    expect(UI_KEY_RE.test(key)).toBe(true);
  });

  it.each(INVALID_KEYS)('rejects invalid key %j', (key) => {
    expect(isValidUiKey(key)).toBe(false);
    expect(UI_KEY_RE.test(key)).toBe(false);
  });

  it.each(VALID_SCOPES)('accepts valid scope %j', (scope) => {
    expect(isValidUiScope(scope)).toBe(true);
  });

  it.each(INVALID_SCOPES)('rejects invalid scope %j', (scope) => {
    expect(isValidUiScope(scope)).toBe(false);
    expect(UI_SCOPE_RE.test(scope)).toBe(false);
  });

  it('validates the default literal independently of the entity scope pattern', () => {
    expect(isValidUiScope('ui')).toBe(true);
    expect(UI_SCOPE_RE.test('ui')).toBe(false);
  });
});

describe('normalizeUiScope (server normalizeScope parity)', () => {
  it('maps empty/null/undefined scope to the default ui scope', () => {
    expect(normalizeUiScope()).toBe('ui');
    expect(normalizeUiScope(null)).toBe('ui');
    expect(normalizeUiScope(undefined)).toBe('ui');
    expect(normalizeUiScope('')).toBe('ui');
    expect(normalizeUiScope('ui')).toBe('ui');
  });

  it('leaves non-empty scopes unchanged for validator checks', () => {
    expect(normalizeUiScope('chat:abc')).toBe('chat:abc');
    expect(normalizeUiScope('entity:character:1')).toBe('entity:character:1');
    expect(isValidUiScope(normalizeUiScope('chat:abc'))).toBe(true);
    expect(isValidUiScope(normalizeUiScope('entity:character:1'))).toBe(false);
  });
});

// --- Store <-> sync <-> mock mirror parity --------------------------------

const MOCK_UI_STATE_SOURCE = readFileSync(
  fileURLToPath(new URL('../../../scripts/mock-uistate.mjs', import.meta.url)),
  'utf8',
);

function extractMockRegex(name: string): RegExp {
  const match = new RegExp(`const ${name} = /([^/\\n]+)/([a-z]*);`).exec(
    MOCK_UI_STATE_SOURCE,
  );
  if (!match) throw new Error(`mock-uistate.mjs is missing regex ${name}`);
  return new RegExp(match[1] ?? '', match[2] ?? '');
}

function extractMockDefaultScope(): string {
  const match = /const DEFAULT_SCOPE = '([^']+)';/.exec(MOCK_UI_STATE_SOURCE);
  if (!match?.[1]) throw new Error('mock-uistate.mjs is missing DEFAULT_SCOPE');
  return match[1];
}

const MOCK_UI_RE = extractMockRegex('UI_RE');
const MOCK_NS_RE = extractMockRegex('NS_RE');
const MOCK_KEY_RE = extractMockRegex('KEY_RE');
const MOCK_SCOPE_ENTITY_RE = extractMockRegex('SCOPE_ENTITY_RE');
const MOCK_DEFAULT_SCOPE = extractMockDefaultScope();

interface AddressParityCase {
  ui: string;
  namespace: string;
  key: string;
  scope: string;
  /** Whether namespace/key/scope form a valid address (ui handled separately). */
  addressValid: boolean;
  uiValid: boolean;
}

const ADDRESS_PARITY_CASES: AddressParityCase[] = [
  { ui: 'nuxtui', namespace: 'ui.prefs', key: 'theme', scope: 'ui', addressValid: true, uiValid: true },
  { ui: 'nuxtui', namespace: 'ns-one', key: 'k.1', scope: 'chat:abc', addressValid: true, uiValid: true },
  { ui: 'nuxtui', namespace: 'ns_one', key: 'k-1', scope: 'kind123:1', addressValid: true, uiValid: true },
  { ui: 'nuxtui', namespace: 'ui.prefs', key: 'theme', scope: 'chat:A-b_c.1', addressValid: true, uiValid: true },
  { ui: 'nuxtui', namespace: 'ui.prefs', key: 'theme', scope: `chat:${'A'.repeat(64)}`, addressValid: true, uiValid: true },
  { ui: 'nuxtui', namespace: 'ui.prefs', key: 'theme', scope: `chat:${'A'.repeat(65)}`, addressValid: false, uiValid: true },
  { ui: 'nuxtui', namespace: 'ui.prefs', key: 'theme', scope: 'chat:', addressValid: false, uiValid: true },
  { ui: 'nuxtui', namespace: 'ui.prefs', key: 'theme', scope: 'chat:bad/id', addressValid: false, uiValid: true },
  { ui: 'nuxtui', namespace: 'ui.prefs', key: 'theme', scope: 'Chat:7', addressValid: false, uiValid: true },
  { ui: 'nuxtui', namespace: 'ui.prefs', key: 'theme', scope: 'chat_x:1', addressValid: false, uiValid: true },
  { ui: 'nuxtui', namespace: 'ui.prefs', key: 'theme', scope: 'entity:character:1', addressValid: false, uiValid: true },
  { ui: 'nuxtui', namespace: 'ui.prefs', key: 'theme', scope: 'chat:-id', addressValid: false, uiValid: true },
  { ui: 'nuxtui', namespace: 'Bad Namespace', key: 'theme', scope: 'ui', addressValid: false, uiValid: true },
  { ui: 'nuxtui', namespace: 'ui.prefs', key: 'chat:7', scope: 'ui', addressValid: false, uiValid: true },
  { ui: 'nuxtui', namespace: 'ui.prefs', key: 'theme', scope: 'ui', addressValid: true, uiValid: true },
  { ui: 'bad ui', namespace: 'ui.prefs', key: 'theme', scope: 'ui', addressValid: true, uiValid: false },
  { ui: 'a'.repeat(65), namespace: 'ui.prefs', key: 'theme', scope: 'ui', addressValid: true, uiValid: false },
  { ui: 'UI', namespace: 'ui.prefs', key: 'theme', scope: 'ui', addressValid: true, uiValid: true },
];

function mockValidateScope(scope: string): boolean {
  return scope === MOCK_DEFAULT_SCOPE || MOCK_SCOPE_ENTITY_RE.test(scope);
}

describe('address grammar parity across store, sync, and mock mirror', () => {
  it('mock-uistate.mjs patterns and default scope match the shared grammar owner', () => {
    expect(MOCK_UI_RE.source).toBe(UI_ID_RE.source);
    expect(MOCK_NS_RE.source).toBe(UI_NAMESPACE_RE.source);
    expect(MOCK_KEY_RE.source).toBe(UI_KEY_RE.source);
    expect(MOCK_SCOPE_ENTITY_RE.source).toBe(UI_SCOPE_RE.source);
    expect(MOCK_DEFAULT_SCOPE).toBe(UI_DEFAULT_SCOPE);
    expect(STORE_UI_NAMESPACE_RE.source).toBe(UI_NAMESPACE_RE.source);
    expect(STORE_UI_KEY_RE.source).toBe(UI_KEY_RE.source);
  });

  it.each(ADDRESS_PARITY_CASES)(
    'agrees on $ui/$namespace/$key/$scope (address valid: $addressValid)',
    ({ ui, namespace, key, scope, addressValid, uiValid }) => {
      const shared = {
        ui: isValidUiId(ui),
        namespace: isValidUiNamespace(namespace),
        key: isValidUiKey(key),
        scope: isValidUiScope(scope),
      };
      expect(shared.ui).toBe(uiValid);
      expect(shared.namespace && shared.key && shared.scope).toBe(addressValid);

      // Store re-exports validate identically.
      expect(storeIsValidUiNamespace(namespace)).toBe(shared.namespace);
      expect(storeIsValidUiKey(key)).toBe(shared.key);
      expect(storeIsValidUiScope(scope)).toBe(shared.scope);

      // Mock mirror validators validate identically.
      expect(MOCK_UI_RE.test(ui)).toBe(shared.ui);
      expect(MOCK_NS_RE.test(namespace)).toBe(shared.namespace);
      expect(MOCK_KEY_RE.test(key)).toBe(shared.key);
      expect(mockValidateScope(scope)).toBe(shared.scope);

      // Sync address normalization accepts exactly the valid addresses.
      const address = { namespace, key, scope };
      if (addressValid) {
        expect(uiStateMessageKey(address)).toBe(`ui:${namespace}:${key}:${scope}`);
        expect(uiStateRowPath(address)).toBe(
          `/ui-state/nuxtui/${encodeURIComponent(namespace)}/${encodeURIComponent(key)}?scope=${encodeURIComponent(scope)}`,
        );
      } else {
        expect(() => uiStateMessageKey(address)).toThrow();
        expect(() => uiStateRowPath(address)).toThrow();
      }
    },
  );

  it('store normalizeScope matches sync normalizeUiScope', () => {
    for (const input of [undefined, null, '', 'ui', 'chat:abc', 'entity:character:1']) {
      expect(storeNormalizeScope(input)).toBe(normalizeUiScope(input));
    }
    expect(storeNormalizeScope('')).toBe('ui');
    expect(normalizeUiScope('')).toBe('ui');
  });
});
