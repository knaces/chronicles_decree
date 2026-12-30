// The instructions and promptbook entries of a chat, once for both places that
// show them: the Prompts panel to switch, Chat settings to read and to choose
// the promptbook entries. Every change saves at once and reaches the prompt
// with the next message.
import { computed, onMounted, watch } from 'vue';
import {
  instructionInitial,
  normalizeRefArray,
  parseBooleanMapInput,
  withToggle,
} from '@/components/settings/chat-settings-helpers';
import { useChatCard } from '@/composables/chat-card';
import { ownedId, useChatCharacters } from '@/composables/chat-characters';
import { useChatSettingSaver } from '@/composables/chat-switches';
import { promptbookOptionLabel } from '@/composables/profile-form-helpers';
import { placeBefore } from '@/composables/use-drag-order';
import type { InstructionSet } from '@/contracts/wire.generated';
import { creatorsNotes, entityDisplayName } from '@/shared/entities';
import { scopeFitsStyle, scopeSummary } from '@/shared/instruction-scope';
import { isPartyChat } from '@/shared/party-run';
import { scenarioLabel, useChatStore, useCollectionsStore, useSettingsStore } from '@/stores';
import { getByPath, jsonEqual } from '@/stores/helpers';

export type PromptSetting = 'toggles.instructions' | 'toggles.promptbook';
const REFS = 'promptbook.refs';

export interface PromptRow {
  setting: PromptSetting;
  /** What the switch, or the list of entries, names it by. */
  key: string;
  name: string;
  text: string;
  /** Always part of the prompt: no switch. */
  required: boolean;
  /** On unless this chat says otherwise. */
  initial: boolean;
  /** The card or the promptbook. */
  source: string;
  place: string;
  /** Who gets it; empty for everyone. */
  audience: string;
  /** What its author wrote about it. */
  note: string;
  /** A promptbook entry that was deleted; it can only be taken out. */
  gone?: boolean;
}

const PLACE = { first: 'Start of the prompt', last: 'After the messages' } as const;

export function useChatPrompts(chatId: () => string) {
  const chat = useChatStore();
  const collections = useCollectionsStore();
  const settings = useSettingsStore();
  const { saving, store, storeNext } = useChatSettingSaver();
  const { values, universeId, card } = useChatCard(chatId);
  const characters = useChatCharacters(chatId);

  onMounted(() => {
    void collections.ensureLoaded('promptbook');
    void settings.ensureLoaded();
  });
  watch(
    universeId,
    (id) => {
      if (id) void collections.ensureLoaded('universes');
    },
    { immediate: true },
  );

  const instructions = computed<PromptRow[]>(() => {
    const style = isPartyChat(values.value) ? 'party' : 'story';
    const rows = (
      data: { instructions?: InstructionSet[]; post_instructions?: InstructionSet[] } | undefined,
      source: string,
      name: (set: InstructionSet) => { key: string; name: string },
    ): PromptRow[] =>
      ([['first', data?.instructions], ['last', data?.post_instructions]] as const).flatMap(([place, sets]) =>
        (sets ?? []).filter((set) => scopeFitsStyle(set.scope, style)).map((set) => ({
          setting: 'toggles.instructions' as const,
          ...name(set),
          text: set.instructions,
          required: set.required === true,
          initial: instructionInitial(set),
          source,
          place: PLACE[place],
          audience: scopeSummary(set.scope),
          note: set.note?.trim() ?? '',
        })));
    return [
      ...(card.value
        ? rows(card.value.data, entityDisplayName(card.value), (set) => ({ key: set.name, name: scenarioLabel(set.name) }))
        : []),
      ...characters.value.flatMap(({ id, name, data }) =>
        rows(data, name, (set) => ({ key: ownedId(id, set.name), name: `${name}: ${set.name}` }))),
    ];
  });

  const refs = computed(() => normalizeRefArray(values.value[REFS]) ?? []);
  const entryOf = (ref: string) =>
    collections.promptbookEntries.find(({ id }) => id === ref) ??
    collections.promptbookEntries.find(({ name }) => name === ref);
  const entries = computed<PromptRow[]>(() =>
    refs.value.flatMap((ref) => {
      const entry = entryOf(ref);
      if (!entry && !collections.loaded.promptbook) return [];
      return [{
        setting: 'toggles.promptbook' as const,
        key: ref,
        name: entry ? promptbookOptionLabel(entry) : `Deleted entry (${ref})`,
        text: entry?.text ?? '',
        required: false,
        initial: true,
        source: 'Promptbook',
        place: entry?.placement === 'post' ? PLACE.last : PLACE.first,
        audience: scopeSummary(entry?.scope),
        note: creatorsNotes(entry),
        ...(!entry && { gone: true }),
      }];
    }),
  );
  /** The promptbook entries this chat does not have. */
  const unused = computed(() => {
    const used = new Set(refs.value.map((ref) => entryOf(ref)?.id));
    return collections.promptbookEntries
      .filter(({ id }) => !used.has(id))
      .map((entry) => ({ value: entry.id, label: promptbookOptionLabel(entry), description: creatorsNotes(entry) }));
  });

  /** Under which name the map holds a switch: an entry's id or, set by hand, its name. */
  function switchKey(row: PromptRow): string {
    const entry = row.setting === 'toggles.promptbook' ? entryOf(row.key) : undefined;
    if (!entry) return row.key;
    const map = parseBooleanMapInput(values.value[row.setting]) ?? {};
    return !(entry.id in map) && entry.name in map ? entry.name : entry.id;
  }
  function isOn(row: PromptRow): boolean {
    return row.required || (parseBooleanMapInput(values.value[row.setting])?.[switchKey(row)] ?? row.initial);
  }
  /** Not as the card says, or not as the entry came. */
  const isChanged = (row: PromptRow): boolean => isOn(row) !== (row.required || row.initial);
  const isSaving = (row: PromptRow): boolean => saving.value === `${row.setting}:${row.key}`;
  const canChange = computed(() => chat.settings !== null && saving.value === '');

  function set(row: PromptRow, on: boolean): void {
    void store(
      { [row.setting]: withToggle(values.value[row.setting], switchKey(row), on, row.initial) },
      `${row.setting}:${row.key}`,
      `${row.name} could not be switched`,
    );
  }

  /** What new chats get now. Without the profile nothing is known to differ. */
  const defaultRefs = computed(() =>
    settings.loaded ? normalizeRefArray(getByPath(settings.effectiveValues, 'prompting.promptbook')) ?? [] : null,
  );
  const entriesDiffer = computed(() =>
    (defaultRefs.value !== null && !jsonEqual(refs.value, defaultRefs.value)) || entries.value.some(isChanged),
  );
  const instructionsDiffer = computed(() => instructions.value.some(isChanged));

  function place(ref: string, beforeRef: string | null): Promise<boolean> {
    return store({ [REFS]: placeBefore(refs.value, ref, beforeRef) }, `order:${ref}`, 'The order could not be saved');
  }
  /** From a menu that stays open: several picked quickly are all added. */
  function add(id: string | undefined): void {
    if (id) void storeNext(() => ({ [REFS]: [...new Set([...refs.value, id])] }), `add:${id}`, 'The entry could not be added');
  }
  /** An entry that comes back later is on again. */
  function takeOut(row: PromptRow): void {
    void store(
      {
        [REFS]: refs.value.filter((ref) => ref !== row.key),
        ...(isOn(row) ? {} : { [row.setting]: withToggle(values.value[row.setting], switchKey(row), true, true) }),
      },
      `remove:${row.key}`,
      `${row.name} could not be removed`,
    );
  }
  /** Back to what a new chat gets; the server fills in a cleared list. */
  function resetEntries(): void {
    void store({ [REFS]: null, 'toggles.promptbook': null }, 'reset:entries', 'The entries could not be reset');
  }
  function resetInstructions(): void {
    void store({ 'toggles.instructions': null }, 'reset:instructions', 'The instructions could not be reset');
  }

  return {
    instructions, entries, unused, saving, canChange, instructionsDiffer, entriesDiffer,
    isOn, isChanged, isSaving, set, place, add, takeOut, resetEntries, resetInstructions,
  };
}
