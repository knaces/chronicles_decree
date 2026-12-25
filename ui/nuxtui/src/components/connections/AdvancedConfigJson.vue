<script setup lang="ts">
// Advanced raw JSON editor for the Defaults tab: textarea editing
// the tab-owned sparse stored draft. Valid JSON is checked through
// normalizeAdvancedProfileJson and replaces the draft; invalid JSON or
// unknown/foreign paths show inline errors and block Save via the controller's
// local errors. Text syncs when fields/reset change the draft.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import FormField from '@/components/container/FormField.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import { errorMessage } from '@/shared/errors';
import { normalizeAdvancedProfileJson } from '@/stores';
import { jsonEqual, isRecord } from '@/stores/helpers';
import { formatConfigDraftJson } from '@/components/config-form/config-form-helpers';
import type { ProfileConfigFormController } from '@/composables/use-profile-config-form';

const props = defineProps<{
  form: ProfileConfigFormController;
}>();

const text = ref(formatConfigDraftJson(props.form.value));
const errors = ref<string[]>([]);

function setErrors(next: string[]): void {
  const changed =
    next.length !== errors.value.length ||
    next.some((entry, index) => entry !== errors.value[index]);
  if (!changed) return;
  errors.value = [...next];
  props.form.setLocalErrors('advanced', next);
}

function textMatchesDraft(raw: string, draft: Record<string, unknown>): boolean {
  try {
    const parsed = JSON.parse(raw) as unknown;
    const normalized = normalizeAdvancedProfileJson(props.form.tab, parsed);
    return normalized.ok && jsonEqual(normalized.value, draft);
  } catch {
    return false;
  }
}

function syncFromDraft(next: Record<string, unknown>): void {
  const draft = isRecord(next) ? next : {};
  if (textMatchesDraft(text.value, draft)) {
    setErrors([]);
    return;
  }
  text.value = formatConfigDraftJson(draft);
  setErrors([]);
}

watch(
  () => props.form.value,
  (next) => {
    syncFromDraft(isRecord(next) ? next : {});
  },
  { immediate: true },
);

watch(
  () => props.form.syncToken,
  () => {
    syncFromDraft(isRecord(props.form.value) ? props.form.value : {});
  },
);

function onInput(value: unknown): void {
  const next = value === null || value === undefined ? '' : String(value);
  text.value = next;
  let parsed: unknown;
  try {
    parsed = JSON.parse(next);
  } catch (error) {
    const message = errorMessage(error);
    setErrors([`Invalid JSON: ${message}`]);
    return;
  }
  const result = normalizeAdvancedProfileJson(props.form.tab, parsed);
  if (!result.ok) {
    setErrors(result.errors.length > 0 ? result.errors : ['Invalid Advanced JSON.']);
    return;
  }
  setErrors([]);
  if (!jsonEqual(result.value, props.form.value)) {
    props.form.replaceDraft(result.value);
  }
}

const errorText = computed(() => errors.value.join('; '));

onBeforeUnmount(() => {
  if (errors.value.length > 0) props.form.setLocalErrors('advanced', []);
});
</script>

<template>
  <div data-profile-advanced class="flex min-w-0 flex-col gap-2">
    <FormField
      label="Settings of this page as JSON"
      help="Only what differs from the shipped settings. Settings of other pages are refused."
      :error="errorText || undefined"
      class="min-w-0"
    >
      <UTextarea
        data-profile-advanced-json
        :model-value="text"
        :rows="10"
        placeholder="{}"
        spellcheck="false"
        :disabled="props.form.saving"
        class="w-full font-mono text-meta"
        @update:model-value="onInput"
      />
      <template v-if="errorText" #error>
        <p data-profile-advanced-error role="alert" class="m-0 text-xs wrap-anywhere">{{ errorText }}</p>
      </template>
    </FormField>
  </div>
</template>
