<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import { Button, Card, Checkbox, Fieldset, InputText, Message, Select, Skeleton } from 'openvue';
import { useSessionStore, useSettingsStore } from '@/stores';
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
  validateCompressionDraft,
} from '@/components/settings/settings-helpers';

// Compression page (Profile): browser-worker compression and opt-in server
// compression knobs from the profile `compression.*` settings section. Server
// compression policy is admin-only.

interface CompressionDraft {
  enabled: boolean;
  profile: string;
  rate: string;
  keep_turns: string;
  min_chars: string;
  chunk_size: string;
  chunk_overlap: string;
  model: string;
  quantize: string;
  use_server: boolean;
  server_profile: string;
  server_rate: string;
}

type NumericKey = 'rate' | 'keep_turns' | 'min_chars' | 'chunk_size' | 'chunk_overlap' | 'server_rate';

const PROFILE_OPTIONS = [
  { label: 'Off', value: 'off' },
  { label: 'Light', value: 'light' },
  { label: 'Balanced', value: 'balanced' },
  { label: 'Strong', value: 'strong' },
  { label: 'Custom', value: 'custom' },
];

const QUANTIZE_OPTIONS = [
  { label: 'Auto', value: 'auto' },
  { label: 'INT8', value: 'int8' },
  { label: 'FP16', value: 'fp16' },
];

const NUMERIC_FIELDS: ReadonlyArray<{
  key: NumericKey;
  label: string;
  integer: boolean;
  min: number;
  max?: number;
  step: string;
}> = [
  { key: 'rate', label: 'Rate', integer: false, min: 0, max: 1, step: '0.05' },
  { key: 'keep_turns', label: 'Keep turns', integer: true, min: 0, step: '1' },
  { key: 'min_chars', label: 'Min chars', integer: true, min: 0, step: '1' },
  { key: 'chunk_size', label: 'Chunk size', integer: true, min: 1, step: '1' },
  { key: 'chunk_overlap', label: 'Chunk overlap (%)', integer: true, min: 0, max: 100, step: '1' },
  { key: 'server_rate', label: 'Server rate', integer: false, min: 0, max: 1, step: '0.05' },
];

const settings = useSettingsStore();
const session = useSessionStore();

function fromValues(values: Record<string, unknown>): CompressionDraft {
  const text = (value: unknown): string => (typeof value === 'string' ? value : '');
  const num = (value: unknown): string =>
    typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
  return {
    enabled: values.enabled !== false,
    profile: text(values.profile) || 'balanced',
    rate: num(values.rate),
    keep_turns: num(values.keep_turns),
    min_chars: num(values.min_chars),
    chunk_size: num(values.chunk_size),
    chunk_overlap: num(values.chunk_overlap),
    model: text(values.model),
    quantize: text(values.quantize) || 'auto',
    use_server: values.use_server === true,
    server_profile: text(values.server_profile) || 'balanced',
    server_rate: num(values.server_rate),
  };
}

const baseline = ref<CompressionDraft>(fromValues({}));
const draft = reactive<CompressionDraft>(fromValues({}));
const attempted = ref(false);

function adoptFrom(values: Record<string, unknown>): void {
  const next = fromValues(values);
  baseline.value = next;
  Object.assign(draft, next);
}

function sectionOf(response: ProfileConfigResponse): Record<string, unknown> {
  const section = response.values?.compression;
  return section && typeof section === 'object' && !Array.isArray(section)
    ? (section as Record<string, unknown>)
    : {};
}

const dirty = computed(() => !deepEqual(draft, baseline.value));

const api = useGroupApi<ProfileConfigResponse>({
  errorKey: 'compressionSettings',
  apply: async (patch) => {
    const res = await settings.saveCompressionSettings(patch);
    if (res) adoptFrom(sectionOf(res));
    return res;
  },
  reload: () => settings.loadCore(),
});
const defaultsError = computed(() => settings.errorFor('defaults'));

watch(
  () => settings.compressionSettings?.values,
  (values) => {
    if (values && !dirty.value && !api.saving.value) {
      adoptFrom(values as unknown as Record<string, unknown>);
    }
  },
  { immediate: true, deep: true },
);

const fieldErrors = computed<Record<string, string>>(() => {
  const errors: Record<string, string> = {};
  for (const field of NUMERIC_FIELDS) {
    const parsed = parseOptionalNumber(draft[field.key], {
      integer: field.integer,
      min: field.min,
      max: field.max,
      label: field.label,
    });
    if (!parsed.ok) errors[field.key] = parsed.error;
  }
  return errors;
});

const parsedValues = computed(() => {
  const rate = parseOptionalNumber(draft.rate, { min: 0, max: 1 });
  const keep = parseOptionalNumber(draft.keep_turns, { integer: true, min: 0 });
  const minChars = parseOptionalNumber(draft.min_chars, { integer: true, min: 0 });
  const chunkSize = parseOptionalNumber(draft.chunk_size, { integer: true, min: 1 });
  const overlap = parseOptionalNumber(draft.chunk_overlap, { integer: true, min: 0, max: 100 });
  const serverRate = parseOptionalNumber(draft.server_rate, { min: 0, max: 1 });
  return {
    rate: rate.ok ? rate.value : null,
    keep_turns: keep.ok ? keep.value : null,
    min_chars: minChars.ok ? minChars.value : null,
    chunk_size: chunkSize.ok ? chunkSize.value : null,
    chunk_overlap: overlap.ok ? overlap.value : null,
    server_rate: serverRate.ok ? serverRate.value : null,
  };
});

const validationErrors = computed(() => [
  ...new Set([...Object.values(fieldErrors.value), ...validateCompressionDraft(parsedValues.value)]),
]);

function buildPatch(): JsonObject {
  const patch: JsonObject = {};
  if (draft.enabled !== baseline.value.enabled) patch.enabled = draft.enabled;
  if (draft.profile !== baseline.value.profile) patch.profile = draft.profile;
  if (draft.quantize !== baseline.value.quantize) patch.quantize = draft.quantize;
  if (draft.model !== baseline.value.model) {
    patch.model = draft.model.trim().length > 0 ? draft.model.trim() : null;
  }
  if (draft.use_server !== baseline.value.use_server) patch.use_server = draft.use_server;
  if (draft.server_profile !== baseline.value.server_profile) {
    patch.server_profile = draft.server_profile;
  }
  for (const field of NUMERIC_FIELDS) {
    if (draft[field.key] === baseline.value[field.key]) continue;
    const parsed = parseOptionalNumber(draft[field.key], {
      integer: field.integer,
      min: field.min,
      max: field.max,
    });
    if (parsed.ok) patch[field.key] = parsed.value;
  }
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
  const current = settings.compressionSettings?.values;
  if (current) adoptFrom(current as unknown as Record<string, unknown>);
}

async function overwrite(): Promise<void> {
  if (!dirty.value || validationErrors.value.length > 0) return;
  const patch = buildPatch();
  if (Object.keys(patch).length === 0) return;
  await api.overwrite(patch);
}

async function resetField(field: keyof CompressionDraft): Promise<void> {
  if (api.saving.value) return;
  const res = await settings.reapplyDefaults(undefined, [`compression.${field}`]);
  if (res) {
    const current = settings.compressionSettings?.values;
    if (current) adoptFrom(current as unknown as Record<string, unknown>);
  }
}

const loading = computed(() => !settings.compressionSettings && settings.loading);
useSettingsDraftGuard({
  id: 'compression',
  label: 'Compression settings',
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
    <div v-if="loading" class="u-col u-gap-2" aria-busy="true" aria-label="Loading compression settings">
      <Skeleton width="30%" height="1rem" />
      <Skeleton width="100%" height="10rem" border-radius="8px" />
    </div>
    <template v-else>
      <Message severity="info" :closable="false">
        These are profile-level compression settings: browser worker defaults, model knobs, and
        opt-in server compression within the admin scope. Server compression policy is admin-only.
        <template v-if="session.isAdmin">
          <RouterLink to="/settings/compression-server" style="margin-left: 0.35rem">
            Open Compression server settings
          </RouterLink>
        </template>
      </Message>
      <Message v-if="!settings.compressionSettings" severity="warn" :closable="false">
        Compression settings have not loaded yet.
        <Button label="Retry" size="small" severity="secondary" text @click="reload" />
      </Message>
      <ConflictBanner :visible="api.conflict.value" :busy="api.saving.value" @reload="reload" @overwrite="overwrite" />
      <ErrorAlert :error="api.error.value" title="Compression settings error" :retry-label="dirty ? 'Retry save' : ''" @retry="save" />
      <ErrorAlert :error="defaultsError" title="Seed reset error" />

      <Card>
        <template #title>Compression settings</template>
        <template #content>
          <div class="u-col u-gap-3">
            <Fieldset legend="General">
              <div class="u-col u-gap-3">
                <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                  <label for="compression-enabled" class="u-flex u-gap-2" style="align-items: center">
                    <Checkbox
                      input-id="compression-enabled"
                      :model-value="draft.enabled"
                      binary
                      @update:model-value="(value: unknown) => { draft.enabled = Boolean(value); }"
                    />
                    Enable compression
                  </label>
                  <SeedBadge
                    :entry="settings.provenanceFor('compression.enabled')"
                    field-label="Enable compression"
                    :busy="api.saving.value"
                    @reset="resetField('enabled')"
                  />
                </div>
                <div class="u-grid-fields">
                  <div class="u-col u-gap-1">
                    <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                      <label for="compression-profile">Profile</label>
                      <SeedBadge
                        :entry="settings.provenanceFor('compression.profile')"
                        field-label="Profile"
                        :busy="api.saving.value"
                        @reset="resetField('profile')"
                      />
                    </div>
                    <Select
                      input-id="compression-profile"
                      :model-value="draft.profile"
                      :options="PROFILE_OPTIONS"
                      option-label="label"
                      option-value="value"
                      style="width: 100%"
                      @update:model-value="(value: string | null | undefined) => { draft.profile = value || 'balanced'; }"
                    />
                  </div>
                  <div class="u-col u-gap-1">
                    <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                      <label for="compression-model">Browser model</label>
                      <SeedBadge
                        :entry="settings.provenanceFor('compression.model')"
                        field-label="Browser model"
                        :busy="api.saving.value"
                        @reset="resetField('model')"
                      />
                    </div>
                    <InputText
                      id="compression-model"
                      v-model="draft.model"
                      placeholder="Default model"
                      style="width: 100%"
                    />
                  </div>
                  <div class="u-col u-gap-1">
                    <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                      <label for="compression-quantize">Quantize</label>
                      <SeedBadge
                        :entry="settings.provenanceFor('compression.quantize')"
                        field-label="Quantize"
                        :busy="api.saving.value"
                        @reset="resetField('quantize')"
                      />
                    </div>
                    <Select
                      input-id="compression-quantize"
                      :model-value="draft.quantize"
                      :options="QUANTIZE_OPTIONS"
                      option-label="label"
                      option-value="value"
                      style="width: 100%"
                      @update:model-value="(value: string | null | undefined) => { draft.quantize = value || 'auto'; }"
                    />
                  </div>
                </div>
                <div class="u-grid-fields">
                  <div v-for="field in NUMERIC_FIELDS.filter((entry) => entry.key !== 'server_rate')" :key="field.key" class="u-col u-gap-1">
                    <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                      <label :for="`compression-${field.key}`">{{ field.label }}</label>
                      <SeedBadge
                        :entry="settings.provenanceFor(`compression.${field.key}`)"
                        :field-label="field.label"
                        :busy="api.saving.value"
                        @reset="resetField(field.key)"
                      />
                    </div>
                    <InputText
                      :id="`compression-${field.key}`"
                      v-model="draft[field.key]"
                      type="number"
                      :min="field.min"
                      :max="field.max"
                      :step="field.step"
                      :invalid="attempted && Boolean(fieldErrors[field.key])"
                      style="width: 100%"
                    />
                    <small class="u-muted">
                      <template v-if="field.key === 'rate'">Compression rate between 0 and 1.</template>
                      <template v-else-if="field.key === 'chunk_overlap'">Percentage of chunk size (0-100).</template>
                    </small>
                    <small v-if="fieldErrors[field.key]" class="field-error" role="alert">
                      {{ fieldErrors[field.key] }}
                    </small>
                  </div>
                </div>
              </div>
            </Fieldset>

            <Fieldset legend="Server compression (within admin scope)">
              <div class="u-col u-gap-3">
                <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                  <label for="compression-use-server" class="u-flex u-gap-2" style="align-items: center">
                    <Checkbox
                      input-id="compression-use-server"
                      :model-value="draft.use_server"
                      binary
                      @update:model-value="(value: unknown) => { draft.use_server = Boolean(value); }"
                    />
                    Use server compression when allowed
                  </label>
                  <SeedBadge
                    :entry="settings.provenanceFor('compression.use_server')"
                    field-label="Use server compression"
                    :busy="api.saving.value"
                    @reset="resetField('use_server')"
                  />
                </div>
                <div class="u-grid-fields">
                  <div class="u-col u-gap-1">
                    <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                      <label for="compression-server-profile">Server profile</label>
                      <SeedBadge
                        :entry="settings.provenanceFor('compression.server_profile')"
                        field-label="Server profile"
                        :busy="api.saving.value"
                        @reset="resetField('server_profile')"
                      />
                    </div>
                    <Select
                      input-id="compression-server-profile"
                      :model-value="draft.server_profile"
                      :options="PROFILE_OPTIONS"
                      option-label="label"
                      option-value="value"
                      style="width: 100%"
                      @update:model-value="(value: string | null | undefined) => { draft.server_profile = value || 'balanced'; }"
                    />
                  </div>
                  <div class="u-col u-gap-1">
                    <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                      <label for="compression-server-rate">Server rate</label>
                      <SeedBadge
                        :entry="settings.provenanceFor('compression.server_rate')"
                        field-label="Server rate"
                        :busy="api.saving.value"
                        @reset="resetField('server_rate')"
                      />
                    </div>
                    <InputText
                      id="compression-server-rate"
                      v-model="draft.server_rate"
                      type="number"
                      min="0"
                      max="1"
                      step="0.05"
                      placeholder="0 - 1"
                      :invalid="attempted && Boolean(fieldErrors.server_rate)"
                      style="width: 100%"
                    />
                    <small v-if="fieldErrors.server_rate" class="field-error" role="alert">
                      {{ fieldErrors.server_rate }}
                    </small>
                  </div>
                </div>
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
                label="Save compression settings"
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
              <span class="u-muted" style="font-size: 0.8rem">{{ dirty ? 'Unsaved changes' : 'Saved' }}</span>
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
