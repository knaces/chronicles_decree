// What a card or character puts into the prompt, for the summary on top of its
// editor. It informs the author; the server alone decides what a prompt holds.
import { entryComesAndGoes, normalizeLoreSpec } from '@/composables/entry-form';
import type { LoreSpecValue } from '@/composables/entry-form';
import { scopeAudience, scopeFitsStyle } from '@/shared/instruction-scope';
import { displaysOf } from '@/shared/state-displays';
import type { CardData, InstructionSet, SheetData } from '@/contracts/wire.generated';

export interface SizePart {
  key: string;
  label: string;
  /** Texts to count; none for things that never take tokens. */
  texts: string[];
  /** Editor tab that shows it. */
  tab: string;
}

export interface ContentSizeParts {
  always: SizePart[];
  /** Scenarios of a card: a chat uses one, so the largest counts. */
  scenarios: { name: string; text: string }[];
  chosen: SizePart[];
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Sets a new chat starts with that the narrator gets. */
function startingSets(sets: InstructionSet[] | undefined): InstructionSet[] {
  return (sets ?? []).filter(
    (set) =>
      (set.required || set.default_toggle) &&
      !scopeAudience(set.scope).startsWith('party') &&
      scopeFitsStyle(set.scope, 'story'),
  );
}

function texts(sets: InstructionSet[]): string[] {
  return sets.map((set) => set.instructions);
}

interface EntryLike {
  key: string;
  spec: unknown;
}

/** Like the server: nothing that could miss, and no cooldown that keeps it out. */
function alwaysActive(spec: LoreSpecValue): boolean {
  return (
    spec.match.keyword.list.length === 0 &&
    !spec.on_turn_count &&
    spec.probability === undefined &&
    !(spec.cooldown && entryComesAndGoes(spec))
  );
}

function splitEntries(entries: readonly EntryLike[]): { always: string[]; other: string[]; off: number } {
  const out = { always: [] as string[], other: [] as string[], off: 0 };
  for (const entry of entries) {
    const spec = normalizeLoreSpec(entry.spec, 'lorebook', entry.key);
    if (!spec.enabled) out.off += 1;
    else (alwaysActive(spec) ? out.always : out.other).push(spec.description);
  }
  return out;
}

function part(key: string, label: string, tab: string, list: string[] = []): SizePart {
  return { key, label, tab, texts: list.filter((text) => text.trim()) };
}

/** Rules live in lists by the moment they run. */
function ruleCount(regex: unknown): number {
  if (typeof regex !== 'object' || regex === null) return 0;
  return Object.values(regex).reduce<number>(
    (sum, list) => sum + (Array.isArray(list) ? list.length : 0),
    0,
  );
}

/** Rules and displays, which take no tokens. */
function behaviorParts(data: Pick<CardData, 'regex' | 'extensions'>): SizePart[] {
  const displays = (data.extensions ?? []).reduce(
    (sum, definition) => sum + (displaysOf(definition)?.length ?? 0),
    0,
  );
  const rules = ruleCount(data.regex);
  return [
    ...(rules > 0 ? [part('regex', plural(rules, 'regex rule'), 'regex')] : []),
    ...(displays > 0 ? [part('displays', plural(displays, 'display'), 'storage')] : []),
  ];
}

export function cardSizeParts(data: CardData): ContentSizeParts {
  const instructions = startingSets(data.instructions);
  const post = startingSets(data.post_instructions);
  const off = [...(data.instructions ?? []), ...(data.post_instructions ?? [])].filter(
    (set) => !instructions.includes(set) && !post.includes(set),
  );
  const entries = data.lorebook ?? [];
  const lore = splitEntries(entries);
  // A card can start its chats without its lorebook.
  const always = data.lorebook_default_off ? [] : lore.always;
  const other = data.lorebook_default_off ? [...lore.always, ...lore.other] : lore.other;
  const scenarios = data.scenarios ?? [];
  const greetings = scenarios.reduce((sum, scenario) => sum + (scenario.greetings?.length ?? 0), 0);
  const characters = data.characters ?? [];
  const chosen: SizePart[] = [];
  const add = (count: number, item: () => SizePart): void => {
    if (count > 0) chosen.push(item());
  };
  add(off.length, () =>
    part('instructions-off', `${plural(off.length, 'instruction')} not on by default`, 'instructions', texts(off)),
  );
  add(scenarios.length, () => part('scenarios', plural(scenarios.length, 'scenario'), 'scenarios'));
  add(greetings, () => part('greetings', plural(greetings, 'greeting'), 'scenarios'));
  add(characters.length, () =>
    part('characters', plural(characters.length, 'character'), 'characters'),
  );
  add(other.length, () =>
    part('lore', plural(other.length, 'lore entry', 'lore entries'), 'lorebook', other),
  );
  add(lore.off, () =>
    part('lore-off', `${plural(lore.off, 'lore entry', 'lore entries')} switched off`, 'lorebook'),
  );
  chosen.push(...behaviorParts(data));
  return {
    always: [
      part('instructions', 'Instructions', 'instructions', texts(instructions)),
      part('post', 'Post instructions', 'instructions', texts(post)),
      part('example', 'Example', 'overview', [data.example ?? '']),
      part('lore-always', `Always active lore (${always.length})`, 'lorebook', always),
    ].filter((item) => item.texts.length > 0),
    scenarios: scenarios.map((scenario) => ({
      name: scenario.name,
      text: [scenario.instruction, scenario.post_instruction].filter(Boolean).join('\n\n'),
    })),
    chosen,
  };
}

/** Texts of the summary for a character, in its editor and where it is only read. */
export const CHARACTER_SIZE_WHEN = 'with every message while this character is in a chat';
export const CHARACTER_SIZE_HELP =
  'Appearance and personality are sent with the description, and once more when the AI plays this character; appearance also for pictures. The example is sent only when the AI plays them. Notes and other entries are sent when something in the chat triggers them.';

const DESCRIPTION_PART = 'Description, appearance and personality';

export function sheetSizeParts(data: SheetData): ContentSizeParts {
  const entries = (data.entries ?? []).map((entry) => ({ key: entry.key, spec: entry.spec }));
  const split = splitEntries(entries);
  const description = splitEntries([{ key: 'description', spec: data.description }]);
  // Appearance and personality join with the description, whatever its triggers.
  const joining = [data.appearance ?? '', data.personality ?? ''];
  const played = description.off ? [...joining, data.example ?? ''] : [data.example ?? ''];
  const notes = splitEntries([{ key: 'notes', spec: data.notes }]);
  const sets = [...(data.instructions ?? []), ...(data.post_instructions ?? [])];
  const off = sets.filter((set) => !set.required && !set.default_toggle);
  const chosen: SizePart[] = [
    part('notes', 'Reminders', 'sheet', [...notes.always, ...notes.other]),
    part('description-triggered', DESCRIPTION_PART, 'sheet', description.other.length ? [...description.other, ...joining] : []),
    part('entries', plural(split.other.length, 'entry', 'entries'), 'sheet', split.other),
    part('voice', description.off ? 'Appearance, personality and example' : 'Example dialogue', 'sheet', played),
    part('instructions-off', `${plural(off.length, 'instruction')} not on by default`, 'instructions', texts(off)),
  ];
  return {
    always: [
      part('description', DESCRIPTION_PART, 'sheet', description.always.length ? [...description.always, ...joining] : []),
      part('entries-always', `Always active entries (${split.always.length})`, 'sheet', split.always),
      part('instructions', 'Instructions', 'instructions', texts(sets.filter((set) => !off.includes(set)))),
    ].filter((item) => item.texts.length > 0),
    scenarios: [],
    chosen: [...chosen.filter((item) => item.texts.length > 0), ...behaviorParts(data)],
  };
}
