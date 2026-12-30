import { defineStore } from 'pinia';
import { computed, onScopeDispose, shallowRef } from 'vue';
import { useLocalStorage } from '@vueuse/core';
import { ownKey } from '@/shared/ui-id';

// The voices this browser brings along, and which one speaks for whom. They read
// aloud when no speech connection is set. The choices stay in this browser:
// every device has other voices, and a name from here means nothing to a speech
// service, so it is never written into a card or a server setting.

/** Whom a voice was picked for. */
export type VoiceOwner = 'default' | 'narrator' | `character:${string}` | `universe:${string}` | `chat:${string}`;

const STORAGE_KEY = ownKey('chronicles-browser-voices');
/** Some browsers fill the list late and do not say so. */
const LIST_RETRIES_MS = [250, 1000, 3000];

export const useBrowserVoicesStore = defineStore('browserVoices', () => {
  const synth = (globalThis as { speechSynthesis?: SpeechSynthesis }).speechSynthesis;
  const voices = shallowRef<SpeechSynthesisVoice[]>([]);

  function readVoices(): void {
    const next = synth?.getVoices() ?? [];
    // The list can be empty for a moment while the browser renews it.
    if (next.length > 0) voices.value = next;
  }

  readVoices();
  synth?.addEventListener?.('voiceschanged', readVoices);
  const retries = synth && voices.value.length === 0
    ? LIST_RETRIES_MS.map((delay) => setTimeout(readVoices, delay))
    : [];
  onScopeDispose(() => {
    synth?.removeEventListener?.('voiceschanged', readVoices);
    retries.forEach(clearTimeout);
  });

  /** This browser can speak. */
  const available = computed(() => voices.value.length > 0);

  // --- Choices ------------------------------------------------------------------

  const picked = useLocalStorage<Record<string, string>>(STORAGE_KEY, {});

  /** Id (`voiceURI`) of the voice picked for `owner`; empty when none was. */
  function pickedFor(owner: VoiceOwner): string {
    const id = picked.value[owner];
    return typeof id === 'string' ? id : '';
  }

  /** Pick a voice; an empty id takes the choice back. */
  function pick(owner: VoiceOwner, id: string): void {
    const { [owner]: _previous, ...others } = picked.value;
    picked.value = id ? { ...others, [owner]: id } : others;
  }

  /** The voice with this id, else the browser's own default. */
  function voiceById(id: string): SpeechSynthesisVoice | undefined {
    return (
      (id && voices.value.find((voice) => voice.voiceURI === id)) ||
      voices.value.find((voice) => voice.default) ||
      voices.value[0]
    );
  }

  return { voices, available, pickedFor, pick, voiceById };
});
