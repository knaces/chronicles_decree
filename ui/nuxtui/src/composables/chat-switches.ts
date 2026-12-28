// What a chat's side panels keep in its settings: switches, each a map from a name
// to on or off, lists, and changes to lore entries. They share one revision, so they save one at a time.
import { ref } from 'vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import type { JsonObject } from '@/contracts/common';
import { useChatStore } from '@/stores';
import { isRecord } from '@/stores/helpers';

export type SwitchSetting = 'toggles.instructions' | 'toggles.promptbook' | 'toggles.lorebook' | 'toggles.lore_entries';

/** What is being saved, as `<setting>:<name>`; empty while nothing is. */
const saving = ref('');

/** Save settings of the open chat at once. */
export function useChatSettingSaver() {
  const chat = useChatStore();
  const toasts = useOutcomeToasts();

  /** `null` clears a setting. `name` is what `saving` holds, `failed` what is said when it fails. */
  async function store(values: Record<string, unknown>, name: string, failed: string): Promise<boolean> {
    if (saving.value) return false;
    saving.value = name;
    try {
      const entries = Object.entries(values);
      const patch = Object.fromEntries(entries.filter(([, value]) => value !== null)) as JsonObject;
      const clear = entries.filter(([, value]) => value === null).map(([key]) => key);
      const saved = clear.length > 0
        ? await chat.updateSettings(patch, { clear })
        : await chat.updateSettings(patch);
      if (!saved) toasts.failed(chat.error?.message ?? failed);
      return Boolean(saved);
    } finally {
      saving.value = '';
    }
  }
  return { saving, store };
}

export function useChatSwitches(setting: SwitchSetting) {
  const chat = useChatStore();
  const { store } = useChatSettingSaver();

  function switches(): Record<string, boolean> {
    const stored = chat.settings?.values[setting];
    return isRecord(stored) ? (stored as Record<string, boolean>) : {};
  }
  const isSaving = (name: string): boolean => saving.value === `${setting}:${name}`;

  /** Keep the whole map; an empty one is cleared. `label` names it when that fails. */
  async function save(next: Record<string, boolean>, name: string, label: string): Promise<boolean> {
    const kept = Object.keys(next).length > 0 ? next : null;
    return store({ [setting]: kept }, `${setting}:${name}`, `${label} could not be switched`);
  }

  return { switches, saving, isSaving, save };
}
