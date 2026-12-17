<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { Button, Card, Checkbox, Fieldset, InputText, Message, Select, Skeleton } from 'openvue';
import { useSettingsStore } from '@/stores';
import type { JsonObject } from '@/contracts/common';
import type { ProfileConfigResponse } from '@/contracts/wire.generated';
import { useSettingsDraftGuard } from '@/composables/useSettingsDraftGuard';
import SeedBadge from '@/components/settings/SeedBadge.vue';
import ConflictBanner from '@/components/settings/ConflictBanner.vue';
import ErrorAlert from '@/components/settings/ErrorAlert.vue';
import { useGroupApi } from '@/components/settings/useGroupApi';
import {
  SCROLL_BUDGET_MODE_OPTIONS,
  SCROLL_BUDGET_PRESET_OPTIONS,
  SCROLL_CACHE_MODE_OPTIONS,
  SCROLL_COMPRESSION_OPTIONS,
  SCROLL_GROUPING_OPTIONS,
  SCROLL_SHARE_FIELDS,
  deepEqual,
  parseOptionalNumber,
  scrollDraftFromValues,
  scrollPatchFromDraft,
  scrollSharesFromDraft,
  scrollSharesSum,
  validateScrollDraft,
  validateScrollShares,
} from '@/components/settings/settings-helpers';
import type { ScrollDraft } from '@/components/settings/settings-helpers';

// Scroll page: grouping, lore allocation, budget mode/preset/shares, and
// provider cache timings from the profile `scroll.*` section. Advanced shares
// must sum to <= 100%; invalid values show inline errors and block save.

type StringDraftKey = Exclude<keyof ScrollDraft, 'lore_allow_overage'>;

const settings = useSettingsStore();

const baseline = ref<ScrollDraft>(scrollDraftFromValues({}));
const draft = reactive<ScrollDraft>(scrollDraftFromValues({}));
const attempted = ref(false);
const advancedOpen = ref(true);

function adoptFrom(values: Record<string, unknown>): void {
  const next = scrollDraftFromValues(values);
  baseline.value = next;
  Object.assign(draft, next);
}

function sectionOf(response: ProfileConfigResponse): Record<string, unknown> {
  const section = response.values?.scroll;
  return section && typeof section === 'object' && !Array.isArray(section)
    ? (section as Record<string, unknown>)
    : {};
}

const dirty = computed(() => !deepEqual(draft, baseline.value));

const api = useGroupApi<ProfileConfigResponse>({
  errorKey: 'scrollSettings',
  apply: async (patch) => {
    const res = await settings.saveScrollSettings(patch);
    if (res) adoptFrom(sectionOf(res));
    return res;
  },
  reload: () => settings.loadCore(),
});
const defaultsError = computed(() => settings.errorFor('defaults'));

watch(
  () => settings.scrollSettings?.values,
  (values) => {
    if (values && !dirty.value && !api.saving.value) adoptFrom(values as unknown as Record<string, unknown>);
  },
  { immediate: true, deep: true },
);

const SELECT_FIELDS: ReadonlyArray<{
  key: StringDraftKey;
  label: string;
  provenancePath: string;
  options: Array<{ label: string; value: string }>;
}> = [
  { key: 'turn_grouping', label: 'Turn grouping', provenancePath: 'scroll.turn_grouping', options: SCROLL_GROUPING_OPTIONS },
  { key: 'party_turn_grouping', label: 'Party turn grouping', provenancePath: 'scroll.party_turn_grouping', options: SCROLL_GROUPING_OPTIONS },
  { key: 'budget_mode', label: 'Budget mode', provenancePath: 'scroll.connection.budget.mode', options: SCROLL_BUDGET_MODE_OPTIONS },
  { key: 'budget_preset', label: 'Budget preset', provenancePath: 'scroll.connection.budget.preset', options: SCROLL_BUDGET_PRESET_OPTIONS },
  { key: 'budget_compression', label: 'Compression bucket', provenancePath: 'scroll.connection.budget.compression', options: SCROLL_COMPRESSION_OPTIONS },
  { key: 'prompt_cache_key', label: 'PromptCacheKey mode', provenancePath: 'scroll.connection.cache.prompt_cache_key', options: SCROLL_CACHE_MODE_OPTIONS },
  { key: 'previous_response_id', label: 'PreviousResponseID mode', provenancePath: 'scroll.connection.cache.previous_response_id', options: SCROLL_CACHE_MODE_OPTIONS },
];

const NUMERIC_FIELDS: ReadonlyArray<{
  key: StringDraftKey;
  label: string;
  provenancePath: string;
  min: number;
  max?: number;
  integer: boolean;
}> = [
  { key: 'lore_tokens', label: 'Lore tokens', provenancePath: 'scroll.lore.tokens', min: 0, max: 64000, integer: true },
  { key: 'lore_percent', label: 'Lore percent', provenancePath: 'scroll.lore.percent', min: 0, max: 80, integer: false },
  { key: 'lore_transient_percent', label: 'Transient lore percent', provenancePath: 'scroll.lore.transient_percent', min: 0, max: 100, integer: false },
  { key: 'lore_append_tokens', label: 'Lore append tokens', provenancePath: 'scroll.lore.append_tokens', min: 0, max: 64000, integer: true },
  { key: 'lore_append_percent', label: 'Lore append percent', provenancePath: 'scroll.lore.append_percent', min: 0, max: 100, integer: false },
  { key: 'rebuild_turns', label: 'Rebuild turns', provenancePath: 'scroll.connection.budget.rebuild_turns', min: 0, integer: true },
  { key: 'current_turn_tokens', label: 'Current turn tokens', provenancePath: 'scroll.connection.budget.current_turn_tokens', min: 0, integer: true },
  { key: 'current_turn_percent', label: 'Current turn percent', provenancePath: 'scroll.connection.budget.current_turn_percent', min: 0, max: 100, integer: false },
  { key: 'recent_rounds', label: 'Recent rounds', provenancePath: 'scroll.connection.budget.recent_rounds', min: 0, integer: true },
  { key: 'ramp_min', label: 'Ramp min', provenancePath: 'scroll.connection.budget.ramp_min', min: 0, integer: true },
  { key: 'ramp_max', label: 'Ramp max', provenancePath: 'scroll.connection.budget.ramp_max', min: 1, integer: true },
  { key: 'ttl_secs', label: 'Cache TTL (seconds)', provenancePath: 'scroll.connection.cache.ttl_secs', min: 0, integer: true },
  { key: 'death_secs', label: 'Cache death (seconds)', provenancePath: 'scroll.connection.cache.death_secs', min: 0, integer: true },
];

const SHARE_DRAFT_KEYS: ReadonlyArray<
  [ 'share_reserved' | 'share_verbatim' | 'share_compression', keyof import('@/components/settings/settings-helpers').ScrollShares ]
> = [
  ['share_reserved', 'reserved'],
  ['share_verbatim', 'verbatim'],
  ['share_compression', 'compression'],
];

const validation = computed(() => validateScrollDraft(draft as ScrollDraft));
const validationErrors = computed(() => validation.value.errors.map((entry) => entry.message));

function fieldError(field: string): string | null {
  const found = validation.value.errors.find((entry) => entry.field === field);
  return found ? found.message : null;
}

const shareErrors = computed(() => {
  if (draft.budget_mode !== 'advanced') return [];
  return validateScrollShares(scrollSharesFromDraft(draft as ScrollDraft));
});
const sharesSum = computed(() => scrollSharesSum(scrollSharesFromDraft(draft as ScrollDraft)));

function buildPatch(): JsonObject {
  return scrollPatchFromDraft(baseline.value, draft as ScrollDraft);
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
  const current = settings.scrollSettings?.values;
  if (current) adoptFrom(current as unknown as Record<string, unknown>);
}

async function overwrite(): Promise<void> {
  if (!dirty.value || validationErrors.value.length > 0) return;
  const patch = buildPatch();
  if (Object.keys(patch).length === 0) return;
  await api.overwrite(patch);
}

async function resetField(provenancePath: string): Promise<void> {
  if (api.saving.value) return;
  const res = await settings.reapplyDefaults(undefined, [provenancePath]);
  if (res) {
    const current = settings.scrollSettings?.values;
    if (current) adoptFrom(current as unknown as Record<string, unknown>);
  }
}

function sharePath(share: keyof import('@/components/settings/settings-helpers').ScrollShares): string {
  return `scroll.connection.budget.shares.${share}`;
}

const loading = computed(() => !settings.scrollSettings && settings.loading);
useSettingsDraftGuard({
  id: 'scroll',
  label: 'Scroll settings',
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
    <div v-if="loading" class="u-col u-gap-2" aria-busy="true" aria-label="Loading scroll settings">
      <Skeleton width="30%" height="1rem" />
      <Skeleton width="100%" height="14rem" border-radius="8px" />
    </div>
    <template v-else>
      <Message v-if="!settings.scrollSettings" severity="warn" :closable="false">
        Scroll settings have not loaded yet.
        <Button label="Retry" size="small" severity="secondary" text @click="reload" />
      </Message>
      <ConflictBanner :visible="api.conflict.value" :busy="api.saving.value" @reload="reload" @overwrite="overwrite" />
      <ErrorAlert :error="api.error.value" title="Scroll settings error" :retry-label="dirty ? 'Retry save' : ''" @retry="save" />
      <ErrorAlert :error="defaultsError" title="Seed reset error" />

      <Card>
        <template #title>Scroll budgets and grouping</template>
        <template #content>
          <div class="u-col u-gap-3">
            <Fieldset legend="Grouping">
              <div class="u-grid-fields">
                <div v-for="field in SELECT_FIELDS.filter((entry) => entry.key === 'turn_grouping' || entry.key === 'party_turn_grouping')" :key="field.key" class="u-col u-gap-1">
                  <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                    <label :for="`scroll-${field.key}`">{{ field.label }}</label>
                    <SeedBadge
                      :entry="settings.provenanceFor(field.provenancePath)"
                      :field-label="field.label"
                      :busy="api.saving.value"
                      @reset="resetField(field.provenancePath)"
                    />
                  </div>
                  <Select
                    :input-id="`scroll-${field.key}`"
                    :model-value="draft[field.key]"
                    :options="field.options"
                    option-label="label"
                    option-value="value"
                    style="width: 100%"
                    @update:model-value="(value: string | null | undefined) => { draft[field.key] = value || 'full_round'; }"
                  />
                </div>
              </div>
            </Fieldset>

            <Fieldset legend="Lore allocation">
              <div class="u-col u-gap-3">
                <div class="u-grid-fields">
                  <div v-for="field in NUMERIC_FIELDS.filter((entry) => entry.key.startsWith('lore_'))" :key="field.key" class="u-col u-gap-1">
                    <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                      <label :for="`scroll-${field.key}`">{{ field.label }}</label>
                      <SeedBadge
                        :entry="settings.provenanceFor(field.provenancePath)"
                        :field-label="field.label"
                        :busy="api.saving.value"
                        @reset="resetField(field.provenancePath)"
                      />
                    </div>
                    <InputText
                      :id="`scroll-${field.key}`"
                      v-model="draft[field.key]"
                      type="number"
                      :min="field.min"
                      :max="field.max"
                      :step="field.integer ? 1 : 'any'"
                      style="width: 100%"
                    />
                    <small v-if="attempted && fieldError(field.key)" class="field-error" role="alert">
                      {{ fieldError(field.key) }}
                    </small>
                  </div>
                </div>
                <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                  <label for="scroll-lore-allow-overage" class="u-flex u-gap-2" style="align-items: center">
                    <Checkbox
                      input-id="scroll-lore-allow-overage"
                      :model-value="draft.lore_allow_overage"
                      binary
                      @update:model-value="(value: unknown) => { draft.lore_allow_overage = Boolean(value); }"
                    />
                    Allow lore overage beyond the budget
                  </label>
                  <SeedBadge
                    :entry="settings.provenanceFor('scroll.lore.allow_overage')"
                    field-label="Allow lore overage"
                    :busy="api.saving.value"
                    @reset="resetField('scroll.lore.allow_overage')"
                  />
                </div>
              </div>
            </Fieldset>

            <Fieldset legend="Budget and rebuild">
              <div class="u-col u-gap-3">
                <div class="u-grid-fields">
                  <div v-for="field in SELECT_FIELDS.filter((entry) => ['budget_mode', 'budget_preset', 'budget_compression'].includes(entry.key))" :key="field.key" class="u-col u-gap-1">
                    <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                      <label :for="`scroll-${field.key}`">{{ field.label }}</label>
                      <SeedBadge
                        :entry="settings.provenanceFor(field.provenancePath)"
                        :field-label="field.label"
                        :busy="api.saving.value"
                        @reset="resetField(field.provenancePath)"
                      />
                    </div>
                    <Select
                      :input-id="`scroll-${field.key}`"
                      :model-value="draft[field.key]"
                      :options="field.options"
                      option-label="label"
                      option-value="value"
                      style="width: 100%"
                      @update:model-value="(value: string | null | undefined) => { draft[field.key] = value || field.options[0]?.value || ''; }"
                    />
                  </div>
                </div>
                <div class="u-grid-fields">
                  <div
                    v-for="field in NUMERIC_FIELDS.filter((entry) => !entry.key.startsWith('lore_') && !entry.key.endsWith('_secs'))"
                    :key="field.key"
                    class="u-col u-gap-1"
                  >
                    <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                      <label :for="`scroll-${field.key}`">{{ field.label }}</label>
                      <SeedBadge
                        :entry="settings.provenanceFor(field.provenancePath)"
                        :field-label="field.label"
                        :busy="api.saving.value"
                        @reset="resetField(field.provenancePath)"
                      />
                    </div>
                    <InputText
                      :id="`scroll-${field.key}`"
                      v-model="draft[field.key]"
                      type="number"
                      :min="field.min"
                      :max="field.max"
                      :step="field.integer ? 1 : 'any'"
                      style="width: 100%"
                    />
                    <small v-if="attempted && fieldError(field.key)" class="field-error" role="alert">
                      {{ fieldError(field.key) }}
                    </small>
                  </div>
                </div>
              </div>
            </Fieldset>

            <Fieldset legend="Advanced budget shares">
              <div class="u-col u-gap-2">
                <small class="u-muted">
                  Shares divide the available budget between reserved, verbatim, and compression
                  buckets when budget mode is advanced. Values are percentages and must sum to 100%
                  or less.
                </small>
                <div class="u-grid-fields">
                  <div v-for="[draftKey, share] in SHARE_DRAFT_KEYS" :key="draftKey" class="u-col u-gap-1">
                    <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                      <label :for="`scroll-${draftKey}`">{{ share }} share (%)</label>
                      <SeedBadge
                        :entry="settings.provenanceFor(sharePath(share))"
                        :field-label="`${share} share`"
                        :busy="api.saving.value"
                        @reset="resetField(sharePath(share))"
                      />
                    </div>
                    <InputText
                      :id="`scroll-${draftKey}`"
                      v-model="draft[draftKey]"
                      type="number"
                      min="0"
                      max="100"
                      step="any"
                      :disabled="draft.budget_mode !== 'advanced'"
                      :invalid="attempted && shareErrors.length > 0"
                      style="width: 100%"
                    />
                  </div>
                </div>
                <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                  <span class="u-muted" style="font-size: 0.8rem">Total: {{ sharesSum }}%</span>
                  <span v-if="draft.budget_mode !== 'advanced'" class="u-muted" style="font-size: 0.8rem">
                    Shares apply only to the advanced budget mode.
                  </span>
                  <Message v-if="shareErrors.length > 0 && draft.budget_mode === 'advanced'" severity="error" :closable="false" role="alert" style="margin: 0">
                    {{ shareErrors.join('; ') }}
                  </Message>
                </div>
                <span class="u-muted" style="font-size: 0.75rem">
                  Fields: {{ SCROLL_SHARE_FIELDS.join(', ') }}
                </span>
              </div>
            </Fieldset>

            <Fieldset legend="Provider cache">
              <div class="u-col u-gap-3">
                <div class="u-grid-fields">
                  <div v-for="field in SELECT_FIELDS.filter((entry) => entry.key === 'prompt_cache_key' || entry.key === 'previous_response_id')" :key="field.key" class="u-col u-gap-1">
                    <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                      <label :for="`scroll-${field.key}`">{{ field.label }}</label>
                      <SeedBadge
                        :entry="settings.provenanceFor(field.provenancePath)"
                        :field-label="field.label"
                        :busy="api.saving.value"
                        @reset="resetField(field.provenancePath)"
                      />
                    </div>
                    <Select
                      :input-id="`scroll-${field.key}`"
                      :model-value="draft[field.key]"
                      :options="field.options"
                      option-label="label"
                      option-value="value"
                      style="width: 100%"
                      @update:model-value="(value: string | null | undefined) => { draft[field.key] = value || 'auto'; }"
                    />
                  </div>
                </div>
                <div class="u-grid-fields">
                  <div v-for="field in NUMERIC_FIELDS.filter((entry) => entry.key.endsWith('_secs'))" :key="field.key" class="u-col u-gap-1">
                    <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                      <label :for="`scroll-${field.key}`">{{ field.label }}</label>
                      <SeedBadge
                        :entry="settings.provenanceFor(field.provenancePath)"
                        :field-label="field.label"
                        :busy="api.saving.value"
                        @reset="resetField(field.provenancePath)"
                      />
                    </div>
                    <InputText
                      :id="`scroll-${field.key}`"
                      v-model="draft[field.key]"
                      type="number"
                      :min="field.min"
                      step="1"
                      style="width: 100%"
                    />
                    <small v-if="attempted && fieldError(field.key)" class="field-error" role="alert">
                      {{ fieldError(field.key) }}
                    </small>
                  </div>
                </div>
                <Message
                  v-if="draft.prompt_cache_key === 'off' && draft.previous_response_id === 'off'"
                  severity="info"
                  :closable="false"
                >
                  Both provider cache hint modes are off; cached-prefix hints are disabled.
                </Message>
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
                label="Save scroll settings"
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
