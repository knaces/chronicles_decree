// The chat the main window shows. A chat stays open while a page (library,
// connections, activity, settings) opens beside it, so its reply, scroll position and
// text go on; leaving for the chats list closes it. Chat components read the
// chat from here, not from the route, which then names the page.
import { computed, shallowRef } from 'vue';
import { useRouter } from 'vue-router';
import type { RouteLocationNormalizedLoaded } from 'vue-router';
import { useMediaQuery } from '@vueuse/core';

const PAGES_BESIDE_CHAT: ReadonlySet<unknown> = new Set([
  'library',
  'connections',
  'activity',
  'settings',
]);
/** Room for the page and a full reading column; below it the page covers the chat. */
const BESIDE_MEDIA_QUERY = '(min-width: 1536px)';

const lastChatRoute = shallowRef<RouteLocationNormalizedLoaded | null>(null);

/** Router hook: remember the chat while pages open beside it, forget it after. */
export function followChatRoute(to: RouteLocationNormalizedLoaded): void {
  if (to.name === 'chat') lastChatRoute.value = to;
  else if (!PAGES_BESIDE_CHAT.has(to.name)) lastChatRoute.value = null;
}

/** True when going to `name` keeps the open chat. */
export function keepsChat(name: unknown): boolean {
  return lastChatRoute.value !== null && (name === 'chat' || PAGES_BESIDE_CHAT.has(name));
}

/** True when `path` is the chat that is open now. */
export function isOpenChat(path: string): boolean {
  return lastChatRoute.value?.path === path;
}

/** Drafts of the chat's own panels: a page that closes does not touch them. */
const CHAT_DRAFT = /^(party|party-settings|entry_editor_\w+):/;

/** The unsaved drafts a page change puts at risk. */
export function pageDraftKeys(dirtyKeys: readonly string[]): string[] {
  return dirtyKeys.filter((key) => lastChatRoute.value === null || !CHAT_DRAFT.test(key));
}

export function useChatRoute() {
  // Not useRoute: inside the chat's own view that names the chat, always.
  const current = useRouter().currentRoute;
  const wide = useMediaQuery(BESIDE_MEDIA_QUERY);

  const chatRoute = computed<RouteLocationNormalizedLoaded | null>(() => {
    if (current.value.name === 'chat') return current.value;
    return PAGES_BESIDE_CHAT.has(current.value.name) ? lastChatRoute.value : null;
  });
  const chatId = computed(() => {
    const raw = chatRoute.value?.params?.id;
    const id = Array.isArray(raw) ? raw[0] : raw;
    return typeof id === 'string' ? id : '';
  });
  /** A page is open beside (or over) the chat. */
  const pageOpen = computed(() => chatRoute.value !== null && current.value.name !== 'chat');
  /** The page covers the chat instead of sitting beside it. */
  const chatCovered = computed(() => pageOpen.value && !wide.value);
  /** The route name to judge what is on screen by: the chat while it shows. */
  const shownRouteName = computed(() =>
    chatRoute.value !== null && !chatCovered.value ? 'chat' : current.value.name,
  );

  return { chatRoute, chatId, pageOpen, chatCovered, shownRouteName };
}
