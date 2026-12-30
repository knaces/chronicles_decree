// What the chat list finds, sorts and filters by. Pure: the store supplies the
// chats and the universe cards.
import type { Card, Chat } from '@/contracts/wire.generated';
import { humanizeFieldName } from '@/shared/field-name';

/** A name written as an id (`locked_manor`) reads as words; others stay as is. */
export function scenarioLabel(name: string): string {
  return /^[a-z0-9]+(_[a-z0-9]+)+$/.test(name) ? humanizeFieldName(name) : name;
}

/** What the list says about a chat the server cannot open; empty for all others. */
export function unreadableLabel(chat: Pick<Chat, 'unreadable'>): string {
  if (!chat.unreadable) return '';
  if (chat.unreadable === 'older') return 'Made with an older version, cannot be opened';
  if (chat.unreadable === 'newer') return 'Made with a newer version, cannot be opened';
  return 'Damaged, cannot be opened';
}

export type ChatSort = 'active' | 'created' | 'name';

export interface ChatFilter {
  text?: string;
  universe?: string;
  /** A scenario or a character, as `whoKey` writes them. */
  who?: string;
}

/** One chat with the names a person knows it by. */
export interface ChatListItem {
  chat: Chat;
  name: string;
  universe: string;
  scenario: string;
  cast: string[];
  lastLine: string;
  /** Without an opening greeting, which is turn 0. */
  turns: number;
  pinned: boolean;
}

export function whoKey(kind: 'scenario' | 'cast', name: string): string {
  return `${kind}:${name}`;
}

function plainText(text: string): string {
  return text
    .replace(/<\/?[a-z_]+>/gi, '')
    .replace(/\*{1,3}|__/g, '')
    // A table: its rule goes, its cells stay as words. The end may be cut mid-rule.
    .replace(/\|(?:\s*:?-+:?\s*\|)*\s*:?-+:?\s*(?:\||$)/g, '|')
    // Line breaks are gone by now, so a quote or heading mark can stand anywhere.
    .replace(/(^|\s)(?:#{1,6}|>)\s+/g, '$1')
    .replace(/\s*\|[\s|]*/g, ' ')
    .trim();
}

export function chatListItem(
  chat: Chat,
  cards: ReadonlyMap<string, Card>,
  pinned: ReadonlySet<string>,
): ChatListItem {
  const { universe_id: universeId, scenario, cast, last_author: author, last_text: text } = chat.preview ?? {};
  const card = universeId ? cards.get(universeId) : undefined;
  const universe = card?.display_name || card?.name || '';
  return {
    chat,
    name: chat.name || 'Untitled chat',
    universe,
    scenario: scenario ? scenarioLabel(scenario) : '',
    cast: cast ?? [],
    // The card already names its universe; markup marks are noise in one line.
    lastLine: text ? `${author && author !== universe ? `${author}: ` : ''}${plainText(text)}` : '',
    turns: chat.preview?.turns ?? 0,
    pinned: pinned.has(chat.id),
  };
}

function matches(item: ChatListItem, filter: ChatFilter, words: readonly string[]): boolean {
  if (filter.universe && item.chat.preview?.universe_id !== filter.universe) return false;
  if (
    filter.who &&
    filter.who !== whoKey('scenario', item.scenario) &&
    !item.cast.some((name) => whoKey('cast', name) === filter.who)
  ) {
    return false;
  }
  if (words.length === 0) return true;
  const text = [item.name, item.universe, item.scenario, ...item.cast, item.lastLine]
    .join('\n')
    .toLowerCase();
  return words.every((word) => text.includes(word));
}

/** The chats that hold every word of the search and pass both filters. */
export function filterChatList(items: readonly ChatListItem[], filter: ChatFilter): ChatListItem[] {
  const words = (filter.text ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((item) => matches(item, filter, words));
}

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Pinned chats first, then newest first or by name. */
export function sortChatList(items: readonly ChatListItem[], sort: ChatSort): ChatListItem[] {
  return [...items].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const order =
      sort === 'name'
        ? names.compare(a.name, b.name)
        : sort === 'created'
          ? b.chat.created_at - a.chat.created_at
          : b.chat.active_at - a.chat.active_at;
    return order || (a.chat.id < b.chat.id ? -1 : 1);
  });
}
