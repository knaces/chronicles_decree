<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import { Button, Card, Checkbox, Fieldset, InputText, Message, Select, Skeleton } from 'openvue';
import { useSessionStore, useSettingsStore } from '@/stores';
import type { JsonObject } from '@/contracts/common';
import type { ProfileConfigResponse } from '@/contracts/wire.generated';
import { useSettingsDraftGuard } from '@/composables/useSettingsDraftGuard';
import SeedBadge from '@/components/settings/SeedBadge.vue';
import ErrorAlert from '@/components/settings/ErrorAlert.vue';
import SettingsEditorShell from '@/components/settings/SettingsEditorShell.vue';
import { useGroupApi } from '@/components/settings/useGroupApi';
import {
  deepEqual,
  parseOptionalNumber,
  validateCompressionDraft,
} from '@/components/settings/settings-helpers';

// Compression page (Profile): server-side compression opt-in, allowed
// server options, and scan thresholds from the profile `compression.*`
// settings section. Server compression policy is admin-only.

interface CompressionDraft {
  use_server: boolean;
  server_profile: string;
  server_rate: string;
  keep_turns: string;
  min_chars: string;
}

type NumericKey = 'server_rate' | 'keep_turns' | 'min_chars';

const PROFILE_OPTIONS = [
  { label: 'Off', value: 'off' },
  { label: 'Light', value: 'light' },
  { label: 'Balanced', value: 'balanced' },
  { label: 'Strong', value: 'strong' },
  { label: 'Custom', value: 'custom' },
];

const NUMERIC_FIELDS: ReadonlyArray<{
  key: NumericKey;
  label: string;
  integer: boolean;
  min: number;
  max?: number;
  step: string;
}> = [
  { key: 'server_rate', label: 'Server rate', integer: false, min: 0, max: 1, step: '0.05' },
  { key: 'keep_turns', label: 'Keep turns', integer: true, min: 0, step: '1' },
  { key: 'min_chars', label: 'Min chars', integer: true, min: 0, step: '1' },
];

const settings = useSettingsStore();
const session = useSessionStore();

function fromValues(values: Record<string, unknown>): CompressionDraft {
  const text = (value: unknown): string => (typeof value === 'string' ? value : '');
  const num = (value: unknown): string =>
    typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
  return {
    use_server: values.use_server === true,
    server_profile: text(values.server_profile) || 'balanced',
    server_rate: num(values.server_rate),
    keep_turns: num(values.keep_turns),
    min_chars: num(values.min_chars),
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
  const serverRate = parseOptionalNumber(draft.server_rate, { min: 0, max: 1 });
  const keep = parseOptionalNumber(draft.keep_turns, { integer: true, min: 0 });
  const minChars = parseOptionalNumber(draft.min_chars, { integer: true, min: 0 });
  return {
    server_rate: serverRate.ok ? serverRate.value : null,
    keep_turns: keep.ok ? keep.value : null,
    min_chars: minChars.ok ? minChars.value : null,
  };
});

const validationErrors = computed(() => [
  ...new Set([...Object.values(fieldErrors.value), ...validateCompressionDraft(parsedValues.value)]),
]);

function buildPatch(): JsonObject {
  const patch: JsonObject = {};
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
  <SettingsEditorShell
    :dirty="dirty"
    :saving="api.saving.value"
    :error="api.error.value"
    :conflict="api.conflict.value"
    :can-save="validationErrors.length === 0"
    save-label="Save compression settings"
    error-title="Compression settings error"
    @save="save"
    @cancel="discardDraft"
    @retry="save"
    @reload="reload"
    @overwrite="overwrite"
  >
    <div v-if="loading" class="u-col u-gap-2" aria-busy="true" aria-label="Loading compression settings">
      <Skeleton width="30%" height="1rem" />
      <Skeleton width="100%" height="10rem" border-radius="8px" />
    </div>
    <template v-else>
      <Message severity="info" :closable="false">
        Compression runs server-side (LLMLingua-2 companion when available, otherwise the pure-Go
        heuristic). These profile settings opt this profile in and tune scan thresholds within
        admin policy; server compression policy is admin-only.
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
      <ErrorAlert :error="defaultsError" title="Seed reset error" />

      <Card>
        <template #title>Compression settings</template>
        <template #content>
          <div class="u-col u-gap-3">
            <Fieldset legend="Server compression (within admin policy)">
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
                  <div v-for="field in NUMERIC_FIELDS" :key="field.key" class="u-col u-gap-1">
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
                      <template v-if="field.key === 'server_rate'">
                        Compression rate between 0 and 1 (custom profile only).
                      </template>
                      <template v-else-if="field.key === 'keep_turns'">
                        Newest turns always skipped by the compression scan.
                      </template>
                      <template v-else>
                        Minimum turn length scanned for compression.
                      </template>
                    </small>
                    <small v-if="fieldErrors[field.key]" class="field-error" role="alert">
                      {{ fieldErrors[field.key] }}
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

          </div>
        </template>
      </Card>
    </template>
  </SettingsEditorShell>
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
