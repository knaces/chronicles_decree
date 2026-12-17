<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import {
  Button,
  Card,
  Checkbox,
  Fieldset,
  InputText,
  Message,
  MultiSelect,
  Select,
  Skeleton,
  Tag,
  Textarea,
} from 'openvue';
import { useSettingsStore } from '@/stores';
import type { JsonObject } from '@/contracts/common';
import type { UiError } from '@/stores';
import { useSettingsDraftGuard } from '@/composables/useSettingsDraftGuard';
import ConflictBanner from '@/components/settings/ConflictBanner.vue';
import ErrorAlert from '@/components/settings/ErrorAlert.vue';
import {
  deepEqual,
  isConflictUiError,
  isPlainObject,
  parseOptionalNumber,
} from '@/components/settings/settings-helpers';

// Admin compression-server page: server-owned compression policy stored in
// system config `compression.server.*` with CAS patch, restart-required
// notice, and live compression status from `/admin/status`.

const PROVIDER_OPTIONS = [
  { label: 'Auto', value: 'auto' },
  { label: 'Heuristic', value: 'heuristic' },
  { label: 'LLMlingua2', value: 'llmlingua2' },
];

const QUANTIZE_OPTIONS = [
  { label: 'Auto', value: 'auto' },
  { label: 'INT8', value: 'int8' },
  { label: 'FP16', value: 'fp16' },
];

const PROFILE_OPTIONS = [
  { label: 'Off', value: 'off' },
  { label: 'Light', value: 'light' },
  { label: 'Balanced', value: 'balanced' },
  { label: 'Strong', value: 'strong' },
  { label: 'Custom', value: 'custom' },
];

interface CompressionServerDraft {
  enabled: boolean;
  endpoint: string;
  provider: string;
  model: string;
  quantize: string;
  timeout_secs: string;
  max_per_scan: string;
  drop_consecutive: boolean;
  force_tokens_json: string;
  max_keep_turns: string;
  max_min_chars: string;
  max_chunk_size: string;
  max_chunk_overlap: string;
  allow_opt_out: boolean;
  allowed_profiles: string[];
  custom_rate_min: string;
  custom_rate_max: string;
}

const settings = useSettingsStore();
const draft = reactive<CompressionServerDraft>(fromValues(null));
const baseline = ref<CompressionServerDraft>(fromValues(null));
const attempted = ref(false);
const saving = ref(false);
const conflict = ref(false);
const feedback = ref<string | null>(null);
const loadedOnce = ref(false);

function read(obj: unknown, key: string): unknown {
  return isPlainObject(obj) ? obj[key] : undefined;
}

function fromValues(serverConfig: Record<string, unknown> | null): CompressionServerDraft {
  const server = serverConfig ?? {};
  const limits = isPlainObject(server.limits) ? server.limits : {};
  const scope = isPlainObject(server.scope) ? server.scope : {};
  const num = (value: unknown): string =>
    typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
  const str = (value: unknown): string => (typeof value === 'string' ? value : '');
  return {
    enabled: server.enabled !== false,
    endpoint: str(server.endpoint),
    provider: str(server.provider) || 'auto',
    model: str(server.model),
    quantize: str(server.quantize) || 'auto',
    timeout_secs: num(server.timeout_secs),
    max_per_scan: num(server.max_per_scan),
    drop_consecutive: server.drop_consecutive !== false,
    force_tokens_json: JSON.stringify(Array.isArray(server.force_tokens) ? server.force_tokens : [], null, 2),
    max_keep_turns: num(limits.max_keep_turns),
    max_min_chars: num(limits.max_min_chars),
    max_chunk_size: num(limits.max_chunk_size),
    max_chunk_overlap: num(limits.max_chunk_overlap),
    allow_opt_out: scope.allow_opt_out !== false,
    allowed_profiles: Array.isArray(scope.allowed_profiles)
      ? scope.allowed_profiles.filter((entry): entry is string => typeof entry === 'string')
      : [],
    custom_rate_min: num(scope.custom_rate_min),
    custom_rate_max: num(scope.custom_rate_max),
  };
}

function serverValues(): Record<string, unknown> | null {
  const values = settings.systemConfig?.values;
  const compression = read(values, 'compression');
  const server = read(compression, 'server');
  return isPlainObject(server) ? server : null;
}

function adopt(): void {
  const next = fromValues(serverValues());
  baseline.value = next;
  Object.assign(draft, next);
}

const systemError = computed<UiError | null>(() => settings.errorFor('systemConfig'));
const statusError = computed<UiError | null>(() => settings.errorFor('adminStatus'));
const status = computed(() => settings.compressionStatus);
const restartRequired = computed(() => settings.restartRequired);
const loading = computed(
  () => !settings.systemConfig && !loadedOnce.value && systemError.value === null,
);
const dirty = computed(() => !deepEqual(draft, baseline.value));

watch(
  () => settings.systemConfig,
  () => {
    if (settings.systemConfig && !dirty.value && !saving.value) adopt();
  },
  { immediate: true, deep: true },
);

interface NumericField {
  key: keyof CompressionServerDraft;
  label: string;
  min: number;
  max?: number;
  integer: boolean;
  target: 'server' | 'limits' | 'scope';
  apiKey: string;
}

const NUMERIC_FIELDS: readonly NumericField[] = [
  { key: 'timeout_secs', label: 'Timeout (seconds)', min: 1, integer: true, target: 'server', apiKey: 'timeout_secs' },
  { key: 'max_per_scan', label: 'Max per scan', min: 1, integer: true, target: 'server', apiKey: 'max_per_scan' },
  { key: 'max_keep_turns', label: 'Max keep turns', min: 0, integer: true, target: 'limits', apiKey: 'max_keep_turns' },
  { key: 'max_min_chars', label: 'Max min chars', min: 0, integer: true, target: 'limits', apiKey: 'max_min_chars' },
  { key: 'max_chunk_size', label: 'Max chunk size', min: 1, integer: true, target: 'limits', apiKey: 'max_chunk_size' },
  { key: 'max_chunk_overlap', label: 'Max chunk overlap', min: 0, max: 100, integer: true, target: 'limits', apiKey: 'max_chunk_overlap' },
  { key: 'custom_rate_min', label: 'Custom rate min', min: 0, max: 1, integer: false, target: 'scope', apiKey: 'custom_rate_min' },
  { key: 'custom_rate_max', label: 'Custom rate max', min: 0, max: 1, integer: false, target: 'scope', apiKey: 'custom_rate_max' },
];

const fieldErrors = computed<Record<string, string>>(() => {
  const errors: Record<string, string> = {};
  for (const field of NUMERIC_FIELDS) {
    const text = draft[field.key] as string;
    const parsed = parseOptionalNumber(text, {
      integer: field.integer,
      min: field.min,
      max: field.max,
      label: field.label,
    });
    if (!parsed.ok) errors[field.key] = parsed.error;
    else if (parsed.value === null) errors[field.key] = `${field.label} is required`;
  }
  try {
    const tokens = JSON.parse(draft.force_tokens_json) as unknown;
    if (!Array.isArray(tokens) || tokens.some((token) => typeof token !== 'string')) {
      errors.force_tokens_json = 'Force tokens must be a JSON array of strings';
    }
  } catch (err) {
    errors.force_tokens_json = err instanceof Error ? err.message : 'Invalid JSON';
  }
  if (
    typeof draft.custom_rate_min === 'string' &&
    typeof draft.custom_rate_max === 'string' &&
    draft.custom_rate_min.trim() !== '' &&
    draft.custom_rate_max.trim() !== ''
  ) {
    const min = Number(draft.custom_rate_min);
    const max = Number(draft.custom_rate_max);
    if (Number.isFinite(min) && Number.isFinite(max) && max < min) {
      errors.custom_rate_max = 'Custom rate max must be at least custom rate min';
    }
  }
  return errors;
});
const validationErrors = computed(() => Object.values(fieldErrors.value));

function numberResult(
  key: keyof CompressionServerDraft,
  min: number,
  integer: boolean,
): number | null | undefined {
  const parsed = parseOptionalNumber(draft[key] as string, { integer, min });
  return parsed.ok ? parsed.value : undefined;
}

function buildPatch(): JsonObject {
  const server: Record<string, unknown> = {};
  if (draft.enabled !== baseline.value.enabled) server.enabled = draft.enabled;
  if (draft.endpoint !== baseline.value.endpoint) server.endpoint = draft.endpoint.trim();
  if (draft.provider !== baseline.value.provider) server.provider = draft.provider;
  if (draft.model !== baseline.value.model) server.model = draft.model.trim();
  if (draft.quantize !== baseline.value.quantize) server.quantize = draft.quantize;
  if (draft.timeout_secs !== baseline.value.timeout_secs) {
    const value = numberResult('timeout_secs', 1, true);
    if (value !== undefined) server.timeout_secs = value;
  }
  if (draft.max_per_scan !== baseline.value.max_per_scan) {
    const value = numberResult('max_per_scan', 1, true);
    if (value !== undefined) server.max_per_scan = value;
  }
  if (draft.drop_consecutive !== baseline.value.drop_consecutive) {
    server.drop_consecutive = draft.drop_consecutive;
  }
  if (draft.force_tokens_json !== baseline.value.force_tokens_json) {
    try {
      const tokens = JSON.parse(draft.force_tokens_json) as unknown;
      if (Array.isArray(tokens)) server.force_tokens = tokens.filter((token) => typeof token === 'string');
    } catch {
      // Validation blocks save; ignore malformed JSON here.
    }
  }
  const limits: Record<string, unknown> = {};
  const scope: Record<string, unknown> = {};
  for (const field of NUMERIC_FIELDS) {
    if (field.target === 'server') continue;
    if ((draft[field.key] as string) === (baseline.value[field.key] as string)) continue;
    const value = numberResult(field.key, field.min, field.integer);
    if (value === undefined) continue;
    if (field.target === 'limits') limits[field.apiKey] = value;
    else scope[field.apiKey] = value;
  }
  if (draft.allow_opt_out !== baseline.value.allow_opt_out) scope.allow_opt_out = draft.allow_opt_out;
  if (!deepEqual(draft.allowed_profiles, baseline.value.allowed_profiles)) {
    scope.allowed_profiles = [...draft.allowed_profiles];
  }
  if (Object.keys(limits).length > 0) server.limits = limits;
  if (Object.keys(scope).length > 0) server.scope = scope;
  return { compression: { server } } as unknown as JsonObject;
}

function numericValue(key: NumericField['key']): string {
  const value = draft[key];
  return typeof value === 'string' ? value : '';
}

function setNumericValue(key: NumericField['key'], value: string | undefined): void {
  (draft as unknown as Record<string, unknown>)[key] = value ?? '';
}

async function load(): Promise<void> {
  conflict.value = false;
  feedback.value = null;
  await Promise.all([settings.refreshSystemConfig(), settings.refreshAdminStatus()]);
  await nextTick();
  loadedOnce.value = true;
  adopt();
}

async function save(): Promise<boolean> {
  attempted.value = true;
  if (!dirty.value || validationErrors.value.length > 0 || saving.value) return false;
  saving.value = true;
  conflict.value = false;
  feedback.value = null;
  try {
    const res = await settings.updateSystemConfig({
      patch: buildPatch(),
      expected_revision: settings.systemConfig?.revision ?? 0,
    });
    if (res) {
      await nextTick();
      adopt();
      feedback.value = res.restart_required
        ? 'Compression server policy saved. Restart the server to apply.'
        : 'Compression server policy saved.';
      void settings.refreshAdminStatus();
      return true;
    }
    if (isConflictUiError(settings.errorFor('systemConfig'))) {
      conflict.value = true;
    }
    return false;
  } finally {
    saving.value = false;
  }
}

async function overwrite(): Promise<void> {
  if (saving.value) return;
  const patch = buildPatch();
  if (validationErrors.value.length > 0 || Object.keys(patch).length === 0) return;
  conflict.value = false;
  saving.value = true;
  feedback.value = null;
  try {
    await settings.refreshSystemConfig();
    await nextTick();
    const res = await settings.updateSystemConfig({
      patch,
      expected_revision: settings.systemConfig?.revision ?? 0,
    });
    if (res) {
      await nextTick();
      adopt();
      feedback.value = res.restart_required
        ? 'Compression server policy saved. Restart the server to apply.'
        : 'Compression server policy saved.';
      void settings.refreshAdminStatus();
    } else if (isConflictUiError(settings.errorFor('systemConfig'))) {
      conflict.value = true;
    }
  } finally {
    saving.value = false;
  }
}

useSettingsDraftGuard({
  id: 'compression-server',
  label: 'Compression server policy',
  dirty: () => dirty.value,
  save,
  discard: adopt,
});
onMounted(() => {
  void load();
});
</script>

<template>
  <div class="u-col u-gap-3">
    <Message severity="info" :closable="false">
      Server compression policy lives in system config (`compression.server.*`). Profile-owned
      compression settings live on the profile
      <RouterLink to="/settings/compression">Compression page</RouterLink>.
    </Message>

    <Message v-if="restartRequired" severity="warn" :closable="false" role="status" aria-live="polite">
      Restart required: saved server compression policy changes apply after the server restarts.
    </Message>

    <ConflictBanner :visible="conflict" :busy="saving" @reload="load" @overwrite="overwrite" />
    <ErrorAlert :error="systemError" title="Compression server policy error" retry-label="Retry" @retry="load" />

    <Card>
      <template #title>Compression status</template>
      <template #content>
        <div class="u-col u-gap-2">
          <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
            <Button
              label="Refresh status"
              size="small"
              severity="secondary"
              outlined
              @click="settings.refreshAdminStatus()"
            />
          </div>
          <ErrorAlert :error="statusError" title="Admin status error" retry-label="Retry" @retry="settings.refreshAdminStatus()" />
          <ul v-if="status" class="u-flex u-gap-2" style="list-style: none; margin: 0; padding: 0; flex-wrap: wrap; align-items: center">
            <li>
              <Tag :value="status.enabled ? 'enabled' : 'disabled'" :severity="status.enabled ? 'success' : 'secondary'" />
            </li>
            <li>
              <Tag :value="`provider: ${status.provider}`" severity="info" />
            </li>
            <li>
              <Tag :value="status.ready ? 'ready' : 'not ready'" :severity="status.ready ? 'success' : 'warn'" />
            </li>
          </ul>
          <Message v-else-if="!statusError" severity="info" :closable="false">
            Compression status has not loaded yet.
          </Message>
        </div>
      </template>
    </Card>

    <Card>
      <template #title>Server compression policy</template>
      <template #content>
        <div v-if="loading" class="u-col u-gap-2" aria-busy="true" aria-label="Loading compression server policy">
          <Skeleton width="40%" height="1rem" />
          <Skeleton width="100%" height="8rem" border-radius="8px" />
        </div>
        <div v-else class="u-col u-gap-3">
          <Message v-if="feedback" severity="success" :closable="false" role="status">
            {{ feedback }}
          </Message>
          <template v-if="settings.systemConfig">
            <Fieldset legend="Policy">
              <div class="u-col u-gap-3">
                <label for="server-compression-enabled" class="u-flex u-gap-2" style="align-items: center">
                  <Checkbox
                    input-id="server-compression-enabled"
                    :model-value="draft.enabled"
                    binary
                    @update:model-value="(value: unknown) => { draft.enabled = Boolean(value); }"
                  />
                  Server compression enabled
                </label>
                <div class="u-grid-fields">
                  <div class="u-col u-gap-1">
                    <label for="server-compression-provider">Provider</label>
                    <Select
                      input-id="server-compression-provider"
                      :model-value="draft.provider"
                      :options="PROVIDER_OPTIONS"
                      option-label="label"
                      option-value="value"
                      style="width: 100%"
                      @update:model-value="(value: string | null | undefined) => { draft.provider = value || 'auto'; }"
                    />
                  </div>
                  <div class="u-col u-gap-1">
                    <label for="server-compression-quantize">Quantize</label>
                    <Select
                      input-id="server-compression-quantize"
                      :model-value="draft.quantize"
                      :options="QUANTIZE_OPTIONS"
                      option-label="label"
                      option-value="value"
                      style="width: 100%"
                      @update:model-value="(value: string | null | undefined) => { draft.quantize = value || 'auto'; }"
                    />
                  </div>
                  <div class="u-col u-gap-1">
                    <label for="server-compression-endpoint">Endpoint</label>
                    <InputText id="server-compression-endpoint" v-model="draft.endpoint" placeholder="Sidecar endpoint (optional)" style="width: 100%" />
                  </div>
                  <div class="u-col u-gap-1">
                    <label for="server-compression-model">Model</label>
                    <InputText id="server-compression-model" v-model="draft.model" style="width: 100%" />
                  </div>
                  <div class="u-col u-gap-1">
                    <label for="server-compression-timeout">Timeout (seconds)</label>
                    <InputText
                      id="server-compression-timeout"
                      v-model="draft.timeout_secs"
                      type="number"
                      min="1"
                      step="1"
                      :invalid="attempted && Boolean(fieldErrors.timeout_secs)"
                      style="width: 100%"
                    />
                    <small v-if="attempted && fieldErrors.timeout_secs" class="field-error" role="alert">{{ fieldErrors.timeout_secs }}</small>
                  </div>
                  <div class="u-col u-gap-1">
                    <label for="server-compression-max-scan">Max per scan</label>
                    <InputText
                      id="server-compression-max-scan"
                      v-model="draft.max_per_scan"
                      type="number"
                      min="1"
                      step="1"
                      :invalid="attempted && Boolean(fieldErrors.max_per_scan)"
                      style="width: 100%"
                    />
                    <small v-if="attempted && fieldErrors.max_per_scan" class="field-error" role="alert">{{ fieldErrors.max_per_scan }}</small>
                  </div>
                </div>
                <label for="server-compression-drop" class="u-flex u-gap-2" style="align-items: center">
                  <Checkbox
                    input-id="server-compression-drop"
                    :model-value="draft.drop_consecutive"
                    binary
                    @update:model-value="(value: unknown) => { draft.drop_consecutive = Boolean(value); }"
                  />
                  Drop consecutive duplicate tokens
                </label>
                <div class="u-col u-gap-1">
                  <label for="server-compression-force-tokens">Force tokens (JSON array of strings)</label>
                  <Textarea
                    id="server-compression-force-tokens"
                    v-model="draft.force_tokens_json"
                    :rows="3"
                    spellcheck="false"
                    :invalid="attempted && Boolean(fieldErrors.force_tokens_json)"
                    style="width: 100%; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
                  />
                  <small v-if="attempted && fieldErrors.force_tokens_json" class="field-error" role="alert">
                    {{ fieldErrors.force_tokens_json }}
                  </small>
                </div>
              </div>
            </Fieldset>

            <Fieldset legend="Limits">
              <div class="u-grid-fields">
                <div v-for="field in NUMERIC_FIELDS.filter((entry) => entry.target === 'limits')" :key="field.key" class="u-col u-gap-1">
                  <label :for="`server-${field.key}`">{{ field.label }}</label>
                  <InputText
                    :id="`server-${field.key}`"
                    :model-value="numericValue(field.key)"
                    type="number"
                    :min="field.min"
                    :max="field.max"
                    :step="field.integer ? 1 : 'any'"
                    :invalid="attempted && Boolean(fieldErrors[field.key])"
                    style="width: 100%"
                    @update:model-value="(value: string | undefined) => setNumericValue(field.key, value)"
                  />
                  <small v-if="attempted && fieldErrors[field.key]" class="field-error" role="alert">
                    {{ fieldErrors[field.key] }}
                  </small>
                </div>
              </div>
            </Fieldset>

            <Fieldset legend="Scope">
              <div class="u-col u-gap-3">
                <label for="server-compression-optout" class="u-flex u-gap-2" style="align-items: center">
                  <Checkbox
                    input-id="server-compression-optout"
                    :model-value="draft.allow_opt_out"
                    binary
                    @update:model-value="(value: unknown) => { draft.allow_opt_out = Boolean(value); }"
                  />
                  Allow users to opt out of server compression
                </label>
                <div class="u-col u-gap-1">
                  <label for="server-compression-profiles">Allowed profile options</label>
                  <MultiSelect
                    input-id="server-compression-profiles"
                    :model-value="draft.allowed_profiles"
                    :options="PROFILE_OPTIONS"
                    option-label="label"
                    option-value="value"
                    display="chip"
                    placeholder="No allowed profiles"
                    :show-toggle-all="false"
                    style="width: 100%"
                    @update:model-value="(value: unknown) => { draft.allowed_profiles = Array.isArray(value) ? value.map(String) : []; }"
                  />
                </div>
                <div class="u-grid-fields">
                  <div v-for="field in NUMERIC_FIELDS.filter((entry) => entry.target === 'scope')" :key="field.key" class="u-col u-gap-1">
                    <label :for="`server-${field.key}`">{{ field.label }}</label>
                    <InputText
                      :id="`server-${field.key}`"
                      :model-value="numericValue(field.key)"
                      type="number"
                      :min="field.min"
                      :max="field.max"
                      :step="field.integer ? 1 : 'any'"
                      :invalid="attempted && Boolean(fieldErrors[field.key])"
                      style="width: 100%"
                      @update:model-value="(value: string | undefined) => setNumericValue(field.key, value)"
                    />
                    <small v-if="attempted && fieldErrors[field.key]" class="field-error" role="alert">
                      {{ fieldErrors[field.key] }}
                    </small>
                  </div>
                </div>
              </div>
            </Fieldset>

            <Message v-if="attempted && validationErrors.length > 0" severity="error" :closable="false" role="alert">
              Fix {{ validationErrors.length }} issue{{ validationErrors.length === 1 ? '' : 's' }} before saving.
            </Message>

            <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
              <Button
                label="Save server policy"
                size="small"
                :loading="saving"
                :disabled="!dirty || saving || validationErrors.length > 0"
                @click="save"
              />
              <Button
                label="Discard changes"
                size="small"
                severity="secondary"
                text
                :disabled="!dirty || saving"
                @click="adopt"
              />
              <span class="u-muted" style="font-size: 0.8rem">{{ dirty ? 'Unsaved changes' : 'Saved' }}</span>
            </div>
          </template>
          <Message v-else-if="!systemError" severity="info" :closable="false">
            System configuration has not loaded yet.
            <Button label="Retry" size="small" severity="secondary" text @click="load" />
          </Message>
        </div>
      </template>
    </Card>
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
