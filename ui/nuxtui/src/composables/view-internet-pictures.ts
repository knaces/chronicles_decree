// Whether a picture in a message may be loaded from outside the app. A card can
// name any address, and loading a picture tells that address about the reader,
// so nothing is requested before the setting or the user allows it.
import { computed, inject, provide, reactive, type ComputedRef, type InjectionKey } from 'vue';
import { useChatStore, useSettingsStore } from '@/stores';
import { getByPath } from '@/stores/helpers';
import { useOutcomeToasts } from './use-outcome-toasts';

export const INTERNET_PICTURES_KEY = 'chat.internet_pictures';
export type InternetPictures = 'ask' | 'always' | 'never';

interface ChatPictures {
  mode: ComputedRef<InternetPictures>;
  /** Shows every such picture of this chat from now on. */
  allowChat(): Promise<void>;
}

const CHAT_PICTURES: InjectionKey<ChatPictures> = Symbol('internet-pictures');

/** Addresses allowed one by one; they hold in this window until it is reloaded. */
const allowed = reactive(new Set<string>());

const asMode = (value: unknown): InternetPictures | undefined =>
  value === 'ask' || value === 'always' || value === 'never' ? value : undefined;

/** The profile's choice; asks while it is not known yet. */
function profileMode(): ComputedRef<InternetPictures> {
  const settings = useSettingsStore();
  return computed(() => asMode(getByPath(settings.effectiveValues, INTERNET_PICTURES_KEY)) ?? 'ask');
}

/** The open chat's own choice for every message below. */
export function provideInternetPictures(): void {
  const chat = useChatStore();
  const profile = profileMode();
  const toasts = useOutcomeToasts();
  provide(CHAT_PICTURES, {
    // Before the chat's settings are here nobody knows its choice: ask.
    mode: computed(() =>
      chat.settings ? (asMode(chat.settings.values?.[INTERNET_PICTURES_KEY]) ?? profile.value) : 'ask',
    ),
    async allowChat() {
      if (await chat.updateSettings({ [INTERNET_PICTURES_KEY]: 'always' })) return;
      toasts.failed(chat.error?.message ?? 'The choice could not be saved');
    },
  });
}

/** An address outside the app, in full; empty for one of the app's own. */
export function outsideAddress(src: string): string {
  try {
    const url = new URL(src, window.location.href);
    return url.origin === window.location.origin ? '' : url.href;
  } catch {
    return '';
  }
}

export function useInternetPicture(src: () => string) {
  const chat = inject(CHAT_PICTURES, undefined);
  const mode = chat?.mode ?? profileMode();
  const address = computed(() => outsideAddress(src()));
  return {
    address,
    mode,
    blocked: computed(
      () => address.value !== '' && (mode.value === 'never' || (mode.value === 'ask' && !allowed.has(address.value))),
    ),
    allow: (): void => void allowed.add(address.value),
    /** Absent outside a chat, such as in the preview of a greeting. */
    allowChat: chat?.allowChat,
  };
}
