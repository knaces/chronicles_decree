<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { Button, Card, Fieldset, InputText, Message, Select, Skeleton } from 'openvue';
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
  validateImageDefaults,
} from '@/components/settings/settings-helpers';

// Images defaults page: profile image generation defaults (`image.*`) with
// seed badges, per-field reset, validation, and conflict handling.

interface ImagesDraft {
  connection_id: string;
  max_tokens: string;
  max_turns: string;
  width: string;
  height: string;
  steps: string;
  cfg: string;
}

type NumericKey = 'max_tokens' | 'max_turns' | 'width' | 'height' | 'steps' | 'cfg';

const NUMERIC_FIELDS: ReadonlyArray<{
  key: NumericKey;
  label: string;
  integer: boolean;
  min: number;
}> = [
  { key: 'max_tokens', label: 'Max tokens', integer: true, min: 1 },
  { key: 'max_turns', label: 'Max turns', integer: true, min: 1 },
  { key: 'width', label: 'Width (px)', integer: true, min: 1 },
  { key: 'height', label: 'Height (px)', integer: true, min: 1 },
  { key: 'steps', label: 'Steps', integer: true, min: 1 },
  { key: 'cfg', label: 'CFG scale', integer: false, min: 0 },
];

const settings = useSettingsStore();

function fromValues(values: Record<string, unknown>): ImagesDraft {
  const text = (value: unknown): string => (typeof value === 'string' ? value : '');
  const num = (value: unknown): string =>
    typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
  return {
    connection_id: text(values.connection_id),
    max_tokens: num(values.max_tokens),
    max_turns: num(values.max_turns),
    width: num(values.width),
    height: num(values.height),
    steps: num(values.steps),
    cfg: num(values.cfg),
  };
}

const baseline = ref<ImagesDraft>(fromValues({}));
const draft = reactive<ImagesDraft>(fromValues({}));
const attempted = ref(false);

function adoptFrom(values: Record<string, unknown>): void {
  const next = fromValues(values);
  baseline.value = next;
  Object.assign(draft, next);
}

function sectionOf(response: ProfileConfigResponse): Record<string, unknown> {
  const image = response.values?.image;
  return image && typeof image === 'object' && !Array.isArray(image)
    ? (image as Record<string, unknown>)
    : {};
}

const dirty = computed(() => !deepEqual(draft, baseline.value));

const api = useGroupApi<ProfileConfigResponse>({
  errorKey: 'imagesSettings',
  apply: async (patch) => {
    const res = await settings.saveImagesSettings(patch);
    if (res) adoptFrom(sectionOf(res));
    return res;
  },
  reload: () => settings.loadCore(),
});
const defaultsError = computed(() => settings.errorFor('defaults'));

const connectionOptions = computed(() => {
  const options = [{ label: 'Inherit (none)', value: '' }];
  for (const connection of settings.connections) {
    if (connection.type !== 'image') continue;
    options.push({ label: `${connection.name} - ${connection.model}`, value: connection.id });
  }
  if (draft.connection_id && !options.some((option) => option.value === draft.connection_id)) {
    options.push({ label: `${draft.connection_id} (not in image connections list)`, value: draft.connection_id });
  }
  return options;
});

watch(
  () => settings.imagesSettings?.values,
  (values) => {
    if (values && !dirty.value && !api.saving.value) adoptFrom(values as unknown as Record<string, unknown>);
  },
  { immediate: true, deep: true },
);

function parseNumericField(key: NumericKey): { ok: true; value: number | null } | { ok: false; error: string } {
  const spec = NUMERIC_FIELDS.find((field) => field.key === key);
  return parseOptionalNumber(draft[key], {
    integer: spec?.integer ?? false,
    min: spec?.min ?? 0,
    label: spec?.label ?? key,
  });
}

const fieldErrors = computed<Record<string, string>>(() => {
  const errors: Record<string, string> = {};
  for (const field of NUMERIC_FIELDS) {
    const parsed = parseNumericField(field.key);
    if (!parsed.ok) errors[field.key] = parsed.error;
  }
  return errors;
});

const validationErrors = computed(() => {
  const parsedValues: {
    width?: number | null;
    height?: number | null;
    steps?: number | null;
    cfg?: number | null;
    max_tokens?: number | null;
    max_turns?: number | null;
  } = {};
  for (const field of NUMERIC_FIELDS) {
    const parsed = parseNumericField(field.key);
    if (parsed.ok) parsedValues[field.key] = parsed.value;
  }
  return [...new Set([...Object.values(fieldErrors.value), ...validateImageDefaults(parsedValues)])];
});

function buildPatch(): JsonObject {
  const patch: JsonObject = {};
  if (draft.connection_id !== baseline.value.connection_id) {
    patch.connection_id = draft.connection_id.length > 0 ? draft.connection_id : null;
  }
  for (const field of NUMERIC_FIELDS) {
    if (draft[field.key] === baseline.value[field.key]) continue;
    const parsed = parseNumericField(field.key);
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
  const current = settings.imagesSettings?.values;
  if (current) adoptFrom(current as unknown as Record<string, unknown>);
}

async function overwrite(): Promise<void> {
  if (!dirty.value || validationErrors.value.length > 0) return;
  const patch = buildPatch();
  if (Object.keys(patch).length === 0) return;
  await api.overwrite(patch);
}

async function resetField(field: keyof ImagesDraft): Promise<void> {
  if (api.saving.value) return;
  const res = await settings.reapplyDefaults(undefined, [`image.${field}`]);
  if (res) {
    const current = settings.imagesSettings?.values;
    if (current) adoptFrom(current as unknown as Record<string, unknown>);
  }
}

const loading = computed(() => !settings.imagesSettings && settings.loading);
useSettingsDraftGuard({
  id: 'images',
  label: 'Image defaults',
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
    <div v-if="loading" class="u-col u-gap-2" aria-busy="true" aria-label="Loading image defaults">
      <Skeleton width="30%" height="1rem" />
      <Skeleton width="100%" height="12rem" border-radius="8px" />
    </div>
    <template v-else>
      <Message severity="info" :closable="false">
        Resolution chain: profile image defaults (this page) -> chat image overrides (chat settings
        Images tab) -> per-row image overrides (image inspector). Clear a lower-level override to
        inherit the value resolved here. Image prompt style/focus/textgen text and the image-text
        role connection live under <code>prompting.image</code>/<code>image.text_connection_id</code>
        (Connection roles page and profile config editor).
      </Message>
      <Message v-if="!settings.imagesSettings" severity="warn" :closable="false">
        Image defaults have not loaded yet.
        <Button label="Retry" size="small" severity="secondary" text @click="reload" />
      </Message>
      <ConflictBanner :visible="api.conflict.value" :busy="api.saving.value" @reload="reload" @overwrite="overwrite" />
      <ErrorAlert :error="api.error.value" title="Image defaults error" :retry-label="dirty ? 'Retry save' : ''" @retry="save" />
      <ErrorAlert :error="defaultsError" title="Seed reset error" />

      <Card>
        <template #title>Image defaults</template>
        <template #content>
          <div class="u-col u-gap-3">
            <Fieldset legend="Connection and limits">
              <div class="u-grid-fields">
                <div class="u-col u-gap-1" style="grid-column: 1 / -1">
                  <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                    <label for="images-connection-id">Image connection</label>
                    <SeedBadge
                      :entry="settings.provenanceFor('image.connection_id')"
                      field-label="Image connection"
                      :busy="api.saving.value"
                      @reset="resetField('connection_id')"
                    />
                  </div>
                  <Select
                    input-id="images-connection-id"
                    :model-value="draft.connection_id"
                    :options="connectionOptions"
                    option-label="label"
                    option-value="value"
                    placeholder="Inherit (none)"
                    show-clear
                    style="width: 100%"
                    @update:model-value="(value: string | null | undefined) => { draft.connection_id = value ?? ''; }"
                  />
                  <small class="u-muted">Profile image generation requires an image-type connection.</small>
                </div>
                <div v-for="field in NUMERIC_FIELDS" :key="field.key" class="u-col u-gap-1">
                  <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                    <label :for="`images-${field.key}`">{{ field.label }}</label>
                    <SeedBadge
                      :entry="settings.provenanceFor(`image.${field.key}`)"
                      :field-label="field.label"
                      :busy="api.saving.value"
                      @reset="resetField(field.key)"
                    />
                  </div>
                  <InputText
                    :id="`images-${field.key}`"
                    v-model="draft[field.key]"
                    type="number"
                    :min="field.min"
                    :step="field.integer ? 1 : 0.5"
                    :invalid="attempted && Boolean(fieldErrors[field.key])"
                    style="width: 100%"
                  />
                  <small v-if="attempted && fieldErrors[field.key]" class="field-error" role="alert">
                    {{ fieldErrors[field.key] }}
                  </small>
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
                label="Save image defaults"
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
  grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
  gap: 0.75rem;
}
.field-error {
  color: var(--p-message-error-color, #dc2626);
  font-size: 0.8rem;
}
</style>
