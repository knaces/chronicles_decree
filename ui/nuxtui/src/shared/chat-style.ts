// The two styles of a chat and the free tags that recommend a universe for one.
// A tag never bars a universe from the other style.

export type ChatStyle = 'story' | 'party';

export const CHAT_STYLES: readonly ChatStyle[] = ['story', 'party'];

export const CHAT_STYLE_TAGS: Record<ChatStyle, string> = { story: 'Narrative', party: 'Free-form party' };

interface Tagged {
  tags?: string[] | null;
}

const key = (tag: string): string => tag.trim().toLowerCase();
const styleKeys = new Set(CHAT_STYLES.map((style) => key(CHAT_STYLE_TAGS[style])));

/** The styles the tags of a universe name, in the order of its tags: with both, it leans to the first. */
export function taggedStyles(card: Tagged | null): ChatStyle[] {
  const named = (card?.tags ?? []).flatMap((tag) => CHAT_STYLES.filter((style) => key(tag) === key(CHAT_STYLE_TAGS[style])));
  return [...new Set(named)];
}

/** The style the profile always starts with; undefined follows the universe. */
export function fixedChatStyle(setting: unknown): ChatStyle | undefined {
  return CHAT_STYLES.find((style) => style === setting);
}

/** The universes tagged for this style first, otherwise in the given order. */
export function recommendedFirst<T extends Tagged>(cards: readonly T[], style: ChatStyle): T[] {
  const fits = (card: T): boolean => taggedStyles(card).includes(style);
  return [...cards.filter(fits), ...cards.filter((card) => !fits(card))];
}

/** The tags of styles that are in use first, so a folded list never hides them. */
export function styleTagsFirst(tags: readonly string[]): string[];
export function styleTagsFirst<T>(tags: readonly T[], name: (tag: T) => string): T[];
export function styleTagsFirst<T>(tags: readonly T[], name: (tag: T) => string = String): T[] {
  const isStyle = (tag: T): boolean => styleKeys.has(key(name(tag)));
  return [...tags.filter(isStyle), ...tags.filter((tag) => !isStyle(tag))];
}

/** Known tags with those of the styles added, for a universe that is being tagged. */
export function withStyleTags(tags: readonly string[]): string[] {
  const known = new Set(tags.map(key));
  return styleTagsFirst([
    ...CHAT_STYLES.map((style) => CHAT_STYLE_TAGS[style]).filter((tag) => !known.has(key(tag))),
    ...tags,
  ]);
}
