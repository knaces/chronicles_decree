import type { Book, PromptbookEntry, Sheet } from '@/contracts/wire.generated';
import {
  PROFILE_FIELD_DEFS,
  ROLE_DEFAULT_DEFS,
  profileFieldDefs,
} from '@/stores';
import type { ProfileFieldDef, ProfileFormTab, RoleDefaultSource } from '@/stores';

// Profile config-form domain helpers shared by the Defaults/Global Queue/
// Images/Scroll/Compression forms: role picker sentinels/source labels,
// section grouping, and entity option labels. Feature-neutral list option and
// draft-JSON helpers live in `components/config-form/config-form-helpers.ts`.
// No Vue or sync imports.

export const ROLE_INHERIT_VALUE = '__inherit__';
export const PARTY_USER_INHERIT_VALUE = '__none__';

export const PARTY_PAIR_PATHS: readonly string[] = ROLE_DEFAULT_DEFS.filter(
  (def) => def.pairGroup === 'party',
).map((def) => def.key);

export const GUIDED_OVERRIDE_KINDS = [
  'universe',
  'scenario',
  'greeting',
  'character',
] as const;
export type GuidedOverrideKind = (typeof GUIDED_OVERRIDE_KINDS)[number];

export const GUIDED_OVERRIDE_LABELS: Record<GuidedOverrideKind, string> = {
  universe: 'Universe',
  scenario: 'Scenario',
  greeting: 'Greeting',
  character: 'Character',
};

export const QUEUE_SETTING_SECTIONS = [
  'Generation capacity',
  'Adaptive concurrency',
] as const;

export const IMAGE_SETTING_SECTIONS = ['Image defaults', 'Image prompt'] as const;

export const SCROLL_SETTING_SECTIONS = [
  'Turn grouping',
  'Lore budget',
  'Connection budget',
  'Budget shares',
  'Prompt cache',
] as const;

export const COMPRESSION_SETTING_SECTIONS = [
  'Engines',
  'Compression defaults',
  'Server compression',
] as const;

export const DEFAULTS_PROMPT_SECTIONS = [
  'Scene prompt',
  'Universe prompt',
  'Party prompt',
] as const;

const PROFILE_FIELD_BY_PATH = new Map<string, ProfileFieldDef>();
for (const def of PROFILE_FIELD_DEFS) {
  PROFILE_FIELD_BY_PATH.set(def.path, def);
}

/** Look up one owned profile field definition by dotted path. */
export function profileFieldDef(path: string): ProfileFieldDef | undefined {
  return PROFILE_FIELD_BY_PATH.get(path);
}

/** Owned field definitions for one tab grouped by display sections in order. */
export function profileSectionGroups(
  tab: ProfileFormTab,
  sections: readonly string[],
): Array<{ section: string; defs: ProfileFieldDef[] }> {
  const defs = profileFieldDefs(tab);
  return sections.map((section) => ({
    section,
    defs: defs.filter((def) => def.section === section),
  }));
}

/** Human source label for a resolved role default. */
export function roleSourceLabel(source: RoleDefaultSource): string {
  if (source === 'stored') return 'Stored override';
  if (source === 'default') return 'Shipped default';
  return 'Not set';
}

export function promptbookOptionLabel(
  entry: Pick<PromptbookEntry, 'id' | 'name' | 'display_name'>,
): string {
  const display = typeof entry.display_name === 'string' ? entry.display_name.trim() : '';
  const name = typeof entry.name === 'string' ? entry.name.trim() : '';
  return display || name || entry.id;
}

export function lorebookOptionLabel(book: Pick<Book, 'id' | 'name' | 'display_name'>): string {
  const display = typeof book.display_name === 'string' ? book.display_name.trim() : '';
  const name = typeof book.name === 'string' ? book.name.trim() : '';
  return display || name || book.id;
}

export function characterOptionLabel(sheet: Pick<Sheet, 'id' | 'name' | 'display_name'>): string {
  const display = typeof sheet.display_name === 'string' ? sheet.display_name.trim() : '';
  const name = typeof sheet.name === 'string' ? sheet.name.trim() : '';
  return display || name || sheet.id;
}
