/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { getByPath } from '@/stores/helpers';
import {
  COMPRESSION_BROWSER_LEAF_DEFS,
  COMPRESSION_SCOPE_NOTE,
  COMPRESSION_SERVER_LEAF_DEFS,
  SYSTEM_LEAF_DEFS,
  SYSTEM_RESTART_NOTE,
  buildSystemPatch,
  isTrustedProxyEntry,
  listenFormatError,
  systemDraftFromValues,
  systemFieldErrors,
  systemLeafDef,
  systemOwnedPaths,
  systemSectionGroups,
  systemValidationSummary,
  validateSystemDraft,
} from '../admin/admin-system-catalog';
import {
  RESTART_BANNER_TEXT,
  buildRestartBanner,
  kickAllFeedback,
  relistenFeedback,
  restartBannerText,
  restartFeedback,
  restartReasonLabel,
  restartReasonLabels,
  rotateKeyFeedback,
  systemSavedFeedback,
} from '../admin/admin-feedback';
import {
  COMPANION_ACTION_LABELS,
  COMPANION_ACTIONS,
  companionControlFeedback,
  companionControlGuard,
  companionDisabledReason,
  companionStateColor,
  formatYesNo,
} from '../admin/admin-companion-core';
import { SYSTEM_CONTROL_DEFS, adminControlDef } from '../admin/admin-controls';

interface SchemaNode {
  type?: string;
  minimum?: number;
  maximum?: number;
  enum?: string[];
  items?: SchemaNode;
  properties?: Record<string, SchemaNode>;
}

interface DefaultsDoc {
  catalogs: Array<{ id: string; schema: SchemaNode }>;
  application: Record<string, unknown>;
}

const defaultsPath = fileURLToPath(
  new URL('../../../../../../docs/generated/defaults.json', import.meta.url),
);
const defaults = JSON.parse(readFileSync(defaultsPath, 'utf8')) as DefaultsDoc;
const appCatalog = defaults.catalogs.find((catalog) => catalog.id === 'app');
if (!appCatalog) throw new Error('app catalog missing from docs/generated/defaults.json');

function collectLeaves(
  node: SchemaNode,
  prefix = '',
  out: Array<{ path: string; node: SchemaNode }> = [],
): Array<{ path: string; node: SchemaNode }> {
  for (const [key, child] of Object.entries(node.properties ?? {})) {
    const path = prefix.length > 0 ? `${prefix}.${key}` : key;
    if (child.type === 'object' && child.properties) collectLeaves(child, path, out);
    else out.push({ path, node: child });
  }
  return out;
}

const schemaLeaves = collectLeaves(appCatalog.schema);
const schemaLeafByPath = new Map(schemaLeaves.map((entry) => [entry.path, entry.node]));
const systemPaths = systemOwnedPaths('system');
const compressionPaths = systemOwnedPaths('compression-server');

function expectedSchemaType(type: string): string {
  return type === 'string-array' ? 'array' : type;
}

describe('admin-system-catalog leaf catalogs', () => {
  it('matches the app catalog schema paths, types, bounds, enums, and shipped defaults', () => {
    expect([...systemPaths].sort()).toEqual(
      schemaLeaves
        .filter((entry) => /^(server|http|auth)\./.test(entry.path))
        .map((entry) => entry.path)
        .sort(),
    );
    expect([...compressionPaths].sort()).toEqual(
      schemaLeaves
        .filter(
          (entry) =>
            entry.path.startsWith('compression.server.') ||
            entry.path.startsWith('compression.browser.'),
        )
        .map((entry) => entry.path)
        .sort(),
    );

    for (const def of [
      ...SYSTEM_LEAF_DEFS,
      ...COMPRESSION_SERVER_LEAF_DEFS,
      ...COMPRESSION_BROWSER_LEAF_DEFS,
    ]) {
      const node = schemaLeafByPath.get(def.path);
      expect(node, `${def.path} exists in app schema`).toBeDefined();
      expect(node!.type, def.path).toBe(expectedSchemaType(def.type));
      if (def.type === 'string-array') expect(node!.items?.type, def.path).toBe('string');
      if (def.min !== undefined) expect(node!.minimum, `${def.path} minimum`).toBe(def.min);
      else expect(node!.minimum, `${def.path} has no minimum`).toBeUndefined();
      if (def.max !== undefined) expect(node!.maximum, `${def.path} maximum`).toBe(def.max);
      else expect(node!.maximum, `${def.path} has no maximum`).toBeUndefined();
      if (def.options) {
        expect(node!.enum, `${def.path} enum`).toEqual(def.options.map((option) => option.value));
      } else {
        expect(node!.enum, `${def.path} has no enum`).toBeUndefined();
      }
      if (def.itemOptions) {
        expect(node!.items?.enum, `${def.path} item enum`).toEqual(
          def.itemOptions.map((option) => option.value),
        );
      }
      expect(def.defaultValue, `${def.path} default`).toEqual(
        getByPath(defaults.application, def.path),
      );
    }
  });

  it('owns no auth-mode, single-account, companion config, or compression keys in System', () => {
    expect(systemLeafDef('auth.mode')).toBeUndefined();
    expect(systemLeafDef('auth.single_account')).toBeUndefined();
    expect(systemLeafDef('companion.port')).toBeUndefined();
    expect(systemPaths.some((path) => path.startsWith('companion.'))).toBe(false);
    expect(systemPaths.some((path) => path.startsWith('compression.'))).toBe(false);
  });

  it('groups owned leaves into the section groups in order', () => {
    const systemGroups = systemSectionGroups('system');
    expect(systemGroups.map((group) => group.label)).toEqual(['Authentication', 'Server and limits']);
    expect(systemGroups.flatMap((group) => group.leaves.map((leaf) => leaf.path))).toHaveLength(
      systemPaths.length,
    );
    expect(systemGroups[0]?.leaves.every((leaf) => leaf.path.startsWith('auth.'))).toBe(true);
    expect(
      systemGroups[1]?.leaves.map((leaf) => leaf.path).every((path) => /^(server|http)\./.test(path)),
    ).toBe(true);

    const compressionGroups = systemSectionGroups('compression-server');
    expect(compressionGroups.map((group) => group.label)).toEqual([
      'Policy',
      'Limits',
      'Scope',
      'Browser compression',
    ]);
    expect(
      compressionGroups
        .find((group) => group.id === 'compression-browser')
        ?.leaves.map((leaf) => leaf.path),
    ).toEqual([
      'compression.browser.rate',
      'compression.browser.quantize',
      'compression.browser.model',
      'compression.browser.force_tokens',
      'compression.browser.drop_consecutive',
    ]);
    expect(
      compressionGroups.flatMap((group) => group.leaves.map((leaf) => leaf.path)),
    ).toHaveLength(compressionPaths.length);
  });
});

describe('system draft and patch helpers', () => {
  it('builds drafts from sparse overrides over shipped defaults and clones values', () => {
    const draft = systemDraftFromValues(
      { server: { listen: '0.0.0.0:9090' }, http: { max_body_bytes: 123 } },
      systemPaths,
    );
    expect(draft['server.listen']).toBe('0.0.0.0:9090');
    expect(draft['http.max_body_bytes']).toBe(123);
    expect(draft['auth.password_min_length']).toBe(8);
    expect(draft['http.trusted_proxies']).toEqual([]);

    const defaultsOnly = systemDraftFromValues({}, systemPaths);
    expect(defaultsOnly['server.listen']).toBe('127.0.0.1:8080');

    const stored = { http: { trusted_proxies: ['127.0.0.1'] } };
    const cloned = systemDraftFromValues(stored, systemPaths);
    (cloned['http.trusted_proxies'] as string[]).push('10.0.0.1');
    expect(stored.http.trusted_proxies).toEqual(['127.0.0.1']);

    expect(systemDraftFromValues({ server: { listen: 42 } }, systemPaths)['server.listen']).toBe(
      '127.0.0.1:8080',
    );
    expect(() => systemDraftFromValues({}, ['nope.path'])).toThrow(
      'Unknown system config path',
    );
  });

  it('diffs nested patches for changed owned leaves only, with no clear semantics', () => {
    const baseline = systemDraftFromValues({}, systemPaths);
    const draft = {
      ...baseline,
      'server.listen': ' 127.0.0.1:9000 ',
      'http.max_body_bytes': 1024,
    };
    expect(buildSystemPatch(baseline, draft)).toEqual({
      server: { listen: '127.0.0.1:9000' },
      http: { max_body_bytes: 1024 },
    });

    expect(
      buildSystemPatch(baseline, { ...baseline, 'server.listen': '  127.0.0.1:8080  ' }),
    ).toEqual({});

    expect(
      buildSystemPatch(baseline, { ...baseline, 'http.trusted_proxies': [' 127.0.0.1 '] }),
    ).toEqual({ http: { trusted_proxies: ['127.0.0.1'] } });

    const baselineCompression = systemDraftFromValues({}, compressionPaths);
    const compressionDraft = {
      ...baselineCompression,
      'compression.server.provider': 'heuristic',
      'compression.server.scope.allowed_profiles': ['off', 'light'],
      'compression.server.scope.custom_rate_min': 0.2,
    };
    expect(buildSystemPatch(baselineCompression, compressionDraft)).toEqual({
      compression: {
        server: {
          provider: 'heuristic',
          scope: {
            allowed_profiles: ['off', 'light'],
            custom_rate_min: 0.2,
          },
        },
      },
    });

    const { ['server.listen']: _omit, ...withoutDraft } = draft;
    expect(buildSystemPatch(draft, withoutDraft)).toEqual({});
  });
});

describe('system draft validation', () => {
  it('accepts shipped defaults for both sections', () => {
    expect(validateSystemDraft('system', systemDraftFromValues({}, systemPaths))).toEqual([]);
    expect(
      validateSystemDraft(
        'compression-server',
        systemDraftFromValues({}, compressionPaths),
      ),
    ).toEqual([]);
  });

  it('validates integer/number bounds and required values', () => {
    const draft = systemDraftFromValues({}, systemPaths);
    draft['http.max_body_bytes'] = 0;
    let issues = validateSystemDraft('system', draft);
    expect(issues).toContainEqual({
      path: 'http.max_body_bytes',
      message: 'Max body bytes must be at least 1',
    });

    draft['http.max_body_bytes'] = 1.5;
    issues = validateSystemDraft('system', draft);
    expect(issues).toContainEqual({
      path: 'http.max_body_bytes',
      message: 'Max body bytes must be an integer',
    });

    delete draft['auth.access_ttl_seconds'];
    issues = validateSystemDraft('system', draft);
    expect(issues).toContainEqual({
      path: 'auth.access_ttl_seconds',
      message: 'Access TTL (seconds) is required',
    });

    const compression = systemDraftFromValues({}, compressionPaths);
    compression['compression.server.max_per_scan'] = 0;
    compression['compression.server.timeout_secs'] = 1.5;
    compression['compression.server.scope.custom_rate_min'] = -0.1;
    compression['compression.server.scope.custom_rate_max'] = 2;
    expect(systemFieldErrors('compression-server', compression)).toMatchObject({
      'compression.server.max_per_scan': 'Max per scan must be at least 1',
      'compression.server.timeout_secs': 'Timeout (seconds) must be an integer',
      'compression.server.scope.custom_rate_min': 'Custom rate min must be at least 0',
      'compression.server.scope.custom_rate_max': 'Custom rate max must be at most 1',
    });
  });

  it('validates listen address shortcut format', () => {
    expect(listenFormatError('127.0.0.1:8080')).toBeNull();
    expect(listenFormatError(':9090')).toBeNull();
    expect(listenFormatError('[::1]:8080')).toBeNull();
    expect(listenFormatError('')).toBe('Listen address is required');
    expect(listenFormatError('localhost')).toContain('host:port');
    expect(listenFormatError('host:99999')).toContain('1 and 65535');
    expect(listenFormatError('host:abc')).toContain('1 and 65535');
    expect(listenFormatError('[::1')).toContain('invalid IPv6 host');

    const draft = systemDraftFromValues({}, systemPaths);
    draft['server.listen'] = 'not-an-address';
    expect(systemFieldErrors('system', draft)['server.listen']).toContain('host:port');
  });

  it('validates trusted proxies as non-empty IP/CIDR strings', () => {
    expect(isTrustedProxyEntry('127.0.0.1')).toBe(true);
    expect(isTrustedProxyEntry('10.0.0.0/8')).toBe(true);
    expect(isTrustedProxyEntry('::1')).toBe(true);
    expect(isTrustedProxyEntry('fe80::1/64')).toBe(true);
    expect(isTrustedProxyEntry('not-an-ip')).toBe(false);
    expect(isTrustedProxyEntry('10.0.0.0/33')).toBe(false);
    expect(isTrustedProxyEntry('256.1.1.1')).toBe(false);
    expect(isTrustedProxyEntry('127.0.0.1/8/8')).toBe(false);
    expect(isTrustedProxyEntry('')).toBe(false);

    const draft = systemDraftFromValues({}, systemPaths);
    draft['http.trusted_proxies'] = ['127.0.0.1', '10.0.0.0/8', '::1', 'fe80::1/64'];
    expect(systemFieldErrors('system', draft)['http.trusted_proxies']).toBeUndefined();

    draft['http.trusted_proxies'] = [''];
    expect(systemFieldErrors('system', draft)['http.trusted_proxies']).toContain('non-empty');
    draft['http.trusted_proxies'] = ['not-an-ip'];
    expect(systemFieldErrors('system', draft)['http.trusted_proxies']).toBe(
      'Invalid trusted proxy entry "not-an-ip"',
    );
    draft['http.trusted_proxies'] = ['127.0.0.1', 5];
    expect(systemFieldErrors('system', draft)['http.trusted_proxies']).toContain(
      'list of strings',
    );
  });

  it('validates enum options, allowed_profiles subset, and custom rate ordering', () => {
    const compression = systemDraftFromValues({}, compressionPaths);
    compression['compression.server.provider'] = 'bogus';
    compression['compression.server.quantize'] = 'int4';
    compression['compression.server.scope.allowed_profiles'] = ['off', 'extreme'];
    compression['compression.server.force_tokens'] = ['ok', 4];
    const errors = systemFieldErrors('compression-server', compression);
    expect(errors['compression.server.provider']).toContain('must be one of auto, heuristic, llmlingua2');
    expect(errors['compression.server.quantize']).toContain('must be one of auto, int8, fp16');
    expect(errors['compression.server.scope.allowed_profiles']).toContain(
      'unsupported value "extreme"',
    );
    expect(errors['compression.server.force_tokens']).toContain('list of strings');

    const valid = systemDraftFromValues({}, compressionPaths);
    valid['compression.server.scope.allowed_profiles'] = ['off', 'balanced', 'custom'];
    expect(validateSystemDraft('compression-server', valid)).toEqual([]);

    valid['compression.server.scope.custom_rate_min'] = 0.8;
    valid['compression.server.scope.custom_rate_max'] = 0.2;
    let issues = validateSystemDraft('compression-server', valid);
    expect(issues).toContainEqual({
      path: 'compression.server.scope.custom_rate_max',
      message: 'Custom rate max must be at least custom rate min',
    });
    expect(systemValidationSummary(issues)).toBe('Fix 1 issue before saving.');

    valid['compression.server.scope.custom_rate_max'] = 0.9;
    issues = validateSystemDraft('compression-server', valid);
    expect(issues.find((issue) => issue.path === 'compression.server.scope.custom_rate_max')).toBeUndefined();
    expect(systemValidationSummary(issues)).toBe('');

    valid['compression.server.scope.custom_rate_min'] = 0.5;
    valid['compression.server.scope.custom_rate_max'] = 0.4;
    valid['compression.server.timeout_secs'] = 0;
    issues = validateSystemDraft('compression-server', valid);
    expect(systemValidationSummary(issues)).toBe('Fix 2 issues before saving.');
  });
});

describe('admin-feedback, companion core, and control descriptors', () => {
  it('builds save and control feedback strings', () => {
    expect(systemSavedFeedback('system', false)).toBe('System configuration saved.');
    expect(systemSavedFeedback('system', true)).toBe(
      'System configuration saved. Restart the server to apply.',
    );
    expect(systemSavedFeedback('compression-server', false)).toBe(
      'Compression server policy saved.',
    );
    expect(systemSavedFeedback('compression-server', true)).toBe(
      'Compression server policy saved. Restart the server to apply.',
    );
    expect(kickAllFeedback(3)).toBe('Revoked 3 sessions.');
    expect(kickAllFeedback(1)).toBe('Revoked 1 session.');
    expect(relistenFeedback(true)).toBe('Re-listen accepted.');
    expect(relistenFeedback(false)).toBe('Re-listen failed.');
    expect(restartFeedback(true)).toBe('Restart accepted.');
    expect(restartFeedback(false)).toBe('Restart failed.');
    expect(rotateKeyFeedback('key-2')).toBe('Signing key key-2 created.');
    expect(companionControlFeedback('start', 'running')).toBe(
      'Start completed: state is now running.',
    );
    expect(companionControlFeedback('stop', 'stopped')).toBe(
      'Stop completed: state is now stopped.',
    );
    expect(SYSTEM_RESTART_NOTE).toBe('Listen and auth policy changes require a restart.');
    expect(COMPRESSION_SCOPE_NOTE).toContain('Settings > Compression');
  });

  it('labels restart reasons and builds the restart banner from response/status', () => {
    const idle = { restart_required: false, restart_reasons: [] };
    expect(buildRestartBanner(false, idle)).toEqual({
      visible: false,
      text: RESTART_BANNER_TEXT,
      reasons: [],
    });
    expect(buildRestartBanner(false, null)).toEqual({
      visible: false,
      text: RESTART_BANNER_TEXT,
      reasons: [],
    });
    expect(buildRestartBanner(true, null).visible).toBe(true);
    expect(restartBannerText()).toBe(
      'Restart required: saved system changes are not active until the server restarts.',
    );

    const pending = buildRestartBanner(false, {
      restart_required: true,
      restart_reasons: ['listen', 'auth', 'http', 'companion', 'config', 'mystery_id', ''],
    });
    expect(pending.visible).toBe(true);
    expect(pending.text).toBe(
      'Restart required: saved system changes are not active until the server restarts.',
    );
    expect(pending.reasons).toEqual([
      'Listen address',
      'Auth policy',
      'Trusted proxies',
      'Companion',
      'Configuration',
      'Mystery id',
    ]);
    expect(restartReasonLabel('custom_reason')).toBe('Custom reason');
    expect(restartReasonLabels(['listen', 'listen', ''])).toEqual(['Listen address']);
  });

  it('derives companion control disabled reasons and state colors', () => {
    const running = { running: true };
    const stopped = { running: false };
    expect(companionControlGuard(running, 'start')).toEqual({
      disabled: true,
      reason: 'Companion is already running',
    });
    expect(companionControlGuard(running, 'stop')).toEqual({ disabled: false, reason: '' });
    expect(companionControlGuard(running, 'restart')).toEqual({ disabled: false, reason: '' });
    expect(companionControlGuard(stopped, 'start')).toEqual({ disabled: false, reason: '' });
    expect(companionControlGuard(stopped, 'stop')).toEqual({
      disabled: true,
      reason: 'Companion is already stopped',
    });
    expect(companionControlGuard(stopped, 'restart')).toEqual({
      disabled: true,
      reason: 'Start the companion first',
    });
    expect(companionDisabledReason(running, 'start')).toBe('Companion is already running');
    expect(companionControlGuard(running, 'stop', { busy: true })).toEqual({
      disabled: true,
      reason: 'A companion control action is already running',
    });
    expect(companionControlGuard(null, 'start').disabled).toBe(true);
    expect(companionControlGuard(null, 'start', { loading: true }).reason).toBe(
      'Companion status is loading',
    );

    expect(companionStateColor('ready')).toBe('success');
    expect(companionStateColor('starting')).toBe('info');
    expect(companionStateColor('degraded')).toBe('warning');
    expect(companionStateColor('error')).toBe('error');
    expect(companionStateColor('stopped')).toBe('neutral');
    expect(formatYesNo(true)).toBe('yes');
    expect(formatYesNo(false)).toBe('no');
    expect(formatYesNo(undefined)).toBe('unknown');
    expect(COMPANION_ACTIONS).toEqual(['start', 'stop', 'restart']);
    expect(COMPANION_ACTION_LABELS).toEqual({ start: 'Start', stop: 'Stop', restart: 'Restart' });
  });

  it('describes the admin control confirmations with oracle wording', () => {
    expect(SYSTEM_CONTROL_DEFS.map((control) => control.key)).toEqual([
      'kick-all',
      'relisten',
      'restart',
      'rotate-key',
    ]);
    expect(adminControlDef('kick-all')).toMatchObject({
      label: 'Kick all sessions',
      title: 'Kick all sessions',
      confirmLabel: 'Kick all sessions',
      destructive: true,
    });
    expect(adminControlDef('kick-all')?.message).toContain('This window is also signed out.');
    expect(adminControlDef('relisten')).toMatchObject({
      title: 'Re-listen',
      confirmLabel: 'Re-listen',
      destructive: false,
    });
    expect(adminControlDef('restart')).toMatchObject({
      label: 'Restart server',
      title: 'Restart server',
      message: 'Restart the server process? Active streams and requests are interrupted.',
      confirmLabel: 'Restart server',
      destructive: true,
    });
    expect(adminControlDef('rotate-key')?.message).toContain('retired keys');
    expect(adminControlDef('missing' as never)).toBeUndefined();
  });
});
