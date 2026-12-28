// What a chat setting is while the chat does not set it, said in the empty
// field: the value and where it comes from.
import { computed } from 'vue';
import type { ComputedRef, InjectionKey } from 'vue';
import type { ConnectionDTO } from '@/contracts/wire.generated';
import { calculatedBudgetValue, useSettingsStore } from '@/stores';
import { getByPath } from '@/stores/helpers';
import { chatSettingDef } from './chat-settings-helpers';

export type InheritedText = (key: string) => string;
/** Where nothing more is known, or nothing is set there either. */
export const FROM_SETTINGS = 'From Settings';

/** What a new chat gets now, next to what this chat holds. */
export interface ChatDefaults {
  value(key: string): unknown;
  text(key: string): string;
  differs(key: string): boolean;
}
export const CHAT_DEFAULTS: InjectionKey<ChatDefaults> = Symbol('chat-defaults');
export const NO_CHAT_DEFAULTS: ChatDefaults = {
  value: () => undefined,
  text: () => '',
  differs: () => false,
};

const from = (value: string, source: string): string => `${value} (from ${source})`;
const count = (value: number): string => value.toLocaleString('en-US');

export function useInheritedChatSettings(source: {
  connection: () => ConnectionDTO | null;
}): { inherited: ComputedRef<InheritedText>; rebuild: ComputedRef<string>; defaultValue: (key: string) => unknown; defaultText: InheritedText } {
  const settings = useSettingsStore();
  const setting = (path: string): unknown => getByPath(settings.effectiveValues, path) ?? undefined;

  /** After how many turns the prompt is built anew, and what decides that. */
  const rebuild = computed(() => {
    const connection = source.connection();
    // A connection holds its own split; one without follows Settings until saved.
    const own = (name: string): unknown => getByPath(connection?.scroll ?? {}, `budget.${name}`);
    const held = (own('mode') ?? undefined) !== undefined;
    const budget = (name: string): unknown =>
      held ? own(name) : setting(`scroll.connection.budget.${name}`);
    // The number counts only while the budget is set by hand (server: scroll/budget.go).
    const turns = budget('mode') === 'advanced' ? budget('rebuild_turns') : undefined;
    if (typeof turns === 'number' && turns > 0) {
      return from(`${count(turns)} turns`, held ? 'the connection' : 'Settings');
    }
    const size = connection?.context_size;
    const worked = size ? calculatedBudgetValue(size, 'rebuild_turns') : undefined;
    return worked ? from(`${count(worked)} turns`, 'the context size') : '';
  });

  /** The value in Settings in words; empty where nothing is set. */
  function defaultText(key: string): string {
    const value = setting(key);
    const def = chatSettingDef(key);
    if (typeof value === 'number') return value === 0 && def?.zero ? def.zero : count(value);
    const text = typeof value === 'string' ? value.trim() : '';
    if (def?.connectionKind) {
      return text === '' ? 'None' : (settings.connectionById(text)?.name.trim() ?? '');
    }
    return def?.choices?.find((choice) => choice.value === text)?.label ?? text;
  }

  const inherited = computed(() => (key: string): string => {
    const text = defaultText(key);
    if (chatSettingDef(key)?.copied) return text ? `${text} (default)` : '';
    return text ? from(text, 'Settings') : FROM_SETTINGS;
  });
  return { inherited, rebuild, defaultValue: setting, defaultText };
}
