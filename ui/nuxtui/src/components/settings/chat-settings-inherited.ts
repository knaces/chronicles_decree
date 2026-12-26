// What a chat setting is while the chat does not set it, said in the empty
// field: the value and where it comes from.
import { computed } from 'vue';
import type { ComputedRef } from 'vue';
import type { ConnectionDTO } from '@/contracts/wire.generated';
import { calculatedBudgetValue, useSettingsStore } from '@/stores';
import { getByPath } from '@/stores/helpers';
import { chatSettingDef } from './chat-settings-helpers';

export type InheritedText = (key: string) => string;
/** Where nothing more is known, or nothing is set there either. */
export const FROM_SETTINGS = 'From Settings';

const REBUILD_KEY = 'context.settings.rebuild_turns';
const SIZE_KEY = 'context.settings.max_tokens';

const from = (value: string, source: string): string => `${value} (from ${source})`;
const count = (value: number): string => value.toLocaleString('en-US');

export function useInheritedChatSettings(source: {
  connection: () => ConnectionDTO | null;
  /** The context size this chat sets for itself. */
  ownSize: () => number | undefined;
}): ComputedRef<InheritedText> {
  const settings = useSettingsStore();
  const setting = (path: string): unknown => getByPath(settings.effectiveValues, path);

  function rebuildTurns(): string {
    const connection = source.connection();
    const own = (name: string): unknown => getByPath(connection?.scroll ?? {}, `budget.${name}`);
    const shared = (name: string): unknown => setting(`scroll.connection.budget.${name}`);
    // The number counts only while the budget is set by hand (server: scroll/budget.go).
    if ((own('mode') ?? shared('mode')) === 'advanced') {
      const mine = own('rebuild_turns');
      if (typeof mine === 'number' && mine > 0) return from(count(mine), 'the connection');
      const theirs = shared('mode') === 'advanced' ? shared('rebuild_turns') : undefined;
      if (typeof theirs === 'number' && theirs > 0) return from(count(theirs), 'Settings');
    }
    const size = source.ownSize() ?? connection?.context_size;
    const turns = size ? calculatedBudgetValue(size, 'rebuild_turns', shared) : undefined;
    return turns ? from(count(turns), 'the context size') : FROM_SETTINGS;
  }

  return computed(() => (key: string): string => {
    if (key === REBUILD_KEY) return rebuildTurns();
    if (key === SIZE_KEY) {
      const size = source.connection()?.context_size;
      return size ? from(count(size), 'the connection') : 'From the connection';
    }
    const value = setting(key);
    const def = chatSettingDef(key);
    if (typeof value === 'number') return from(count(value), 'Settings');
    if (typeof value !== 'string' || value.trim() === '') return FROM_SETTINGS;
    const label = def?.connectionKind
      ? settings.connectionById(value)?.name.trim()
      : (def?.choices?.find((choice) => choice.value === value)?.label ?? value.trim());
    return label ? from(label, 'Settings') : FROM_SETTINGS;
  });
}
