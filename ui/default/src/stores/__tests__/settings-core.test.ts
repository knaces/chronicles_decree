import { describe, expect, it } from 'vitest';
import type { Rule } from '../../contracts/wire.generated';
import {
  addRuleToSet,
  buildAccountUpdateRequest,
  buildProfileConfigPatch,
  buildRolesConfigPatch,
  buildSectionPatchRequest,
  buildSystemConfigPatchRequest,
  connectionRolesFromValues,
  duplicateRuleInSet,
  expectedRevisionOf,
  mergeRuleSets,
  normalizeRuleSet,
  provenanceByPath,
  removeRuleFromSet,
  restoreStatusFromStage,
  toRulePayload,
  toRuleSetPayload,
  updateRuleInSet,
} from '../settings-core';

function makeRule(id: string, overrides: Partial<Rule> = {}): Rule {
  return { id, name: id, find: 'a', replace: 'b', enabled: true, ...overrides };
}

describe('profile connection roles', () => {
  it('reads role keys from nested profile config values', () => {
    const roles = connectionRolesFromValues({
      chat: { connection_id: ' conn:0 ' },
      party: {
        role: {
          response_connection_id: ' conn:1 ',
          generation_connection_id: '',
        },
      },
      image: { connection_id: 'conn:2', text_connection_id: ' conn:3 ' },
      guided: {},
    });
    expect(roles).toEqual({
      'chat.connection_id': 'conn:0',
      'party.role.response_connection_id': 'conn:1',
      'party.role.generation_connection_id': null,
      'image.connection_id': 'conn:2',
      'image.text_connection_id': 'conn:3',
      'guided.connection_id': null,
    });
  });

  it('builds nested patch objects and clears with null', () => {
    expect(
      buildRolesConfigPatch({
        'chat.connection_id': 'conn:0',
        'party.role.response_connection_id': 'conn:1',
        'image.connection_id': null,
        'image.text_connection_id': 'conn:3',
      }),
    ).toEqual({
      chat: { connection_id: 'conn:0' },
      party: { role: { response_connection_id: 'conn:1' } },
      image: { connection_id: null, text_connection_id: 'conn:3' },
    });
    expect(buildRolesConfigPatch({ 'guided.connection_id': undefined })).toEqual({});
  });
});

describe('profile section patch mapping', () => {
  it('wraps a section patch under its real config key', () => {
    expect(
      buildSectionPatchRequest('image', { width: 2048, cfg: 7.5 }, undefined, 4),
    ).toEqual({
      expected_revision: 4,
      patch: { image: { width: 2048, cfg: 7.5 } },
    });
  });

  it('prefixes section-relative clear paths and keeps absolute ones', () => {
    expect(
      buildSectionPatchRequest('scroll', { turn_grouping: 'party_rows' }, ['lore.percent', 'scroll.lore.tokens'], 2),
    ).toEqual({
      expected_revision: 2,
      patch: { scroll: { turn_grouping: 'party_rows' } },
      clear: ['scroll.lore.percent', 'scroll.lore.tokens'],
    });
  });

  it('omits empty patch/clear and ignores injected expected_revision key', () => {
    expect(buildSectionPatchRequest('generation', {}, [], 1)).toEqual({ expected_revision: 1 });
    expect(
      buildSectionPatchRequest('generation', { expected_revision: 99, max_global_jobs: 4 }, undefined, 1),
    ).toEqual({ expected_revision: 1, patch: { generation: { max_global_jobs: 4 } } });
  });

  it('builds flat profile config patches for general config', () => {
    expect(
      buildProfileConfigPatch({ 'party.user_character_id': 'ch:1' }, ['guided.connection_id'], 3),
    ).toEqual({
      expected_revision: 3,
      patch: { 'party.user_character_id': 'ch:1' },
      clear: ['guided.connection_id'],
    });
    expect(buildProfileConfigPatch({}, undefined, 3)).toEqual({ expected_revision: 3 });
  });

  it('maps defaults provenance list by path', () => {
    const entry = {
      leaf_hash: 'h',
      path: 'image.width',
      source_version: '4',
      status: 'seeded',
      unit: 'image',
      updated_at: 10,
    };
    expect(provenanceByPath([entry, { ...entry, path: '' }])).toEqual({ 'image.width': entry });
  });
});

describe('profile regex rule-set editing', () => {
  it('normalizes sets and adds stable synthetic ids when missing', () => {
    const normalized = normalizeRuleSet({
      request: [{ name: 'r', find: 'x', replace: '' }],
      response: [{ id: 'keep', name: 's', find: 'y', replace: 'z' }],
    });
    expect(normalized.request[0]?.id).toBe('legacy:request:0');
    expect(normalized.request[0]?.name).toBe('r');
    expect(normalized.response[0]?.id).toBe('keep');
    expect(normalizeRuleSet(null)).toEqual({ request: [], response: [] });
  });

  it('builds strict payloads keeping only server rule fields', () => {
    const rule = {
      ...makeRule('r1', { note: 'n', targets: ['to_user_response'], older_than: null }),
      pattern: 'legacy-only',
    } as unknown as Rule;
    const payload = toRulePayload(rule);
    expect(payload).toEqual({
      id: 'r1',
      name: 'r1',
      find: 'a',
      replace: 'b',
      enabled: true,
      note: 'n',
      targets: ['to_user_response'],
      older_than: null,
    });
    expect('pattern' in payload).toBe(false);
    const setPayload = toRuleSetPayload({
      request: [makeRule('r1')],
      response: [],
    });
    expect(setPayload.request?.[0]?.id).toBe('r1');
    expect(setPayload.response).toEqual([]);
  });

  it('adds, updates, removes, and duplicates rules locally', () => {
    let set = normalizeRuleSet({ request: [makeRule('a'), makeRule('b')], response: [] });
    set = addRuleToSet(set, 'request', makeRule('c'));
    expect(set.request.map((rule) => rule.id)).toEqual(['a', 'b', 'c']);
    set = updateRuleInSet(set, 'request', 'b', { replace: 'X' });
    expect(set.request.find((rule) => rule.id === 'b')?.replace).toBe('X');
    set = removeRuleFromSet(set, 'request', 'a');
    expect(set.request.map((rule) => rule.id)).toEqual(['b', 'c']);

    const duplicated = duplicateRuleInSet(set, 'request', 'b', 'b2');
    expect(duplicated?.request.map((rule) => rule.id)).toEqual(['b', 'b2', 'c']);
    expect(duplicated?.request[1]?.name).toBe('b copy');
    expect(duplicateRuleInSet(set, 'request', 'missing', 'x')).toBeNull();
  });

  it('merges incoming rule sets, generating ids on collision or absence', () => {
    const current = { request: [makeRule('a')], response: [makeRule('r')] };
    const incoming = normalizeRuleSet({
      request: [makeRule('a'), makeRule('b')],
      response: [{ name: 'no-id', find: 'q', replace: 'w' }],
    });
    let seq = 0;
    const merged = mergeRuleSets(current, incoming, () => `new:${++seq}`);
    expect(merged.request.map((rule) => rule.id)).toEqual(['a', 'new:1', 'b']);
    expect(merged.response.map((rule) => rule.id)).toEqual(['r', 'new:2']);
    // Current set is not mutated.
    expect(current.request).toHaveLength(1);
  });
});

describe('account / backup request mapping', () => {
  it('defaults expected_revision from loaded revision unless explicit', () => {
    expect(expectedRevisionOf({ revision: 3 }, undefined)).toBe(3);
    expect(expectedRevisionOf({ revision: 3 }, 9)).toBe(9);
    expect(expectedRevisionOf(null, undefined)).toBe(0);
  });

  it('builds strict admin account update bodies', () => {
    expect(buildAccountUpdateRequest({ active: false }, 4)).toEqual({
      expected_revision: 4,
      active: false,
    });
    expect(
      buildAccountUpdateRequest(
        { username: 'neo', is_admin: true, password: 'secret', expected_revision: 7 },
        4,
      ),
    ).toEqual({
      expected_revision: 7,
      username: 'neo',
      is_admin: true,
      password: 'secret',
    });
    expect(buildAccountUpdateRequest({}, 2)).toEqual({ expected_revision: 2 });
    expect(buildAccountUpdateRequest({ clear_password: true }, 3)).toEqual({
      expected_revision: 3,
      clear_password: true,
    });
  });

  it('builds strict system-config patch bodies without removed auth mode fields', () => {
    expect(
      buildSystemConfigPatchRequest(
        {
          patch: { server: { listen: '127.0.0.1:9090' } },
          clear: ['http.max_body_bytes'],
        },
        4,
      ),
    ).toEqual({
      expected_revision: 4,
      patch: { server: { listen: '127.0.0.1:9090' } },
      clear: ['http.max_body_bytes'],
    });
    expect(buildSystemConfigPatchRequest({}, 2)).toEqual({ expected_revision: 2 });
    expect(buildSystemConfigPatchRequest({ patch: {} }, 3)).toEqual({ expected_revision: 3 });
  });

  it('maps staged restore response into pending status shape', () => {
    const pending = { created_at: 5, source: 'bk:1', staged: 'restore-bk:1' };
    expect(
      restoreStatusFromStage({
        pending,
        restart_required: true,
      }),
    ).toEqual({ pending: true, restore: pending });
  });
});
