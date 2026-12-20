import { describe, expect, it } from 'vitest';
import { profileFieldDefs } from '@/stores';
import {
  COMPRESSION_SETTING_SECTIONS,
  SCROLL_SETTING_SECTIONS,
  profileSectionGroups,
} from '../profile-form-helpers';

describe('scroll/compression form sections', () => {
  it('orders every scroll section with non-empty groups covering all scroll defs', () => {
    expect(SCROLL_SETTING_SECTIONS).toEqual([
      'Turn grouping',
      'Lore budget',
      'Connection budget',
      'Budget shares',
      'Prompt cache',
    ]);
    const groups = profileSectionGroups('scroll', SCROLL_SETTING_SECTIONS);
    expect(groups.map((group) => group.section)).toEqual([...SCROLL_SETTING_SECTIONS]);
    for (const group of groups) {
      expect(group.defs.length).toBeGreaterThan(0);
      expect(group.defs.every((def) => def.tab === 'scroll')).toBe(true);
    }
    expect(groups.flatMap((group) => group.defs.map((def) => def.path)).sort()).toEqual(
      profileFieldDefs('scroll')
        .map((def) => def.path)
        .sort(),
    );
  });

  it('orders every compression section with non-empty groups covering all compression defs', () => {
    expect(COMPRESSION_SETTING_SECTIONS).toEqual([
      'Compression defaults',
      'Server compression',
    ]);
    const groups = profileSectionGroups('compression', COMPRESSION_SETTING_SECTIONS);
    expect(groups.map((group) => group.section)).toEqual([...COMPRESSION_SETTING_SECTIONS]);
    for (const group of groups) {
      expect(group.defs.length).toBeGreaterThan(0);
      expect(group.defs.every((def) => def.tab === 'compression')).toBe(true);
    }
    expect(groups.flatMap((group) => group.defs.map((def) => def.path)).sort()).toEqual(
      profileFieldDefs('compression')
        .map((def) => def.path)
        .sort(),
    );
  });
});
