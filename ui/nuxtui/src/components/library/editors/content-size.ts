// What a card or character puts into the prompt, for the summary on top of its
// editor. It informs the author; the server alone decides what a prompt holds.
import { entryIsAlwaysActive, entryJoinSentence, entryNeverJoins, normalizeLoreSpec } from '@/composables/entry-form';
import type { EntryVariant, LoreSpecValue } from '@/composables/entry-form';
import { scopeAudience, scopeFitsStyle, scopeSummary } from '@/shared/instruction-scope';
import { displaysOf } from '@/shared/state-displays';
import type { CardData, InstructionSet, SheetData } from '@/contracts/wire.generated';
import { firstLine } from './editor-helpers';

export interface SizePart {
  key: string;
  label: string;
  /** Texts to count. */
  texts: string[];
  /** Editor tab that shows it. */
  tab: string;
}

/** One thing that is only sent when it is chosen or triggered. */
export interface OptionalItem {
  name: string;
  text: string;
  /** What brings it in. */
  when: string;
  /** For lore: what its trigger icon is drawn from. */
  lore?: { spec: LoreSpecValue; variant: EntryVariant };
}

export interface OptionalGroup {
  key: string;
  label: string;
  /** Editor tab that shows it. */
  tab: string;
  note?: string;
  items: OptionalItem[];
}

export interface ContentSizeParts {
  always: SizePart[];
  /** Scenarios of a card: a chat uses one, so the largest counts. */
  scenarios: { name: string; text: string }[];
  optional: OptionalGroup[];
  /** What works without taking tokens, in words: "3 regex rules". */
  free: string[];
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

interface JudgedEntry {
  key: string;
  spec: LoreSpecValue;
}

function splitEntries(entries: readonly EntryLike[], variant: EntryVariant = 'lorebook'): { always: JudgedEntry[]; other: JudgedEntry[] } {
  const judged = entries.map((entry) => ({ key: entry.key, spec: normalizeLoreSpec(entry.spec, variant) }));
  const always = judged.filter(({ spec }) => spec.enabled && entryIsAlwaysActive(spec));
  return { always, other: judged.filter((entry) => !always.includes(entry)) };
}

const contents = (entries: readonly JudgedEntry[]): string[] => entries.map((entry) => entry.spec.description);

function loreItem(entry: JudgedEntry, variant: EntryVariant = 'lorebook', off = false): OptionalItem {
  const sentence = entryJoinSentence(entry.spec);
  return {
    name: entry.key || 'Unnamed',
    text: entry.spec.description,
    when: off ? `Only with the lorebook switched on. ${sentence}` : sentence,
    lore: { spec: entry.spec, variant },
  };
}

/** Entries that can never join stand last. */
function loreItems(entries: readonly JudgedEntry[], off = false): OptionalItem[] {
  const idle = (entry: JudgedEntry): number => Number(entryNeverJoins(entry.spec));
  return [...entries].sort((a, b) => idle(a) - idle(b)).map((entry) => loreItem(entry, 'lorebook', off));
}

function instructionItems(sets: readonly InstructionSet[]): OptionalItem[] {
  return sets.map((set) => ({
    name: set.name || 'Unnamed',
    text: set.instructions,
    when: [set.required || set.default_toggle ? '' : 'When switched on in a chat', scopeSummary(set.scope) && `Scope: ${scopeSummary(set.scope)}`]
      .filter(Boolean)
      .join('. '),
  }));
}

const filled = (groups: OptionalGroup[]): OptionalGroup[] => groups.filter((group) => group.items.length > 0);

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
function tokenFree(data: Pick<CardData, 'regex' | 'extensions'>): string[] {
  const displays = (data.extensions ?? []).reduce(
    (sum, definition) => sum + (displaysOf(definition)?.length ?? 0),
    0,
  );
  const rules = ruleCount(data.regex);
  return [...(rules > 0 ? [plural(rules, 'regex rule')] : []), ...(displays > 0 ? [plural(displays, 'display')] : [])];
}

export function cardSizeParts(data: CardData): ContentSizeParts {
  const instructions = startingSets(data.instructions);
  const post = startingSets(data.post_instructions);
  const off = [...(data.instructions ?? []), ...(data.post_instructions ?? [])].filter(
    (set) => !instructions.includes(set) && !post.includes(set),
  );
  const lore = splitEntries(data.lorebook ?? []);
  // A card can start its chats without its lorebook.
  const bookOff = data.lorebook_default_off === true;
  const always = bookOff ? [] : lore.always;
  const scenarios = (data.scenarios ?? []).map((scenario) => ({
    name: scenario.name,
    text: [scenario.instruction, scenario.post_instruction].filter(Boolean).join('\n\n'),
  }));
  return {
    always: [
      part('instructions', 'Instructions', 'instructions', texts(instructions)),
      part('post', 'Post instructions', 'instructions', texts(post)),
      part('lore-always', `Lore on every turn (${always.length})`, 'lorebook', contents(always)),
    ].filter((item) => item.texts.length > 0),
    scenarios,
    optional: filled([
      { key: 'instructions', label: 'Instructions', tab: 'instructions', items: instructionItems(off) },
      {
        key: 'scenarios',
        label: 'Scenarios',
        tab: 'scenarios',
        note: 'A chat uses one. The largest is counted in the total for every message.',
        items: scenarios.map((scenario) => ({ ...scenario, when: 'Chosen when a chat starts' })),
      },
      {
        key: 'greetings',
        label: 'Greetings',
        tab: 'scenarios',
        items: (data.scenarios ?? []).flatMap((scenario) =>
          (scenario.greetings ?? []).map((text) => ({
            name: firstLine(text) || 'Empty',
            text,
            when: `Chosen when a chat starts with ${scenario.name || 'its scenario'}`,
          })),
        ),
      },
      {
        key: 'characters',
        label: 'Characters',
        tab: 'characters',
        items: (data.characters ?? []).map(({ name, data: sheet }) => ({
          name,
          text: [normalizeLoreSpec(sheet.description, 'character-block').description, sheet.appearance, sheet.personality]
            .filter((text) => text?.trim())
            .join('\n\n'),
          when: 'While the character is in a chat',
        })),
      },
      {
        key: 'lore',
        label: 'Lore entries',
        tab: 'lorebook',
        items: loreItems(bookOff ? [...lore.always, ...lore.other] : lore.other, bookOff),
      },
      {
        key: 'example',
        label: 'Example',
        tab: 'overview',
        items: data.example?.trim()
          ? [{ name: 'Example', text: data.example, when: 'From the start of a chat. Normally it leaves with the oldest turns.' }]
          : [],
      },
    ]),
    free: tokenFree(data),
  };
}

/** Texts of the summary for a character, in its editor and where it is only read. */
export const CHARACTER_SIZE_WHEN = 'with every message while this character is in a chat';
export const CHARACTER_SIZE_HELP =
  'Appearance and personality are sent with the description, and once more when the AI plays this character; appearance also for pictures. The example is sent only when the AI plays them. Entries of the lorebook are sent when something in the chat triggers them.';

const DESCRIPTION_PART = 'Description, appearance and personality';

export function sheetSizeParts(data: SheetData): ContentSizeParts {
  const split = splitEntries((data.entries ?? []).map((entry) => ({ key: entry.key, spec: entry.spec })));
  const description = splitEntries([{ key: DESCRIPTION_PART, spec: data.description }], 'character-block');
  const [always] = description.always;
  const [other] = description.other;
  // Appearance and personality join with the description, whatever its triggers.
  const joining = [data.appearance ?? '', data.personality ?? ''];
  const joined = (texts: string[]): string => texts.filter((text) => text.trim()).join('\n\n');
  const off = other !== undefined && entryNeverJoins(other.spec);
  const played = off ? joined([...joining, data.example ?? '']) : (data.example ?? '');
  const triggered = other && !off ? joined([other.spec.description, ...joining]) : '';
  const sets = [...(data.instructions ?? []), ...(data.post_instructions ?? [])];
  const unset = sets.filter((set) => !set.required && !set.default_toggle);
  return {
    always: [
      part('description', DESCRIPTION_PART, 'sheet', always ? [always.spec.description, ...joining] : []),
      part('entries-always', `Entries on every turn (${split.always.length})`, 'sheet', contents(split.always)),
      part('instructions', 'Instructions', 'instructions', texts(sets.filter((set) => !unset.includes(set)))),
    ].filter((item) => item.texts.length > 0),
    scenarios: [],
    optional: filled([
      {
        key: 'description',
        label: 'Description',
        tab: 'sheet',
        items: other && triggered ? [{ ...loreItem(other, 'character-block'), text: triggered }] : [],
      },
      { key: 'entries', label: 'Entries', tab: 'sheet', items: loreItems(split.other) },
      {
        key: 'voice',
        label: 'When the AI plays the character',
        tab: 'sheet',
        items: played.trim()
          ? [{ name: off ? 'Appearance, personality and example' : 'Example dialogue', text: played, when: 'Only in the replies of this character' }]
          : [],
      },
      { key: 'instructions', label: 'Instructions', tab: 'instructions', items: instructionItems(unset) },
    ]),
    free: tokenFree(data),
  };
}
