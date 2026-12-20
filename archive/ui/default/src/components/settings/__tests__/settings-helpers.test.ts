import { describe, expect, it } from 'vitest';
import type { ProvenanceEntry } from '@/stores';
import {
  SETTINGS_TABS,
  backupTimestampLabel,
  canResetSeed,
  describeRestoreStatus,
  formatBytes,
  normalizeShortcut,
  parseJsonObjectText,
  parseOptionalNumber,
  parsePositiveInt,
  resolveSettingsTab,
  restoreStageState,
  seedBadge,
  settingsGroupsFor,
  sharedDownloadUrl,
  validateCompressionDraft,
  validateGuidedOverrideDraft,
  validateQueueDraft,
  validateQuickReplyShortcut,
  validateRegexDraft,
  validateScrollDraft,
  validateScrollShares,
  scrollDraftFromValues,
  scrollPatchFromDraft,
  scrollSharesFromDraft,
  regexPatternError,
  filterRegexRules,
  regexRuleMatches,
  regexRulePreview,
  sortRegexRules,
  isConflictUiError,
  visibleSettingsTabs,
  targetsSide,
} from '../settings-helpers';

function provenance(overrides: Partial<ProvenanceEntry> = {}): ProvenanceEntry {
  return {
    leaf_hash: 'hash',
    path: 'image.width',
    source_version: '4',
    status: 'seeded',
    unit: 'image',
    updated_at: 1,
    ...overrides,
  };
}

describe('settings IA helpers', () => {
  it('groups tabs per spec order and hides admin for non-admins', () => {
    const nonAdmin = settingsGroupsFor(false);
    expect(nonAdmin.map((group) => group.id)).toEqual(['behavior', 'generation', 'data', 'info']);
    expect(nonAdmin.map((group) => group.label)).toEqual(['Behavior', 'Generation', 'Data', 'Info']);
    expect(nonAdmin.flatMap((group) => group.tabs.map((tab) => tab.slug))).not.toContain('system');
    const admin = settingsGroupsFor(true);
    expect(admin.map((group) => group.id)).toEqual([
      'behavior',
      'generation',
      'data',
      'info',
      'admin',
    ]);
    const behavior = admin.find((group) => group.id === 'behavior');
    expect(behavior?.tabs.map((tab) => tab.slug)).toEqual(['defaults', 'compression', 'scroll']);
    const generation = admin.find((group) => group.id === 'generation');
    expect(generation?.tabs.map((tab) => tab.slug)).toEqual(['roles', 'queue', 'images']);
    const data = admin.find((group) => group.id === 'data');
    expect(data?.tabs.map((tab) => tab.slug)).toEqual(['regex', 'shared']);
    const info = admin.find((group) => group.id === 'info');
    expect(info?.tabs.map((tab) => tab.slug)).toEqual(['about', 'debug']);
    const adminGroup = admin.find((group) => group.id === 'admin');
    expect(adminGroup?.tabs.map((tab) => tab.slug)).toEqual([
      'system',
      'compression-server',
      'companion',
      'backup',
      'audit',
    ]);
    expect(visibleSettingsTabs(false).every((tab) => !tab.adminOnly)).toBe(true);
  });

  it('resolves unknown, moved, and unauthorized tabs to defaults with redirect', () => {
    expect(resolveSettingsTab(undefined, false)).toEqual({ tab: 'defaults', redirect: true });
    expect(resolveSettingsTab('nope', false)).toEqual({ tab: 'defaults', redirect: true });
    expect(resolveSettingsTab('scroll', false)).toEqual({ tab: 'scroll', redirect: false });
    expect(resolveSettingsTab(['regex'], true)).toEqual({ tab: 'regex', redirect: false });
    expect(resolveSettingsTab('system', false)).toEqual({ tab: 'defaults', redirect: true });
    expect(resolveSettingsTab('system', true)).toEqual({ tab: 'system', redirect: false });
    for (const moved of ['profile', 'account', 'connections', 'users', 'quick-replies']) {
      expect(resolveSettingsTab(moved, true)).toEqual({ tab: 'defaults', redirect: true });
    }
    expect(resolveSettingsTab('audit', false)).toEqual({ tab: 'defaults', redirect: true });
    expect(resolveSettingsTab('audit', true)).toEqual({ tab: 'audit', redirect: false });
    expect(SETTINGS_TABS.filter((tab) => tab.adminOnly).map((tab) => tab.slug)).toEqual([
      'system',
      'compression-server',
      'companion',
      'backup',
      'audit',
    ]);
  });

  it('keeps settings labels unique and free of moved-page collisions', () => {
    const labels = SETTINGS_TABS.map((tab) => tab.label);
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels).not.toContain('Profile');
    expect(labels).not.toContain('Account');
    expect(SETTINGS_TABS.find((tab) => tab.slug === 'defaults')?.label).toBe('Defaults');
    expect(SETTINGS_TABS.find((tab) => tab.slug === 'roles')?.label).toBe('Connection roles');
  });
});

describe('provenance and error helpers', () => {
  it('maps seed status to badges and reset availability', () => {
    expect(seedBadge(null)).toBeNull();
    expect(seedBadge(provenance({ status: 'seeded' }))).toEqual({ label: 'Default', severity: 'info' });
    expect(seedBadge(provenance({ status: 'edited' }))).toEqual({ label: 'Edited', severity: 'warn' });
    expect(seedBadge(provenance({ status: 'missing' }))).toEqual({ label: 'Missing', severity: 'secondary' });
    expect(canResetSeed(provenance({ status: 'seeded' }))).toBe(false);
    expect(canResetSeed(provenance({ status: 'edited' }))).toBe(true);
    expect(canResetSeed(provenance({ status: 'missing' }))).toBe(true);
    expect(canResetSeed(null)).toBe(false);
  });

  it('detects conflict errors but not busy', () => {
    expect(isConflictUiError({ message: 'x', code: 'conflict' })).toBe(true);
    expect(isConflictUiError({ message: 'x', code: 'x', status: 409 })).toBe(true);
    expect(isConflictUiError({ message: 'x', code: 'busy', status: 409 })).toBe(false);
    expect(isConflictUiError({ message: 'x', code: 'validation', status: 400 })).toBe(false);
    expect(isConflictUiError(null)).toBe(false);
  });
});

describe('quick reply shortcuts', () => {
  it('normalizes shortcuts with one slash, lowercase, hyphenated spaces', () => {
    expect(normalizeShortcut('Hello World')).toBe('/hello-world');
    expect(normalizeShortcut('  /Hello  ')).toBe('/hello');
    expect(normalizeShortcut('//Foo')).toBe('/foo');
    expect(normalizeShortcut('Hello_World')).toBe('/hello_world');
    expect(normalizeShortcut('   ')).toBe('');
    expect(normalizeShortcut('/')).toBe('');
  });

  it('rejects reserved commands and invalid shapes', () => {
    for (const reserved of ['/db', '/image', '/img', '/party', '/search', '/roll', '/lastreply', 'DB', '/IMAGE']) {
      const result = validateQuickReplyShortcut(reserved);
      expect(result.error).not.toBeNull();
      expect(result.error).toContain('reserved');
    }
    expect(validateQuickReplyShortcut('')).toEqual({
      normalized: '',
      error: 'Shortcut is required (for example /hello)',
    });
    expect(validateQuickReplyShortcut('/').error).not.toBeNull();
    expect(validateQuickReplyShortcut('greet').error).toBeNull();
    expect(validateQuickReplyShortcut('/greet').normalized).toBe('/greet');
    expect(validateQuickReplyShortcut('/bad$char').error).not.toBeNull();
  });
});

describe('regex helpers', () => {
  it('validates single-side targets and section consistency', () => {
    expect(targetsSide(['user_message', 'party_message'])).toBe('request');
    expect(targetsSide(['to_user_response', 'to_party_response'])).toBe('response');
    expect(targetsSide(['user_message', 'to_user_response'])).toBe('mixed');
    expect(targetsSide([])).toBeNull();

    const ok = validateRegexDraft({
      section: 'request',
      find: 'foo(bar)',
      flags: 'i',
      targets: ['user_message'],
    });
    expect(ok.errors).toEqual([]);
    expect(ok.warnings).toEqual([]);
    expect(ok.inferredSection).toBe('request');

    const mixed = validateRegexDraft({
      section: 'request',
      find: 'foo',
      flags: '',
      targets: ['user_message', 'to_user_response'],
    });
    expect(mixed.errors.some((message) => message.includes('one side only'))).toBe(true);
    expect(mixed.inferredSection).toBeNull();

    const mismatch = validateRegexDraft({
      section: 'request',
      find: 'foo',
      flags: '',
      targets: ['to_user_response'],
    });
    expect(mismatch.errors.some((message) => message.includes('response side'))).toBe(true);

    const unknown = validateRegexDraft({
      section: 'response',
      find: 'foo',
      flags: '',
      targets: ['bogus_target'],
    });
    expect(unknown.errors.some((message) => message.includes('known request or response targets'))).toBe(true);
  });

  it('validates missing find and warns on invalid patterns without blocking', () => {
    const missing = validateRegexDraft({ section: 'response', find: '   ', flags: '', targets: [] });
    expect(missing.errors).toContain('Find pattern is required');

    const invalid = validateRegexDraft({
      section: 'response',
      find: '(unclosed',
      flags: 'i',
      targets: ['to_user_response'],
    });
    expect(invalid.errors).toEqual([]);
    expect(invalid.warnings.length).toBe(1);
    expect(invalid.warnings[0]).toContain('does not compile');

    expect(regexPatternError('foo', 'i')).toBeNull();
    expect(regexPatternError('(', '')).not.toBeNull();
    expect(regexPatternError('foo', 'z')).not.toBeNull();
  });

  it('filters and sorts rule lists and formats collapsed previews', () => {
    const rules = [
      { id: 'r1', name: 'Zeta strip', find: 'foo(\\d+)', replace: '', note: 'remove tags' },
      { id: 'r2', name: 'alpha clean', find: '\\s+$', replace: '', note: 'trim spaces' },
      { id: 'r3', name: 'Beta', find: 'bar', replace: '', note: '' },
    ] as unknown as Parameters<typeof filterRegexRules>[0];
    expect(filterRegexRules(rules, '').map((rule) => rule.id)).toEqual(['r1', 'r2', 'r3']);
    expect(filterRegexRules(rules, 'alpha').map((rule) => rule.id)).toEqual(['r2']);
    expect(filterRegexRules(rules, 'foo(').map((rule) => rule.id)).toEqual(['r1']);
    expect(filterRegexRules(rules, 'SPACES').map((rule) => rule.id)).toEqual(['r2']);
    expect(regexRuleMatches(rules[0] as never, 'tags')).toBe(true);
    expect(regexRuleMatches(rules[0] as never, 'missing')).toBe(false);
    expect(sortRegexRules(rules, 'order').map((rule) => rule.id)).toEqual(['r1', 'r2', 'r3']);
    expect(sortRegexRules(rules, 'name').map((rule) => rule.id)).toEqual(['r2', 'r3', 'r1']);
    expect(regexRulePreview(rules[0] as never)).toBe('/foo(\\d+)/ - remove tags');
    expect(regexRulePreview(rules[2] as never)).toBe('/bar/');
  });
});

describe('scroll helpers', () => {
  it('validates advanced share sums (<= 100%) and ranges', () => {
    expect(validateScrollShares({ reserved: 15, verbatim: 55, compression: 20 })).toEqual([]);
    expect(validateScrollShares({ reserved: 60, verbatim: 50, compression: 20 })).toEqual([
      'Shares total 130% and must sum to 100% or less',
    ]);
    expect(validateScrollShares({ reserved: -1 })).toContain('reserved share must be >= 0');
    expect(validateScrollShares({ verbatim: 101 })).toContain('verbatim share must be <= 100');
    expect(validateScrollShares({ reserved: null, compression: 50 })).toEqual([]);
  });

  it('maps nested scroll values to drafts and builds nested patches', () => {
    const values = {
      turn_grouping: 'full_round',
      party_turn_grouping: 'party_rows',
      lore: { tokens: 1200, percent: 25, transient_percent: 40, append_tokens: 0, append_percent: 10, allow_overage: false },
      connection: {
        budget: {
          mode: 'simple',
          preset: 'balanced',
          compression: 'balanced',
          rebuild_turns: 5,
          current_turn_tokens: 0,
          current_turn_percent: 5,
          recent_rounds: 4,
          shares: { reserved: 10, verbatim: 60, compression: 20 },
          ramp_min: 8192,
          ramp_max: 65536,
        },
        cache: { ttl_secs: 3600, death_secs: 86400, prompt_cache_key: 'auto', previous_response_id: 'auto' },
      },
    };
    const draft = scrollDraftFromValues(values);
    expect(validateScrollDraft(draft).errors).toEqual([]);
    expect(draft.lore_tokens).toBe('1200');
    expect(draft.budget_mode).toBe('simple');

    const advanced = { ...draft, budget_mode: 'advanced', share_reserved: '40', share_verbatim: '40', share_compression: '30' };
    expect(validateScrollDraft(advanced).errors.some((entry) => entry.field === 'shares')).toBe(true);
    expect(scrollSharesFromDraft(advanced)).toEqual({ reserved: 40, verbatim: 40, compression: 30 });

    const baseline = scrollDraftFromValues({ turn_grouping: 'full_round' });
    const changed = { ...baseline, turn_grouping: 'party_rows', lore_tokens: '1200', share_reserved: '15' };
    const patch = scrollPatchFromDraft(baseline, changed);
    expect(patch.turn_grouping).toBe('party_rows');
    expect(patch.lore).toEqual({ tokens: 1200 });
    expect(patch.connection).toEqual({ budget: { shares: { reserved: 15 } } });
  });
});

describe('guided override validation and form parsing', () => {
  it('validates guided template/schema text', () => {
    expect(validateGuidedOverrideDraft('', '')).toEqual({
      ok: true,
      errors: [],
      template: null,
      schema: null,
    });
    const ok = validateGuidedOverrideDraft('Write a greeting', '{"type":"object"}');
    expect(ok.ok).toBe(true);
    expect(ok.template).toBe('Write a greeting');
    expect(ok.schema).toBe('{"type":"object"}');

    const badJson = validateGuidedOverrideDraft('x', '{bad');
    expect(badJson.ok).toBe(false);
    expect(badJson.errors[0]).toContain('Schema');

    const arraySchema = validateGuidedOverrideDraft('', '[1,2]');
    expect(arraySchema.ok).toBe(false);
    expect(arraySchema.errors[0]).toContain('JSON object');
  });

  it('parses JSON objects and positive integers', () => {
    expect(parseJsonObjectText('{"a":1}')).toEqual({ ok: true, value: { a: 1 } });
    expect(parseJsonObjectText('[1]').ok).toBe(false);
    expect(parseJsonObjectText('').ok).toBe(false);
    expect(parseJsonObjectText('', true)).toEqual({ ok: true, value: {} });
    expect(parsePositiveInt('', 'Context size').ok).toBe(false);
    expect(parsePositiveInt('0', 'Context size').ok).toBe(false);
    expect(parsePositiveInt('-2', 'Context size').ok).toBe(false);
    expect(parsePositiveInt('1.5', 'Context size').ok).toBe(false);
    expect(parsePositiveInt('8192', 'Context size')).toEqual({ ok: true, value: 8192 });
    expect(parseOptionalNumber('', { integer: true, min: 0 })).toEqual({ ok: true, value: null });
    expect(parseOptionalNumber('abc').ok).toBe(false);
  });

  it('validates compression and queue drafts', () => {
    expect(validateCompressionDraft({})).toEqual([]);
    expect(validateCompressionDraft({ server_rate: null, keep_turns: null, min_chars: null })).toEqual([]);
    expect(validateCompressionDraft({ server_rate: 2 })).toContain('Server rate must be between 0 and 1');
    expect(validateCompressionDraft({ server_rate: 0.4, keep_turns: 8, min_chars: 80 })).toEqual([]);
    expect(validateCompressionDraft({ keep_turns: -1 })).toContain(
      'Keep turns must be zero or a positive whole number',
    );
    expect(validateCompressionDraft({ min_chars: 1.5 })).toContain(
      'Min chars must be zero or a positive whole number',
    );
    expect(
      validateQueueDraft({
        api_slots: 2,
        connection_slots: 1,
        max_global_jobs: 32,
        adaptive: { enabled: true, min_concurrency: 1, max_attempts: 5 },
      }),
    ).toEqual([]);
    expect(validateQueueDraft({ api_slots: 0 }).length).toBe(1);
    expect(validateQueueDraft({ adaptive: { min_concurrency: 0 } }).length).toBe(1);
  });
});

describe('backup, restore, and shared helpers', () => {
  it('formats restore state and download URLs', () => {
    expect(describeRestoreStatus(null)).toBe('No restore staged.');
    expect(describeRestoreStatus({ pending: false })).toBe('No restore staged.');
    const staged = describeRestoreStatus({
      pending: true,
      restore: { source: 'backup-1.zip', staged: 'restore.sqlite', created_at: 1700000000000 },
    });
    expect(staged).toContain('backup-1.zip');
    expect(staged).toContain('restore.sqlite');
    expect(staged).toContain('Restart');
    expect(restoreStageState(null)).toBe('none');
    expect(restoreStageState({ pending: false })).toBe('none');
    expect(restoreStageState({ pending: true, restore: { source: 'a', staged: 'b', created_at: 1 } })).toBe('staged');
    expect(sharedDownloadUrl('profile', 'my file.json')).toBe(
      '/shared-files/my%20file.json?root=profile',
    );
    expect(backupTimestampLabel({ created_at: 0 })).toBe('1970-01-01T00:00:00.000Z');
    expect(formatBytes(1024)).toBe('1.00 KiB');
    expect(formatBytes(1536)).toBe('1.50 KiB');
    expect(formatBytes(null)).toBe('n/a');
  });
});
