import { computed, reactive } from 'vue';
import { sync } from '@/sync';
import { useCompressionStore } from './compression';
import { toUiError } from './helpers';
import { selectManualCompression } from './profile-config-core';
import type { ManualCompressionChoice } from './profile-config-core';
import { useSettingsStore } from './settings';
import type { UiError } from './types';

// Manual compression of one text for the user to review, with the first usable
// method of the profile: the server compresses it (server engine or LLM) and
// stores nothing, or the browser engine compresses it here. Saving the result is
// an ordinary edit by the caller.

export type CompressPreviewResult =
  | { ok: true; text: string; model: string }
  | { ok: false; error: UiError };

function choose(settings: ReturnType<typeof useSettingsStore>): ManualCompressionChoice {
  return selectManualCompression({
    values: settings.effectiveValues,
    serverAvailable: settings.serverCompressionAvailable,
    serverReady: settings.serverCompressionReady,
    serverBlock: settings.serverCompressionBlock,
    browserSupported: typeof Worker !== 'undefined' && typeof WebAssembly === 'object',
  });
}

/** Which method a compression would use now, or what to set up. */
export function useManualCompression(): Readonly<ManualCompressionChoice> {
  const settings = useSettingsStore();
  const choice = computed(() => choose(settings));
  // Server readiness changes without any mutation, so a cached "no method" is
  // read again before it is believed for long.
  void settings
    .ensureLoaded()
    .then(() => (choice.value.method === null ? settings.refresh() : undefined))
    .catch(() => undefined);
  return reactive({
    method: computed(() => choice.value.method),
    hint: computed(() => choice.value.hint),
    block: computed(() => choice.value.block),
  }) as Readonly<ManualCompressionChoice>;
}

export async function previewCompression(text: string): Promise<CompressPreviewResult> {
  try {
    const settings = useSettingsStore();
    // Read readiness again: with a stale "server works" the server would move on
    // to a later method and skip a browser engine listed before it.
    await settings.refresh().catch(() => undefined);
    const { method, hint } = choose(settings);
    if (method === null) return { ok: false, error: { code: 'not_configured', message: hint } };
    const out =
      method === 'browser'
        ? await useCompressionStore().compressText(text)
        : await sync.compression.preview({ text });
    return { ok: true, text: out.text, model: out.model };
  } catch (cause) {
    return { ok: false, error: toUiError(cause) };
  }
}

/** Has the stored texts a next prompt could use written again; returns how many. */
export async function compressAgain(): Promise<number> {
  return (await sync.compression.again()).turns;
}
