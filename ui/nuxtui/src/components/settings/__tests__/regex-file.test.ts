import { describe, expect, it } from 'vitest';
import type { Rule } from '@/contracts/wire.generated';
import { emptyRuleSet } from '../regex-core';
import { parseRegexFile, planRegexImport, regexFile, regexImportSummary } from '../regex-file';

const rule = (id: string, extra: Partial<Rule> = {}): Rule =>
  ({ id, name: id, find: 'x', replace: 'y', targets: ['to_user_response'], ...extra }) as Rule;
const set = (response: Rule[], request: Rule[] = []) => ({ ...emptyRuleSet(), request, response });
const read = (value: unknown) => parseRegexFile(JSON.stringify(value));

describe('regex rules as a file', () => {
  it('comes back as it left, on another profile too', () => {
    const mine = set([rule('hp', { command: '/set hp $1', capture_once: true })], [rule('old', { targets: ['user_message'], history: true, older_than: 3 })]);
    const file = read(regexFile(mine));
    expect(file.error).toBeNull();
    expect(planRegexImport(emptyRuleSet(), file.rules!).rules).toEqual(mine);
    const again = planRegexImport(mine, file.rules!);
    expect(again.rules).toEqual(mine);
    expect(regexImportSummary(again)).toBe('2 already here');
  });

  it('puts a changed rule in the place of its older self and new ones at the end', () => {
    const plan = planRegexImport(set([rule('a'), rule('b')]), set([rule('new'), rule('a', { find: 'z' })]));
    expect(plan.rules.response.map(({ id, find }) => [id, find])).toEqual([['a', 'z'], ['b', 'x'], ['new', 'x']]);
    expect(plan.replaced).toEqual(['a']);
    expect(regexImportSummary(plan)).toBe('1 rule added, 1 replaced');
  });

  it('gives a rule without an id one of its own, so it replaces nothing', () => {
    const mine = set([rule('legacy:response:0')]);
    const file = read(regexFile(mine)).rules!;
    expect(file.response[0]).not.toHaveProperty('id');
    const plan = planRegexImport(mine, file);
    expect(plan.added).toBe(1);
    expect(plan.rules.response[1]!.id).toMatch(/^rule-/);
  });

  it('fits the scope to the owner: a character needs it, a profile and a universe refuse it', () => {
    const file = set([rule('all'), rule('own', { targets: ['to_party_response'] }), rule('wide', { targets: ['to_party_response'], scope: 'general' })]);
    expect(planRegexImport(emptyRuleSet(), file, true).rules.response.map((one) => one.scope)).toEqual(['general', undefined, 'general']);
    expect(planRegexImport(emptyRuleSet(), file).rules.response.some((one) => 'scope' in one)).toBe(false);
  });

  it('says why a file cannot be used', () => {
    expect(parseRegexFile('{').error).toContain('not valid JSON');
    expect(read({ format: 'chronicles-decree', version: 1, kind: 'universe', items: [] }).error).toContain('no regex rules');
    expect(read({ format: 'chronicles-decree', version: 2, kind: 'regex', items: [] }).error).toContain('another version');
    expect(read({ format: 'chronicles-decree', version: 1, kind: 'regex', items: [{ response: 'x' }] }).error).toContain('cannot be read');
    expect(read(regexFile(emptyRuleSet())).error).toContain('no rules');
  });
});
