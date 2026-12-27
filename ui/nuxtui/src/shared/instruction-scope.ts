// The scope of an instruction: who gets it, and in which style of chat. One
// list holds both, in the words of the server's promptscope. Nothing about who,
// or everybody, is everyone; no style, or both, is any style.
import type { ChatStyle } from './chat-style';

const SURFACES = ['user', 'party', 'universe'] as const;
const STYLE_WORDS: Record<ChatStyle, string> = { story: 'narrative', party: 'free-form' };

export const EVERYONE = 'everyone';
export const ANY_STYLE = 'any';

const AUDIENCES: { label: string; value: string }[] = [
  { label: 'Everyone', value: EVERYONE },
  { label: 'The narrator', value: 'user,universe' },
  { label: 'Party members', value: 'party' },
  { label: 'The narrator, only in replies to you', value: 'user' },
  { label: 'The narrator, only in turns of the world', value: 'universe' },
];
/** Seldom of use, so only offered to an instruction that already has it. */
const RARE: { label: string; value: string }[] = [
  { label: 'Party members, and replies to you', value: 'user,party' },
  { label: 'Party members, and turns of the world', value: 'party,universe' },
];

export const SCOPE_STYLE_ITEMS = [
  { label: 'Any style', value: ANY_STYLE },
  { label: 'Narrative', value: STYLE_WORDS.story },
  { label: 'Free-form party', value: STYLE_WORDS.party },
];

type Scope = readonly string[] | null | undefined;

const has = (scope: Scope, word: string): boolean =>
  (scope ?? []).some((item) => item.trim().toLowerCase() === word);

export function scopeAudience(scope: Scope): string {
  const who = SURFACES.filter((surface) => has(scope, surface));
  return who.length === 0 || who.length === SURFACES.length ? EVERYONE : who.join(',');
}

export function scopeStyle(scope: Scope): string {
  const named = Object.values(STYLE_WORDS).filter((style) => has(scope, style));
  return named.length === 1 ? named[0]! : ANY_STYLE;
}

/** The list to store. Everyone in any style is an empty one. */
export function scopeOf(audience: string, style: string): string[] {
  return [
    ...(audience === EVERYONE ? [] : audience.split(',')),
    ...(style === ANY_STYLE ? [] : [style]),
  ];
}

export function audienceItems(scope: Scope): { label: string; value: string }[] {
  const rare = RARE.filter((item) => item.value === scopeAudience(scope));
  return [...AUDIENCES, ...rare];
}

/** Who and where in a few words; empty when it is for everyone in any style. */
export function scopeSummary(scope: Scope): string {
  const audience = scopeAudience(scope);
  const style = scopeStyle(scope);
  return [
    audience === EVERYONE ? '' : audienceItems(scope).find((item) => item.value === audience)!.label,
    style === ANY_STYLE ? '' : `${SCOPE_STYLE_ITEMS.find((item) => item.value === style)!.label} only`,
  ].filter(Boolean).join(', ');
}

/** Whether an instruction is meant for a chat of this style. */
export function scopeFitsStyle(scope: Scope, style: ChatStyle): boolean {
  const named = scopeStyle(scope);
  return named === ANY_STYLE || named === STYLE_WORDS[style];
}
