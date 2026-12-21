<script setup lang="ts">
// Settings > Appearance: theme mode (system/light/dark) persisted immediately
// to ui.prefs.theme. The uiState store applies it through the existing
// color-mode bridge watcher; no other preferences live here.
import { computed, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UFormField from '@nuxt/ui/components/FormField.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import { useUiStateStore } from '@/stores';
import type { ThemePreference } from '@/stores';
import type { UiError } from '@/stores';

const THEME_OPTIONS: Array<{ label: string; value: ThemePreference }> = [
  { label: 'System', value: 'system' },
  { label: 'Light', value: 'light' },
  { label: 'Dark', value: 'dark' },
];

const uiState = useUiStateStore();
const saving = ref(false);
const saveError = ref<UiError | null>(null);
const theme = computed<ThemePreference>(() => uiState.prefs.theme);

function normalizeTheme(value: unknown): ThemePreference {
  if (value === 'light' || value === 'dark' || value === 'system') return value;
  return 'system';
}

async function onThemeChange(value: unknown): Promise<void> {
  const next = normalizeTheme(value);
  if (next === theme.value || saving.value) return;
  saving.value = true;
  saveError.value = null;
  try {
    const ok = await uiState.setPref('theme', next);
    if (!ok) {
      saveError.value =
        uiState.errorFor('ui.prefs', 'theme', 'ui') ?? {
          message: 'Failed to save theme preference.',
          code: 'ui_state',
        };
    }
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div
    data-settings-appearance
    class="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-3 sm:p-4"
  >
    <UCard data-appearance-card class="shrink-0">
      <template #header>
        <h2 class="m-0 text-base font-semibold text-highlighted">Appearance</h2>
      </template>

      <div class="flex flex-col gap-3">
        <UAlert
          v-if="saveError"
          data-appearance-error
          color="error"
          variant="subtle"
          :title="saveError.message"
          :description="saveError.requestId ? `Request ID: ${saveError.requestId}` : undefined"
          role="alert"
        />
        <UFormField
          label="Theme mode"
          name="appearance-theme"
          help="Applies immediately and is stored in your profile preferences; no Save is needed."
          class="max-w-sm"
        >
          <USelect
            data-appearance-theme
            :model-value="theme"
            :items="THEME_OPTIONS"
            :disabled="saving"
            aria-label="Theme mode"
            class="w-full"
            @update:model-value="onThemeChange"
          />
        </UFormField>
      </div>
    </UCard>
  </div>
</template>
