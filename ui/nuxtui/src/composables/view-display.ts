// Display regex rules for the open chat. The workspace says which rules are in
// force; message rows ask for their text as those rules show it. Without any
// display rule the text passes through and nothing is asked of the server.
import {
  computed,
  inject,
  onMounted,
  provide,
  shallowRef,
  watch,
  type ComputedRef,
  type InjectionKey,
} from 'vue';
import { useChatStore, useCollectionsStore, useSettingsStore } from '@/stores';
import { useDisplayTextStore, type DisplayTarget } from '@/stores/displayText';
import { ownedId, useChatCharacters } from '@/composables/chat-characters';
import { isRecord } from '@/stores/helpers';

interface DisplayScope {
  chatId: string;
  /** Changes whenever a result made earlier may no longer hold. */
  key: string;
}

const VIEW_DISPLAY: InjectionKey<ComputedRef<DisplayScope | null>> = Symbol('view-display');

/** Display rules of a rule set that are switched on. */
function displayRules(set: unknown, disabled: readonly unknown[]): unknown[] {
  if (!isRecord(set) || !Array.isArray(set.display)) return [];
  return set.display.filter(
    (rule) => isRecord(rule) && rule.enabled !== false && !disabled.includes(rule.id),
  );
}

export function provideViewDisplay(): void {
  const chat = useChatStore();
  const collections = useCollectionsStore();
  const settings = useSettingsStore();
  const characters = useChatCharacters(() => chat.activeChatId ?? '');
  onMounted(() => {
    void settings.ensureRegexLoaded?.();
    void collections.ensureLoaded('universes');
  });

  const scope = computed<DisplayScope | null>(() => {
    const chatId = chat.activeChatId;
    if (!chatId) return null;
    const values = chat.settings?.values ?? {};
    const disabled = Array.isArray(values['regex.disabled']) ? values['regex.disabled'] : [];
    const card = (collections.universes ?? []).find(
      (entry) => entry.id === values['universe_id'],
    );
    const rules = [
      ...displayRules(card?.data?.regex, disabled),
      ...characters.value.flatMap(({ id, name, data }) => {
        const own = disabled.flatMap((rule) =>
          typeof rule === 'string' && rule.startsWith(ownedId(id, '')) ? [rule.slice(id.length + 1)] : []);
        return displayRules(data.regex, own).map((rule) => [name, rule]);
      }),
      ...displayRules(settings.profileRegex?.rules, disabled),
    ];
    if (rules.length === 0) return null;
    // Rules may name {{user}} and {{self}}.
    const names = [chat.party?.revision, card?.display_name || card?.name];
    return { chatId, key: JSON.stringify([chatId, rules, names]) };
  });
  let used = false;
  watch(
    scope,
    (next) => {
      if (!next && !used) return;
      used = true;
      useDisplayTextStore().use(next?.key ?? '');
    },
    { immediate: true, flush: 'sync' },
  );
  provide(VIEW_DISPLAY, scope);
}

/**
 * The text to show for one message. While an answer for newer text is on its
 * way the last one stays, so streaming never flashes hidden parts; one request
 * is out at a time and the latest text goes next.
 */
export function useDisplayText(
  input: () => { target: DisplayTarget; text: string; memberId?: string; streaming?: boolean },
): ComputedRef<string> {
  const scope = inject(VIEW_DISPLAY, undefined);
  const answer = shallowRef<{ key: string; text: string; shown: string } | null>(null);
  let asking = false;

  async function ask(): Promise<void> {
    const rules = scope?.value;
    if (asking || !rules) return;
    const { target, text, memberId, streaming } = input();
    if (text === '' || (answer.value?.key === rules.key && answer.value.text === text)) return;
    const store = useDisplayTextStore();
    const known = store.cached(target, text, memberId);
    if (known !== undefined) {
      answer.value = { key: rules.key, text, shown: known };
      return;
    }
    asking = true;
    const shown = await store.show(rules.chatId, target, text, memberId);
    asking = false;
    // Keep only the newest of a growing text: the committed row reuses it.
    if (streaming && answer.value) store.forget(target, answer.value.text, memberId);
    answer.value = { key: rules.key, text, shown };
    void ask();
  }

  watch(
    () => [scope?.value?.key, input().target, input().memberId, input().text],
    () => void ask(),
    { immediate: true },
  );

  return computed(() => {
    const { target, text, memberId } = input();
    const rules = scope?.value;
    if (!rules) return text;
    const last = answer.value;
    if (last?.key === rules.key && last.text === text) return last.shown;
    const known = useDisplayTextStore().cached(target, text, memberId);
    if (known !== undefined) return known;
    // Text that grew since the last answer keeps showing that answer.
    return last && text.startsWith(last.text) ? last.shown : '';
  });
}
