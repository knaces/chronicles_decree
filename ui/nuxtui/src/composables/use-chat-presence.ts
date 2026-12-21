import { isRef, onScopeDispose, watch } from 'vue';
import type { Ref } from 'vue';
import { useChatStore } from '@/stores';
import type { PresenceInteractionKind } from '@/shared/presence-gate';

// Chat presence detector: forwards real user interaction inside the chat
// workspace (composer typing, timeline scroll/wheel/touch, workspace
// pointer/key activity) to the chat store, which owns the pure gate,
// throttle, idle expiry, and the direct fire-and-forget intent RPC.
// Focus alone is never forwarded as interaction (composer-focus must not
// qualify server-side). Attach at the ChatView root element for the main
// workspace; chat-bound popouts pass no root and listen at document scope
// (the whole popout window is the chat-bound surface).

type PresenceRoot = Ref<HTMLElement | null> | HTMLElement | null | undefined;

const INTERACTION_EVENTS: Array<[string, PresenceInteractionKind]> = [
  ['pointerdown', 'pointer'],
  ['keydown', 'key'],
  ['input', 'typing'],
  ['wheel', 'wheel'],
  ['touchstart', 'pointer'],
];

function documentVisible(): boolean {
  return typeof document === 'undefined' ? true : document.visibilityState === 'visible';
}

export function useChatPresence(
  getChatId: () => string | null,
  root?: PresenceRoot,
): void {
  const chat = useChatStore();
  let interactionTarget: HTMLElement | Document | null = null;

  function recordInteraction(kind: PresenceInteractionKind): void {
    if (!getChatId()) return;
    chat.recordChatPresenceInteraction?.(kind, { visible: documentVisible() });
  }

  // scroll does not bubble: capture phase at the workspace root still
  // observes descendant scroller (timeline) scrolls.
  function onScrollCapture(): void {
    recordInteraction('scroll');
  }

  function detachInteractionListeners(): void {
    if (!interactionTarget) return;
    const target = interactionTarget;
    interactionTarget = null;
    target.removeEventListener('scroll', onScrollCapture, { capture: true });
    for (const [type] of INTERACTION_EVENTS) {
      target.removeEventListener(type, mappedHandlerFor(type));
    }
  }

  // Stable handler identities per event type so detach removes exactly what
  // attach added (anonymous wrappers would leak across root switches).
  const mappedHandlers = new Map<string, (event: Event) => void>();
  function mappedHandlerFor(type: string): (event: Event) => void {
    let handler = mappedHandlers.get(type);
    if (!handler) {
      const entry = INTERACTION_EVENTS.find(([eventType]) => eventType === type);
      const kind = entry?.[1] ?? 'pointer';
      handler = () => recordInteraction(kind);
      mappedHandlers.set(type, handler);
    }
    return handler;
  }

  function attachTo(target: HTMLElement | Document): void {
    if (interactionTarget === target) return;
    detachInteractionListeners();
    interactionTarget = target;
    for (const [type] of INTERACTION_EVENTS) {
      target.addEventListener(type, mappedHandlerFor(type), {
        passive: type === 'wheel' || type === 'touchstart' || type === 'pointerdown',
      });
    }
    target.addEventListener('scroll', onScrollCapture, { capture: true, passive: true });
  }

  function onVisibilityChange(): void {
    chat.setChatPresenceVisible?.(documentVisible());
  }

  function onBlur(): void {
    chat.clearChatPresence?.({ visible: documentVisible() });
  }

  function onPageHide(): void {
    chat.clearChatPresence?.({ visible: false });
  }

  if (root !== undefined && isRef(root)) {
    watch(
      root,
      (element, previous) => {
        if (previous) detachInteractionListeners();
        if (element) attachTo(element);
      },
      { immediate: true },
    );
  } else if (root) {
    attachTo(root);
  } else if (typeof document !== 'undefined') {
    attachTo(document);
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('blur', onBlur);
    window.addEventListener('pagehide', onPageHide);
  }

  // Chat switch: clear the previous chat's peer (the store also drops its
  // session on open/close reset; this covers a bare active-id change).
  watch(getChatId, (id, previousId) => {
    if (previousId && previousId !== id) {
      chat.clearChatPresence?.();
    }
  });

  onScopeDispose(() => {
    detachInteractionListeners();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('pagehide', onPageHide);
    }
    chat.clearChatPresence?.({ visible: false });
  });
}
