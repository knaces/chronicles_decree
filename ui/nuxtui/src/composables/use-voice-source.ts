import { computed } from 'vue';
import { useBrowserVoicesStore, useSettingsStore } from '@/stores';

/**
 * Which voice settings a screen shows. Names for a speech service and voices of
 * this browser are different settings: only the ones in use are worth a field,
 * and the service's also while one is set up or a name is already there.
 */
export function useVoiceSource(connectionId?: () => string | undefined) {
  const settings = useSettingsStore();
  const browserVoices = useBrowserVoicesStore();

  const connected = computed(() => {
    const id = connectionId?.() || settings.defaultConnectionForRole('speech.connection_id');
    return settings.connectionById(id)?.type === 'tts';
  });

  return {
    /** The browser reads aloud here. */
    byBrowser: computed(() => settings.loaded && !connected.value && browserVoices.available),
    /** There is a service that could use a name. */
    hasService: computed(
      () => !browserVoices.available || settings.connections.some((entry) => entry.type === 'tts'),
    ),
  };
}
