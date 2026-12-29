// The chat the main window shows. A chat stays open while a page (its settings,
// library, connections, activity, settings, server) shows in a dialog over it, so its
// reply, scroll position, panels and text go on; leaving for the chats list
// closes it. Chat components read the chat from here, not from the route, which
// then names the page.
import { computed, shallowRef } from 'vue';
import { useRouter } from 'vue-router';
import type { RouteLocationNormalizedLoaded } from 'vue-router';

/** Pages of the open chat itself, only ever shown over it. */
export const CHAT_SETTINGS_ROUTE = 'chatSettings';
export const CHAT_LOREBOOKS_ROUTE = 'chatLorebooks';
const OWN_PAGES: ReadonlySet<unknown> = new Set([CHAT_SETTINGS_ROUTE, CHAT_LOREBOOKS_ROUTE]);
const PAGES_OVER_CHAT: ReadonlySet<unknown> = new Set([
  ...OWN_PAGES,
  'library',
  'connections',
  'activity',
  'settings',
  'server',
]);

const lastChatRoute = shallowRef<RouteLocationNormalizedLoaded | null>(null);
/** The page of the dialog last shown over a chat. Activity is no such page: a passing look, not a place. */
const lastPage = shallowRef('/library');

/** Router hook: remember the chat while pages open over it, forget it after. */
export function followChatRoute(to: RouteLocationNormalizedLoaded): void {
  if (to.name === 'chat') lastChatRoute.value = to;
  else if (!PAGES_OVER_CHAT.has(to.name)) lastChatRoute.value = null;
  else if (lastChatRoute.value && !isOwnPage(to.name) && to.name !== 'activity') lastPage.value = to.path;
}

/** True when going to `name` keeps the open chat. */
export function keepsChat(name: unknown): boolean {
  return lastChatRoute.value !== null && (name === 'chat' || PAGES_OVER_CHAT.has(name));
}

/** True for a page of the chat itself, not one of the app. */
export function isOwnPage(name: unknown): boolean {
  return OWN_PAGES.has(name);
}

/** True when `path` is the chat that is open now. */
export function isOpenChat(path: string): boolean {
  return lastChatRoute.value?.path === path;
}

export function chatPath(chatId: string): string {
  return `/chat/${encodeURIComponent(chatId)}`;
}

/** `tab` is the tab it opens on; General without one. */
export function chatSettingsPath(chatId: string, tab?: string): string {
  return `${chatPath(chatId)}/settings${tab ? `?tab=${tab}` : ''}`;
}

/** `entry` is the entry it opens, by its ref; without one, every entry is listed. */
export function chatLorebooksPath(chatId: string, entry?: string): string {
  return `${chatPath(chatId)}/lorebooks${entry ? `?entry=${encodeURIComponent(entry)}` : ''}`;
}

/** Where the dialog over a chat opens: on the page it showed last. */
export function lastPagePath(): string {
  return lastPage.value;
}

/** Drafts of the chat's own panels: a page that closes does not touch them. */
const CHAT_DRAFT = /^(party|party-settings):/;

/** The unsaved drafts a page change puts at risk. */
export function pageDraftKeys(dirtyKeys: readonly string[]): string[] {
  return dirtyKeys.filter((key) => lastChatRoute.value === null || !CHAT_DRAFT.test(key));
}

export function useChatRoute() {
  // Not useRoute: inside the chat's own view that names the chat, always.
  const current = useRouter().currentRoute;

  const chatRoute = computed<RouteLocationNormalizedLoaded | null>(() => {
    if (current.value.name === 'chat') return current.value;
    return PAGES_OVER_CHAT.has(current.value.name) ? lastChatRoute.value : null;
  });
  const chatId = computed(() => {
    const raw = chatRoute.value?.params?.id;
    const id = Array.isArray(raw) ? raw[0] : raw;
    return typeof id === 'string' ? id : '';
  });
  /** A page is open over the chat. */
  const pageOpen = computed(() => chatRoute.value !== null && current.value.name !== 'chat');
  /** The route name to judge what is on screen by: a page over the chat covers it. */
  const shownRouteName = computed(() => current.value.name);

  return { chatRoute, chatId, pageOpen, shownRouteName };
}
