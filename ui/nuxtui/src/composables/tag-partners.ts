// Which rules read a tag, and which texts ask the AI for one: the two sides that
// `shared/reply-tags.ts` compares. Read only; nothing is stored about a pair.
import { computed, inject, onMounted, type InjectionKey } from 'vue';
import { cardRuleSet } from '@/components/settings/regex-core';
import { ownedId, useChatCharacters } from '@/composables/chat-characters';
import { useChatCard } from '@/composables/chat-card';
import type { Rule } from '@/contracts/wire.generated';
import { entityDisplayName } from '@/shared/entities';
import { askedTags, readTags } from '@/shared/reply-tags';
import { useCollectionsStore, useLibraryStore, useSettingsStore } from '@/stores';
import { getByPath } from '@/stores/helpers';

export interface TagReader {
  name: string;
  /** Whose rule it is when not the user's own. */
  owner: string;
  on: boolean;
  tags: string[];
  /** Where the user's own rule is edited. */
  path?: string;
}

export interface TagAsker {
  name: string;
  /** The promptbook and whether new chats have it, or the name of the lorebook or card. */
  where: string;
  tags: string[];
  /** Where it is edited; none for the card that is open. */
  path?: string;
}

/** The card whose rules are open, as it is in the editor; `id` when it is in the library. */
export interface OpenCard {
  id?: string;
  data: Record<string, unknown>;
}
export const OPEN_CARD: InjectionKey<() => OpenCard> = Symbol('open-card');

/** The response rules that can read a reply: the user's own, those of `cardRegex`, and with a chat those of its cards. */
export function useTagReaders(source: { chatId: () => string; cardRegex: () => unknown }) {
  const settings = useSettingsStore();
  const collections = useCollectionsStore();
  const { values, universeId, card, cardName } = useChatCard(source.chatId);
  const characters = useChatCharacters(source.chatId);
  onMounted(() => {
    void settings.ensureRegexLoaded();
    if (universeId.value) void collections.ensureLoaded('universes');
  });

  const readers = computed<TagReader[]>(() => {
    const disabled = Array.isArray(values.value['regex.disabled']) ? values.value['regex.disabled'] : [];
    const from = (rules: readonly Rule[] | undefined, owner: string, idOf = (id: string) => id): TagReader[] =>
      (rules ?? []).map((rule) => ({
        name: rule.name?.trim() || rule.id || 'without a name',
        owner,
        on: rule.enabled !== false && !(rule.id && disabled.includes(idOf(rule.id))),
        tags: readTags(rule),
        ...(!owner && rule.id ? { path: `/settings/regex?rule=${encodeURIComponent(rule.id)}` } : {}),
      }));
    return [
      ...from(cardRuleSet(source.cardRegex())?.response, 'this card'),
      ...from(cardRuleSet(card.value?.data?.regex)?.response, cardName.value),
      ...characters.value.flatMap(({ id, name, data }) =>
        from(cardRuleSet(data.regex)?.response, name, (rule) => ownedId(id, rule))),
      ...from(settings.profileRegex?.rules.response, ''),
    ];
  });
  /** False while the user's own rules are not read, when nothing can be called missing. */
  const known = computed(() => settings.profileRegex !== null);
  return { readers, known };
}

/** What of a universe or a character can ask for a tag. */
type CardTexts =
  | {
      instructions?: { name: string; instructions: string }[] | null;
      post_instructions?: { name: string; instructions: string }[] | null;
      lorebook?: { key: string; spec?: unknown }[] | null;
      entries?: { key: string; spec?: unknown }[] | null;
    }
  | undefined;

const COT_PATH = 'prompting.scene.cot_instruction';

/** Every text of the library, the settings and the open card that asks for one of `tags`. */
export function useTagAskers(tags: () => readonly string[]) {
  const settings = useSettingsStore();
  const collections = useCollectionsStore();
  const library = useLibraryStore();
  const openCard = inject(OPEN_CARD, null);
  onMounted(async () => {
    if (tags().length === 0) return;
    void settings.ensureLoaded();
    void collections.ensureLoaded('promptbook');
    void collections.ensureLoaded('universes');
    void collections.ensureLoaded('characters');
    await collections.ensureLoaded('lorebooks');
    for (const book of collections.lorebooks) void library.loadLorebookEntries(book.id);
  });

  return computed<TagAsker[]>(() => {
    const wanted = tags();
    if (wanted.length === 0) return [];
    const asker = (name: string, where: string, path: string | undefined, text: unknown): TagAsker[] => {
      const found = typeof text === 'string' ? askedTags(text).filter((tag) => wanted.includes(tag)) : [];
      return found.length > 0 ? [{ name, where, ...(path && { path }), tags: found }] : [];
    };
    const describes = (spec: unknown): unknown => (spec as { description?: unknown } | undefined)?.description;
    const open = openCard?.();
    const stored = (kind: 'universes' | 'characters') =>
      collections[kind]
        .filter(({ id }) => id !== open?.id)
        .map((card) => ({ data: card.data as CardTexts, where: entityDisplayName(card), to: `/library/${kind}/${encodeURIComponent(card.id)}` }));
    const cards = [
      ...(open ? [{ data: open.data as CardTexts, where: 'this card', to: undefined }] : []),
      ...stored('universes'),
      ...stored('characters'),
    ];
    const attached = getByPath(settings.effectiveValues, 'prompting.promptbook');
    const inNewChats = (id: string): boolean => Array.isArray(attached) && attached.includes(id);
    return [
      ...asker('COT instruction', 'while COT is on', `/settings/prompts?field=${COT_PATH}`, getByPath(settings.effectiveValues, COT_PATH)),
      ...collections.promptbookEntries.flatMap((entry) =>
        asker(
          entityDisplayName(entry),
          `promptbook, ${inNewChats(entry.id) ? 'in' : 'not in'} new chats`,
          `/library/promptbook/${encodeURIComponent(entry.id)}`,
          entry.text,
        )),
      ...collections.lorebooks.flatMap((book) =>
        library.entriesForBook(book.id).flatMap((entry) =>
          asker(entry.key, entityDisplayName(book), `/library/lorebooks/${encodeURIComponent(book.id)}`, describes(entry.spec)))),
      ...cards.flatMap(({ data, where, to }) => [
        ...[...(data?.instructions ?? []), ...(data?.post_instructions ?? [])].flatMap((set) =>
          asker(set.name || 'an instruction', where, to, set.instructions)),
        ...[...(data?.lorebook ?? []), ...(data?.entries ?? [])].flatMap((entry) => asker(entry.key, where, to, describes(entry.spec))),
      ]),
    ];
  });
}
