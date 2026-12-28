// The switches a chat keeps in its own settings, each a map from a name to on or
// off. They share one revision, so they save one at a time.
import { ref } from 'vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import { useChatStore } from '@/stores';
import { isRecord } from '@/stores/helpers';

export type SwitchSetting = 'toggles.instructions' | 'toggles.promptbook' | 'toggles.lorebook' | 'toggles.lore_entries';

/** What is being saved, as `<setting>:<name>`; empty while nothing is. */
const saving = ref('');

export function useChatSwitches(setting: SwitchSetting) {
  const chat = useChatStore();
  const toasts = useOutcomeToasts();

  function switches(): Record<string, boolean> {
    const stored = chat.settings?.values[setting];
    return isRecord(stored) ? (stored as Record<string, boolean>) : {};
  }
  const isSaving = (name: string): boolean => saving.value === `${setting}:${name}`;

  /** Keep the whole map; an empty one is cleared. `label` names it when that fails. */
  async function save(next: Record<string, boolean>, name: string, label: string): Promise<void> {
    if (saving.value) return;
    saving.value = `${setting}:${name}`;
    try {
      const saved = Object.keys(next).length > 0
        ? await chat.updateSettings({ [setting]: next })
        : await chat.updateSettings({}, { clear: [setting] });
      if (!saved) toasts.failed(chat.error?.message ?? `${label} could not be switched`);
    } finally {
      saving.value = '';
    }
  }

  return { switches, saving, isSaving, save };
}
