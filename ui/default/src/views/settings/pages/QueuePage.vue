<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { Button, Card, Checkbox, Fieldset, InputText, Message, Skeleton } from 'openvue';
import { useSettingsStore } from '@/stores';
import type { JsonObject } from '@/contracts/common';
import type { ProfileConfigResponse } from '@/contracts/wire.generated';
import { useSettingsDraftGuard } from '@/composables/useSettingsDraftGuard';
import SeedBadge from '@/components/settings/SeedBadge.vue';
import ConflictBanner from '@/components/settings/ConflictBanner.vue';
import ErrorAlert from '@/components/settings/ErrorAlert.vue';
import { useGroupApi } from '@/components/settings/useGroupApi';
import {
  deepEqual,
  parseOptionalNumber,
  validateQueueDraft,
} from '@/components/settings/settings-helpers';

// Queue page: job admission caps and adaptive pool settings (`generation.*`)
// with per-field seed badges, per-field reset, inline validation, and conflict
// handling.

interface QueueDraft {
  api_slots: string;
  connection_slots: string;
  max_global_jobs: string;
  max_chat_jobs: string;
  adaptive_enabled: boolean;
  adaptive_min_concurrency: string;
  adaptive_pool_max: string;
  adaptive_increment_timer_secs: string;
  adaptive_initial_cooldown_secs: string;
  adaptive_max_cooldown_secs: string;
  adaptive_max_retry_wait_secs: string;
  adaptive_max_attempts: string;
}

type NumericQueueKey = Exclude<keyof QueueDraft, 'adaptive_enabled'>;

const NUMERIC_FIELDS: ReadonlyArray<{
  key: NumericQueueKey;
  apiKey: string;
  provenancePath: string;
  label: string;
  min: number;
  adaptive: boolean;
}> = [
  { key: 'api_slots', apiKey: 'api_slots', provenancePath: 'generation.api_slots', label: 'API slots', min: 1, adaptive: false },
  { key: 'connection_slots', apiKey: 'connection_slots', provenancePath: 'generation.connection_slots', label: 'Connection slots', min: 1, adaptive: false },
  { key: 'max_global_jobs', apiKey: 'max_global_jobs', provenancePath: 'generation.max_global_jobs', label: 'Max global jobs', min: 1, adaptive: false },
  { key: 'max_chat_jobs', apiKey: 'max_chat_jobs', provenancePath: 'generation.max_chat_jobs', label: 'Max chat jobs per chat', min: 1, adaptive: false },
  { key: 'adaptive_min_concurrency', apiKey: 'min_concurrency', provenancePath: 'generation.adaptive.min_concurrency', label: 'Min concurrency', min: 1, adaptive: true },
  { key: 'adaptive_pool_max', apiKey: 'pool_max', provenancePath: 'generation.adaptive.pool_max', label: 'Pool max', min: 1, adaptive: true },
  { key: 'adaptive_increment_timer_secs', apiKey: 'increment_timer_secs', provenancePath: 'generation.adaptive.increment_timer_secs', label: 'Increment timer (secs)', min: 1, adaptive: true },
  { key: 'adaptive_initial_cooldown_secs', apiKey: 'initial_cooldown_secs', provenancePath: 'generation.adaptive.initial_cooldown_secs', label: 'Initial cooldown (secs)', min: 0, adaptive: true },
  { key: 'adaptive_max_cooldown_secs', apiKey: 'max_cooldown_secs', provenancePath: 'generation.adaptive.max_cooldown_secs', label: 'Max cooldown (secs)', min: 0, adaptive: true },
  { key: 'adaptive_max_retry_wait_secs', apiKey: 'max_retry_wait_secs', provenancePath: 'generation.adaptive.max_retry_wait_secs', label: 'Max retry wait (secs)', min: 0, adaptive: true },
  { key: 'adaptive_max_attempts', apiKey: 'max_attempts', provenancePath: 'generation.adaptive.max_attempts', label: 'Max attempts', min: 1, adaptive: true },
];

const settings = useSettingsStore();

function fromValues(values: Record<string, unknown>): QueueDraft {
  const text = (value: unknown): string =>
    typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
  const adaptive =
    values.adaptive && typeof values.adaptive === 'object' && !Array.isArray(values.adaptive)
      ? (values.adaptive as Record<string, unknown>)
      : {};
  const draft: QueueDraft = {
    api_slots: text(values.api_slots),
    connection_slots: text(values.connection_slots),
    max_global_jobs: text(values.max_global_jobs),
    max_chat_jobs: text(values.max_chat_jobs),
    adaptive_enabled: adaptive.enabled !== false,
    adaptive_min_concurrency: text(adaptive.min_concurrency),
    adaptive_pool_max: text(adaptive.pool_max),
    adaptive_increment_timer_secs: text(adaptive.increment_timer_secs),
    adaptive_initial_cooldown_secs: text(adaptive.initial_cooldown_secs),
    adaptive_max_cooldown_secs: text(adaptive.max_cooldown_secs),
    adaptive_max_retry_wait_secs: text(adaptive.max_retry_wait_secs),
    adaptive_max_attempts: text(adaptive.max_attempts),
  };
  return draft;
}

const baseline = ref<QueueDraft>(fromValues({}));
const draft = reactive<QueueDraft>(fromValues({}));
const attempted = ref(false);

function adoptFrom(values: Record<string, unknown>): void {
  const next = fromValues(values);
  baseline.value = next;
  Object.assign(draft, next);
}

function sectionOf(response: ProfileConfigResponse): Record<string, unknown> {
  const section = response.values?.generation;
  return section && typeof section === 'object' && !Array.isArray(section)
    ? (section as Record<string, unknown>)
    : {};
}

const dirty = computed(() => !deepEqual(draft, baseline.value));

const api = useGroupApi<ProfileConfigResponse>({
  errorKey: 'queueSettings',
  apply: async (patch) => {
    const res = await settings.saveQueueSettings(patch);
    if (res) adoptFrom(sectionOf(res));
    return res;
  },
  reload: () => settings.loadCore(),
});
const defaultsError = computed(() => settings.errorFor('defaults'));

watch(
  () => settings.queueSettings?.values,
  (values) => {
    if (values && !dirty.value && !api.saving.value) adoptFrom(values as unknown as Record<string, unknown>);
  },
  { immediate: true, deep: true },
);

const numericErrors = computed<Record<string, string>>(() => {
  const errors: Record<string, string> = {};
  for (const field of NUMERIC_FIELDS) {
    const outcome = parseOptionalNumber(draft[field.key], {
      integer: true,
      min: field.min,
      label: field.label,
    });
    if (!outcome.ok) errors[field.key] = outcome.error;
  }
  return errors;
});

const payloadValues = computed<Record<string, unknown>>(() => {
  const out: Record<string, unknown> = { adaptive: { enabled: draft.adaptive_enabled } };
  for (const field of NUMERIC_FIELDS) {
    const parsed = parseOptionalNumber(draft[field.key], { integer: true, min: field.min });
    const value = parsed.ok ? parsed.value : undefined;
    if (field.adaptive) {
      (out.adaptive as Record<string, unknown>)[field.apiKey] = value;
    } else {
      out[field.key] = value;
    }
  }
  return out;
});

const validationErrors = computed(() => {
  const base = validateQueueDraft(payloadValues.value);
  return [...new Set([...Object.values(numericErrors.value), ...base])];
});

function buildPatch(): JsonObject {
  const patch: JsonObject = {};
  const adaptive: JsonObject = {};
  for (const field of NUMERIC_FIELDS) {
    if (draft[field.key] === baseline.value[field.key]) continue;
    const parsed = parseOptionalNumber(draft[field.key], { integer: true, min: field.min });
    if (!parsed.ok) continue;
    if (field.adaptive) adaptive[field.apiKey] = parsed.value;
    else patch[field.key] = parsed.value;
  }
  if (draft.adaptive_enabled !== baseline.value.adaptive_enabled) {
    adaptive.enabled = draft.adaptive_enabled;
  }
  if (Object.keys(adaptive).length > 0) patch.adaptive = adaptive;
  return patch;
}

async function save(): Promise<boolean> {
  attempted.value = true;
  if (!dirty.value || validationErrors.value.length > 0 || api.saving.value) return false;
  const patch = buildPatch();
  if (Object.keys(patch).length === 0) return false;
  const res = await api.submit(patch);
  return res !== null;
}

function discardDraft(): void {
  Object.assign(draft, baseline.value);
}

async function reload(): Promise<void> {
  await api.reload();
  const current = settings.queueSettings?.values;
  if (current) adoptFrom(current as unknown as Record<string, unknown>);
}

async function overwrite(): Promise<void> {
  if (!dirty.value || validationErrors.value.length > 0) return;
  const patch = buildPatch();
  if (Object.keys(patch).length === 0) return;
  await api.overwrite(patch);
}

async function resetField(path: string): Promise<void> {
  if (api.saving.value) return;
  const res = await settings.reapplyDefaults(undefined, [path]);
  if (res) {
    const current = settings.queueSettings?.values;
    if (current) adoptFrom(current as unknown as Record<string, unknown>);
  }
}

const loading = computed(() => !settings.queueSettings && settings.loading);
useSettingsDraftGuard({
  id: 'queue',
  label: 'Queue settings',
  dirty: () => dirty.value,
  save,
  discard: discardDraft,
});
onMounted(() => {
  void settings.ensureLoaded();
});
</script>

<template>
  <div class="u-col u-gap-3">
    <div v-if="loading" class="u-col u-gap-2" aria-busy="true" aria-label="Loading queue settings">
      <Skeleton width="30%" height="1rem" />
      <Skeleton width="100%" height="12rem" border-radius="8px" />
    </div>
    <template v-else>
      <Message v-if="!settings.queueSettings" severity="warn" :closable="false">
        Queue settings have not loaded yet.
        <Button label="Retry" size="small" severity="secondary" text @click="reload" />
      </Message>
      <ConflictBanner :visible="api.conflict.value" :busy="api.saving.value" @reload="reload" @overwrite="overwrite" />
      <ErrorAlert :error="api.error.value" title="Queue settings error" :retry-label="dirty ? 'Retry save' : ''" @retry="save" />
      <ErrorAlert :error="defaultsError" title="Seed reset error" />

      <Card>
        <template #title>Job admission caps</template>
        <template #content>
          <div class="u-col u-gap-3">
            <Fieldset legend="Concurrency and queue limits">
              <div class="u-grid-fields">
                <div
                  v-for="field in NUMERIC_FIELDS.filter((entry) => !entry.adaptive)"
                  :key="field.key"
                  class="u-col u-gap-1"
                >
                  <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                    <label :for="`queue-${field.key}`">{{ field.label }}</label>
                    <SeedBadge
                      :entry="settings.provenanceFor(field.provenancePath)"
                      :field-label="field.label"
                      :busy="api.saving.value"
                      @reset="resetField(field.provenancePath)"
                    />
                  </div>
                  <InputText
                    :id="`queue-${field.key}`"
                    v-model="draft[field.key]"
                    type="number"
                    :min="field.min"
                    step="1"
                    :invalid="attempted && Boolean(numericErrors[field.key])"
                    :aria-invalid="attempted && Boolean(numericErrors[field.key])"
                    :aria-describedby="numericErrors[field.key] ? `queue-${field.key}-error` : undefined"
                    style="width: 100%"
                  />
                  <small v-if="numericErrors[field.key]" :id="`queue-${field.key}-error`" class="field-error" role="alert">
                    {{ numericErrors[field.key] }}
                  </small>
                </div>
              </div>
            </Fieldset>

            <Fieldset legend="Adaptive pool">
              <div class="u-col u-gap-2">
                <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                  <label for="queue-adaptive-enabled" class="u-flex u-gap-2" style="align-items: center">
                    <Checkbox
                      input-id="queue-adaptive-enabled"
                      :model-value="draft.adaptive_enabled"
                      binary
                      @update:model-value="(value: unknown) => { draft.adaptive_enabled = Boolean(value); }"
                    />
                    Adaptive throttling enabled
                  </label>
                  <SeedBadge
                    :entry="settings.provenanceFor('generation.adaptive.enabled')"
                    field-label="Adaptive throttling enabled"
                    :busy="api.saving.value"
                    @reset="resetField('generation.adaptive.enabled')"
                  />
                </div>
                <div class="u-grid-fields">
                  <div
                    v-for="field in NUMERIC_FIELDS.filter((entry) => entry.adaptive)"
                    :key="field.key"
                    class="u-col u-gap-1"
                  >
                    <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                      <label :for="`queue-${field.key}`">{{ field.label }}</label>
                      <SeedBadge
                        :entry="settings.provenanceFor(field.provenancePath)"
                        :field-label="field.label"
                        :busy="api.saving.value"
                        @reset="resetField(field.provenancePath)"
                      />
                    </div>
                    <InputText
                      :id="`queue-${field.key}`"
                      v-model="draft[field.key]"
                      type="number"
                      :min="field.min"
                      step="1"
                      :invalid="attempted && Boolean(numericErrors[field.key])"
                      :aria-invalid="attempted && Boolean(numericErrors[field.key])"
                      style="width: 100%"
                    />
                    <small v-if="numericErrors[field.key]" class="field-error" role="alert">
                      {{ numericErrors[field.key] }}
                    </small>
                  </div>
                </div>
                <small class="u-muted">
                  Adaptive throttling backs off retryable provider failures; admission caps apply
                  across chats and connections when jobs are admitted.
                </small>
              </div>
            </Fieldset>

            <Message
              v-if="attempted && validationErrors.length > 0"
              severity="error"
              :closable="false"
              role="alert"
            >
              <div class="u-col u-gap-1">
                <strong>Fix {{ validationErrors.length }} issue{{ validationErrors.length === 1 ? '' : 's' }} before saving</strong>
                <ul style="margin: 0; padding-left: 1.1rem">
                  <li v-for="issue in validationErrors" :key="issue">{{ issue }}</li>
                </ul>
              </div>
            </Message>

            <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
              <Button
                label="Save queue settings"
                size="small"
                :loading="api.saving.value"
                :disabled="!dirty || api.saving.value || validationErrors.length > 0"
                @click="save"
              />
              <Button
                label="Discard changes"
                size="small"
                severity="secondary"
                text
                :disabled="!dirty || api.saving.value"
                @click="discardDraft"
              />
              <span class="u-muted" style="font-size: 0.8rem">
                {{ dirty ? 'Unsaved changes' : 'Saved' }}
              </span>
            </div>
          </div>
        </template>
      </Card>
    </template>
  </div>
</template>

<style scoped>
.u-grid-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr));
  gap: 0.75rem;
}
.field-error {
  color: var(--p-message-error-color, #dc2626);
  font-size: 0.8rem;
}
</style>
