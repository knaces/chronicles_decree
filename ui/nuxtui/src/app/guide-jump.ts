// Follow a link of the guide to its place in the app. What is typed and not
// saved stays: a page change asks through the router's leave guard, and with
// another dialog open under the guide the place opens in a new browser tab.
import { useRouter } from 'vue-router';
import type { LocationQuery, Router } from 'vue-router';
import { NavigationFailureType, isNavigationFailure } from 'vue-router';
import { watch } from 'vue';
import { useToast } from '@nuxt/ui/composables/useToast';
import { chatPath, useChatRoute } from '@/app/chat-route';
import { openDialogElements } from '@/app/hotkeys';
import { useOpenInApp } from '@/app/open-in-app';
import type { GuideAction, GuideJump } from '@/guide/links';
import { GUIDE_ACTIONS } from '@/guide/links';
import { closeGuide } from '@/guide/state';
import { useChatsStore, useStarterStore } from '@/stores';
import { openNewChat, openShortcuts } from '@/surfaces/openers';

function runAction(action: GuideAction): void {
  if (action === 'new-chat') openNewChat();
  else if (action === 'shortcuts') openShortcuts();
  else useStarterStore().start();
}

/** Null when it needs a chat and there is none. */
export function guideJumpPath(jump: GuideJump, chatId: string | null): string | null {
  if (jump.kind === 'page') return jump.path;
  if (jump.kind === 'do') return `/?do=${jump.action}`;
  if (!chatId) return null;
  if (jump.kind === 'chat') return `${chatPath(chatId)}/${jump.page}`;
  const query = new URLSearchParams({ panel: jump.surface, ...(jump.section && { section: jump.section }) });
  return `${chatPath(chatId)}?${query}`;
}

/** Menus and popovers are dialogs to a screen reader too; a page over the chat has the leave guard. */
function formOpenBelow(): boolean {
  return openDialogElements({ exceptPanelDrawer: true }).some(
    (dialog) =>
      !dialog.querySelector('[data-guide], [data-chat-page-pane]') &&
      !dialog.closest('[data-reka-popper-content-wrapper]'),
  );
}

export function useGuideJump(): (jump: GuideJump, ofChat?: string) => Promise<void> {
  const router = useRouter();
  const openInApp = useOpenInApp();
  const { chatId: shownChat } = useChatRoute();
  const chats = useChatsStore();
  const toast = useToast();

  return async (jump, ofChat) => {
    const inWindow = router.currentRoute.value.name === 'popout';
    const last = chats.lastChatId && chats.get(chats.lastChatId) ? chats.lastChatId : null;
    const path = guideJumpPath(jump, ofChat || shownChat.value || last);
    if (path === null) {
      toast.add({
        title: 'This is part of a chat',
        description: 'Start or open a chat first, then follow the link again.',
        color: 'neutral',
        actions: inWindow
          ? []
          : [{ label: 'New chat', color: 'neutral', variant: 'outline', onClick: () => void (closeGuide(), openNewChat()) }],
      });
      return;
    }
    if (inWindow) {
      await openInApp(path);
      return;
    }
    if (formOpenBelow()) {
      window.open(router.resolve(path).href, '_blank');
      return;
    }
    if (jump.kind === 'do') {
      closeGuide();
      runAction(jump.action);
      return;
    }
    const failure = await router.push(path);
    // Refused by the person, who wants to save first: the guide stays.
    if (!isNavigationFailure(failure, NavigationFailureType.aborted)) closeGuide();
  };
}

/** The route's query without some of its keys. */
export function withoutQuery(query: LocationQuery, ...keys: string[]): LocationQuery {
  return Object.fromEntries(Object.entries(query).filter(([key]) => !keys.includes(key)));
}

/** `?do=<action>`: what a guide in another window asked this one to open. */
export function useAskedAction(router: Router, ready: () => boolean): void {
  watch(
    () => (ready() ? router.currentRoute.value.query.do : undefined),
    async (asked) => {
      const action = GUIDE_ACTIONS.find((name) => name === asked);
      if (!action) return;
      const { params, query } = router.currentRoute.value;
      // First, as a change of the address closes what is open.
      await router.replace({ params, query: withoutQuery(query, 'do') });
      runAction(action);
    },
    { immediate: true },
  );
}
