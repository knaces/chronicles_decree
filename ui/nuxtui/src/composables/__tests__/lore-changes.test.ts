import { describe, expect, it } from 'vitest';
import { normalizeLoreSpec } from '../entry-form';
import { applyPatch, changedFields, patchBetween, readLoreChanges } from '../lore-changes';

describe('changes of a chat to a lorebook entry', () => {
  const base = { description: 'A', priority: 5, match: { keyword: { list: ['reef'], mode: 'any' } }, note: 'x' };

  it.each([
    { to: { ...base, description: 'B' }, patch: { description: 'B' } },
    { to: { ...base, match: { keyword: { list: ['reef', 'sea'], mode: 'any' } } }, patch: { match: { keyword: { list: ['reef', 'sea'] } } } },
    { to: { description: 'A', priority: 5, match: base.match }, patch: { note: null } },
    { to: base, patch: {} },
  ])('hold only what differs: $patch', ({ to, patch }) => {
    expect(patchBetween(base, to)).toEqual(patch);
    expect(applyPatch(base, patch)).toEqual(to);
  });

  it('leave what a new version of the card says about the rest', () => {
    expect(applyPatch({ ...base, priority: 9, note: 'new' }, { description: 'Mine' })).toEqual({
      ...base,
      description: 'Mine',
      priority: 9,
      note: 'new',
    });
  });

  it('do not count defaults the source leaves out, nor the switch', () => {
    const source = { description: 'A' };
    const form = normalizeLoreSpec(source, 'lorebook', 'Reef');
    expect(changedFields('Reef', source, form)).toEqual({});
    expect(changedFields('Reef', source, { ...form, enabled: false, transient: true })).toEqual({ transient: true });
  });

  it('are read without what is malformed', () => {
    const good = { name: 'Reef', book: 'universe', base: {}, removed: true };
    expect(readLoreChanges({ 'card:Reef': good, a: null, b: 'x', c: { name: 'no base' } })).toEqual({ 'card:Reef': good });
    expect(readLoreChanges('x')).toEqual({});
  });
});
