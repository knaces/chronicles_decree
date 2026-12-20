<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue';
import {
  Button,
  Card,
  Fieldset,
  Message,
  Panel,
  Select,
  Skeleton,
  Tag,
  Textarea,
} from 'openvue';
import { ChevronDownIcon, ChevronRightIcon } from '@/design';
import { useCollectionsStore, useSettingsStore } from '@/stores';
import type { JsonObject } from '@/contracts/common';
import type { ProvenanceEntry, UiError } from '@/stores';
import { formatDateTime } from '@/composables/format';
import { useConfirmAction } from '@/composables/useConfirmAction';
import { useSettingsDraftGuard } from '@/composables/useSettingsDraftGuard';
import SeedBadge from '@/components/settings/SeedBadge.vue';
import ErrorAlert from '@/components/settings/ErrorAlert.vue';
import SettingsEditorShell from '@/components/settings/SettingsEditorShell.vue';
import {
  canResetSeed,
  formatJsonText,
  isPlainObject,
  validateGuidedOverrideDraft,
} from '@/components/settings/settings-helpers';

// Defaults page: shipped seed catalogs and provenance view, seed actions
// (apply missing, skip catalog version, reapply all/unit/leaf), party persona
// default, and guided template/schema overrides under `guided.<kind>.*`.

const settings = useSettingsStore();
const collections = useCollectionsStore();
const confirmAction = useConfirmAction();

const loading = computed(() => !settings.defaults && settings.loading);
const defaults = computed(() => settings.defaults);
const defaultsError = computed<UiError | null>(() => settings.errorFor('defaults'));
const profileError = computed<UiError | null>(() => settings.errorFor('profileConfig'));

const catalogBusy = ref<string | null>(null);
const catalogMessage = ref<string | null>(null);
const localCatalogError = ref<UiError | null>(null);
const catalogError = computed<UiError | null>(() => localCatalogError.value ?? defaultsError.value);
const catalogFeedbackScope = ref<'seeds' | 'actions' | null>(null);
const catalogDetailsOpen = ref(false);

const provenanceEntries = computed<ProvenanceEntry[]>(() => defaults.value?.provenance ?? []);
const unitSummaries = computed(() => {
  const map = new Map<string, { unit: string; total: number; edited: number; missing: number }>();
  for (const entry of provenanceEntries.value) {
    const unit = entry.unit || 'unknown';
    const current = map.get(unit) ?? { unit, total: 0, edited: 0, missing: 0 };
    current.total += 1;
    if (entry.status === 'edited') current.edited += 1;
    if (entry.status === 'missing') current.missing += 1;
    map.set(unit, current);
  }
  return [...map.values()].sort((a, b) => a.unit.localeCompare(b.unit));
});

async function runCatalogAction(key: string, fn: () => Promise<string | null>): Promise<void> {
  if (catalogBusy.value) return;
  catalogBusy.value = key;
  catalogMessage.value = null;
  localCatalogError.value = null;
  catalogFeedbackScope.value = key.startsWith('unit:') || key.startsWith('leaf:') ? 'seeds' : 'actions';
  try {
    const message = await fn();
    if (message !== null) catalogMessage.value = message;
    else localCatalogError.value = settings.errorFor('defaults');
  } finally {
    catalogBusy.value = null;
  }
}

function applyMissing(): void {
  void runCatalogAction('__apply__', async () => {
    const res = await settings.applyMissingSeeds();
    if (!res) return null;
    return `Applied ${res.applied.length} missing seed leaf${res.applied.length === 1 ? '' : 's'}.`;
  });
}

function skipCatalog(): void {
  void runCatalogAction('__skip__', async () => {
    const res = await settings.skipDefaults();
    if (!res) return null;
    return res.skipped ? 'Current catalog version skipped for update prompts.' : 'Catalog skip state updated.';
  });
}

function reapplyAll(): void {
  if (catalogBusy.value) return;
  confirmAction({
    header: 'Reapply all defaults',
    message: 'Reset every seeded profile leaf to the shipped defaults? Edited values are replaced and cannot be recovered.',
    acceptLabel: 'Reapply all defaults',
    destructive: true,
    accept: () => {
      void runCatalogAction('__all__', async () => {
        const res = await settings.reapplyDefaults();
        if (!res) return null;
        return `Defaults reapplied: ${res.applied.length} leaf${res.applied.length === 1 ? '' : 's'} reset.`;
      });
    },
  });
}

function reapplyUnit(unit: string): void {
  void runCatalogAction(`unit:${unit}`, async () => {
    const res = await settings.reapplyDefaults([unit]);
    if (!res) return null;
    return `Unit ${unit} reapplied (${res.applied.length} leaf${res.applied.length === 1 ? '' : 's'}).`;
  });
}

function resetLeaf(entry: ProvenanceEntry): void {
  if (!canResetSeed(entry) || catalogBusy.value) return;
  void runCatalogAction(`leaf:${entry.path}`, async () => {
    const res = await settings.reapplyDefaults(undefined, [entry.path]);
    if (!res) return null;
    return `Reset ${entry.path} to the shipped default.`;
  });
}

// --- Party persona default (`party.user_character_id`) -----------------------

const partyPersona = ref('');
const partyPersonaBusy = ref(false);
const partyMessage = ref<string | null>(null);

function readPartyPersona(): string {
  const party = settings.effective?.party;
  if (!isPlainObject(party)) return '';
  const value = party.user_character_id;
  return typeof value === 'string' ? value : '';
}

function adoptPartyPersona(): void {
  partyPersona.value = readPartyPersona();
}

const partyPersonaDirty = computed(() => partyPersona.value !== readPartyPersona());

const characterOptions = computed(() => {
  const options = [{ label: 'No persona character', value: '' }];
  for (const entity of collections.listFor('characters')) {
    options.push({
      label: String(entity.display_name || entity.name || entity.id),
      value: entity.id,
    });
  }
  return options;
});

async function savePartyPersona(): Promise<boolean> {
  partyMessage.value = null;
  partyPersonaBusy.value = true;
  try {
    const res = await settings.patchConfig({
      party: { user_character_id: partyPersona.value },
    });
    if (!res) return false;
    await Promise.all([settings.refreshProfileConfig(), settings.refreshEffective()]);
    await nextTick();
    adoptPartyPersona();
    partyMessage.value = 'Party persona default saved.';
    return true;
  } finally {
    partyPersonaBusy.value = false;
  }
}

async function resetPartyPersona(): Promise<void> {
  if (partyPersonaBusy.value) return;
  partyMessage.value = null;
  partyPersonaBusy.value = true;
  try {
    const res = await settings.reapplyDefaults(undefined, ['party.user_character_id']);
    if (res) {
      await Promise.all([settings.refreshProfileConfig(), settings.refreshEffective()]);
      await nextTick();
      adoptPartyPersona();
      partyMessage.value = 'Party persona default reset to the shipped default.';
    }
  } finally {
    partyPersonaBusy.value = false;
  }
}

// --- Guided overrides (`guided.<kind>.template|schema`) ----------------------

function profileGuidedRaw(kind: string, field: 'template' | 'schema'): string {
  const guided = settings.profileConfig?.guided;
  if (!isPlainObject(guided)) return '';
  const entry = guided[kind];
  if (!isPlainObject(entry)) return '';
  const value = entry[field];
  return typeof value === 'string' ? value : '';
}

const guidedDrafts = reactive<Record<string, { template: string; schema: string }>>({});
const guidedStatus = reactive<Record<string, string>>({});
const guidedErrors = reactive<Record<string, string[]>>({});
const guidedLocalError = ref<UiError | null>(null);
const guidedBusy = ref<string | null>(null);

const guidedKinds = computed<Array<{ kind: string; label: string }>>(() => {
  const scopes = settings.guidedCatalog?.scopes ?? [];
  if (scopes.length > 0) {
    return scopes.map((scope) => ({ kind: scope.kind, label: scope.label || scope.kind }));
  }
  return [
    { kind: 'universe', label: 'Universe' },
    { kind: 'scenario', label: 'Scenario' },
    { kind: 'greeting', label: 'Greeting' },
    { kind: 'character', label: 'Character' },
  ];
});

function guidedDirtyFor(kind: string): boolean {
  const draft = guidedDrafts[kind] ?? { template: '', schema: '' };
  return (
    draft.template !== profileGuidedRaw(kind, 'template') ||
    draft.schema !== profileGuidedRaw(kind, 'schema')
  );
}

function syncGuidedDrafts(force = false): void {
  for (const entry of guidedKinds.value) {
    const draft = guidedDrafts[entry.kind];
    if (!draft) {
      guidedDrafts[entry.kind] = {
        template: profileGuidedRaw(entry.kind, 'template'),
        schema: profileGuidedRaw(entry.kind, 'schema'),
      };
    } else if (force || !guidedDirtyFor(entry.kind)) {
      draft.template = profileGuidedRaw(entry.kind, 'template');
      draft.schema = profileGuidedRaw(entry.kind, 'schema');
    }
  }
}

watch(
  () => [settings.guidedCatalog, settings.profileConfig] as const,
  () => {
    if (!guidedBusy.value) syncGuidedDrafts();
  },
  { immediate: true, deep: true },
);

function effectiveTemplate(kind: string): string {
  return settings.guidedCatalog?.templates?.[kind] ?? '';
}

function effectiveSchema(kind: string): string {
  const schema = settings.guidedCatalog?.schemas?.[kind];
  return schema ? formatJsonText(schema) : '';
}

function overrideSource(kind: string, field: 'template' | 'schema'): string {
  const override = settings.guidedCatalog?.overrides?.[kind];
  if (override && override[field] === true) return 'profile override';
  return 'shipped define';
}

async function saveGuidedOverride(kind: string): Promise<boolean> {
  if (guidedBusy.value || catalogBusy.value) return false;
  const draft = guidedDrafts[kind] ?? { template: '', schema: '' };
  const validated = validateGuidedOverrideDraft(draft.template, draft.schema);
  guidedErrors[kind] = validated.errors;
  guidedStatus[kind] = '';
  guidedLocalError.value = null;
  if (!validated.ok) return false;
  guidedBusy.value = kind;
  try {
    const patch: JsonObject = {};
    const clear: string[] = [];
    if (validated.template !== null) patch.template = validated.template;
    else if (profileGuidedRaw(kind, 'template').length > 0) clear.push(`guided.${kind}.template`);
    if (validated.schema !== null) patch.schema = validated.schema;
    else if (profileGuidedRaw(kind, 'schema').length > 0) clear.push(`guided.${kind}.schema`);
    if (Object.keys(patch).length === 0 && clear.length === 0) {
      guidedStatus[kind] = 'No changes to save.';
      syncGuidedDrafts(true);
      return true;
    }
    const body: JsonObject = {};
    if (Object.keys(patch).length > 0) body.guided = { [kind]: patch };
    const res = await settings.patchConfig(body, clear.length > 0 ? { clear } : {});
    if (!res) {
      guidedLocalError.value = settings.errorFor('profileConfig');
      return false;
    }
    await Promise.all([
      settings.refreshProfileConfig(),
      settings.refreshEffective(),
      settings.refreshGuidedCatalog(),
    ]);
    await nextTick();
    syncGuidedDrafts(true);
    guidedStatus[kind] = 'Override saved.';
    return true;
  } finally {
    guidedBusy.value = null;
  }
}

async function resetGuidedOverride(kind: string): Promise<void> {
  if (guidedBusy.value || catalogBusy.value) return;
  guidedBusy.value = kind;
  guidedLocalError.value = null;
  guidedErrors[kind] = [];
  guidedStatus[kind] = '';
  try {
    const clear: string[] = [];
    if (profileGuidedRaw(kind, 'template').length > 0) clear.push(`guided.${kind}.template`);
    if (profileGuidedRaw(kind, 'schema').length > 0) clear.push(`guided.${kind}.schema`);
    if (clear.length === 0) {
      guidedDrafts[kind] = { template: '', schema: '' };
      guidedStatus[kind] = 'No profile override to reset.';
      return;
    }
    const res = await settings.patchConfig({}, { clear });
    if (!res) {
      guidedLocalError.value = settings.errorFor('profileConfig');
      return;
    }
    guidedDrafts[kind] = { template: '', schema: '' };
    await Promise.all([
      settings.refreshProfileConfig(),
      settings.refreshEffective(),
      settings.refreshGuidedCatalog(),
    ]);
    await nextTick();
    syncGuidedDrafts(true);
    guidedStatus[kind] = 'Override reset to the shipped guide.';
  } finally {
    guidedBusy.value = null;
  }
}

const guidedCatalogError = computed(() => settings.errorFor('guided'));
const guidedDirtyKinds = computed(() =>
  guidedKinds.value.filter((entry) => guidedDirtyFor(entry.kind)),
);
const shellDirty = computed(
  () => partyPersonaDirty.value || guidedDirtyKinds.value.length > 0,
);
const shellSaving = computed(
  () =>
    partyPersonaBusy.value ||
    guidedBusy.value !== null ||
    catalogBusy.value !== null,
);
const shellError = computed<UiError | null>(
  () => profileError.value ?? guidedLocalError.value,
);

async function saveAllDirty(): Promise<boolean> {
  let ok = true;
  if (partyPersonaDirty.value) ok = (await savePartyPersona()) && ok;
  for (const entry of guidedDirtyKinds.value) {
    if (!guidedDirtyFor(entry.kind)) continue;
    ok = (await saveGuidedOverride(entry.kind)) && ok;
  }
  return ok;
}

function discardAllDirty(): void {
  if (partyPersonaDirty.value) adoptPartyPersona();
  syncGuidedDrafts(true);
}

useSettingsDraftGuard({
  id: 'defaults',
  label: 'Defaults and guided overrides',
  dirty: () => partyPersonaDirty.value || guidedDirtyKinds.value.length > 0,
  save: async () => {
    let ok = true;
    if (partyPersonaDirty.value) ok = (await savePartyPersona()) && ok;
    for (const entry of guidedDirtyKinds.value) {
      if (!guidedDirtyFor(entry.kind)) continue;
      ok = (await saveGuidedOverride(entry.kind)) && ok;
    }
    return ok;
  },
  discard: () => {
    if (partyPersonaDirty.value) adoptPartyPersona();
    syncGuidedDrafts(true);
  },
});

onMounted(() => {
  void settings.ensureLoaded();
  void collections.ensureLoaded('characters');
  adoptPartyPersona();
});

watch(
  () => settings.effective,
  () => {
    if (!partyPersonaBusy.value && !partyPersonaDirty.value) adoptPartyPersona();
  },
  { deep: true },
);
</script>

<template>
  <SettingsEditorShell
    :dirty="shellDirty"
    :saving="shellSaving"
    :error="shellError"
    save-label="Save changes"
    error-title="Defaults save error"
    @save="saveAllDirty"
    @cancel="discardAllDirty"
    @retry="saveAllDirty"
  >
    <Card>
      <template #title>Seeds and provenance</template>
      <template #content>
        <div class="u-col u-gap-3">
          <div v-if="loading" class="u-col u-gap-2" aria-busy="true" aria-label="Loading defaults">
            <Skeleton width="40%" height="1rem" />
            <Skeleton width="100%" height="4rem" border-radius="6px" />
          </div>
          <template v-else>
            <ErrorAlert
              v-if="catalogError && catalogFeedbackScope !== 'actions'"
              :error="catalogError"
              retry-label="Retry"
              @retry="settings.refreshDefaults()"
            />
            <Message
              v-if="catalogMessage && catalogFeedbackScope === 'seeds'"
              severity="success"
              :closable="false"
              role="status"
            >
              {{ catalogMessage }}
            </Message>

            <dl class="defaults-dl">
              <dt>Catalog hash</dt>
              <dd><code style="overflow-wrap: anywhere">{{ defaults?.catalog_hash || 'not loaded' }}</code></dd>
              <dt>Skipped</dt>
              <dd>
                <Tag
                  :value="defaults?.skipped ? 'skipped for current catalog' : 'not skipped'"
                  :severity="defaults?.skipped ? 'warn' : 'secondary'"
                />
              </dd>
              <dt>Shipped</dt>
              <dd>
                {{ defaults?.configs?.length ?? 0 }}
                config{{ (defaults?.configs?.length ?? 0) === 1 ? '' : 's' }},
                {{ defaults?.defines?.length ?? 0 }}
                define{{ (defaults?.defines?.length ?? 0) === 1 ? '' : 's' }}
              </dd>
            </dl>

            <Panel
              :header="`Catalog details (${defaults?.configs?.length ?? 0} configs, ${defaults?.defines?.length ?? 0} defines)`"
              toggleable
              :collapsed="!catalogDetailsOpen"
              :toggle-button-props="{
                ariaLabel: catalogDetailsOpen ? 'Collapse catalog details' : 'Expand catalog details',
              }"
              @update:collapsed="(collapsed: boolean) => { catalogDetailsOpen = !collapsed; }"
            >
              <template #toggleicon="{ collapsed }">
                <ChevronRightIcon v-if="collapsed" width="14" height="14" aria-hidden="true" />
                <ChevronDownIcon v-else width="14" height="14" aria-hidden="true" />
              </template>
              <div class="u-col u-gap-2">
                <div class="u-col u-gap-1">
                  <strong class="defaults-detail-heading">Shipped configs</strong>
                  <span v-if="(defaults?.configs?.length ?? 0) === 0" class="u-muted">none</span>
                  <ul v-else class="defaults-compact-list">
                    <li v-for="catalog in defaults?.configs ?? []" :key="catalog.id">
                      <code>{{ catalog.id }}</code>
                      <span class="u-muted"> v{{ catalog.version }} ({{ catalog.scope }})</span>
                    </li>
                  </ul>
                </div>
                <div class="u-col u-gap-1">
                  <strong class="defaults-detail-heading">Shipped defines</strong>
                  <span v-if="(defaults?.defines?.length ?? 0) === 0" class="u-muted">none</span>
                  <ul v-else class="defaults-compact-list">
                    <li v-for="define in defaults?.defines ?? []" :key="define.path">
                      <code>{{ define.path }}</code>
                      <span class="u-muted"> ({{ define.format }})</span>
                    </li>
                  </ul>
                </div>
              </div>
            </Panel>

            <Fieldset v-if="unitSummaries.length > 0" legend="Seed units">
              <ul class="defaults-list">
                <li
                  v-for="unit in unitSummaries"
                  :key="unit.unit"
                  class="u-flex u-gap-2"
                  style="align-items: center; justify-content: space-between; flex-wrap: wrap"
                >
                  <span class="u-flex u-gap-1" style="align-items: center; flex-wrap: wrap">
                    <strong>{{ unit.unit }}</strong>
                    <Tag :value="`${unit.total} leaf${unit.total === 1 ? '' : 'es'}`" severity="secondary" />
                    <Tag v-if="unit.edited > 0" :value="`${unit.edited} edited`" severity="warn" />
                    <Tag v-if="unit.missing > 0" :value="`${unit.missing} missing`" severity="secondary" />
                  </span>
                  <Button
                    label="Reapply unit"
                    size="small"
                    severity="secondary"
                    outlined
                    :loading="catalogBusy === `unit:${unit.unit}`"
                    :disabled="catalogBusy !== null"
                    @click="reapplyUnit(unit.unit)"
                  />
                </li>
              </ul>
            </Fieldset>

            <Fieldset v-if="provenanceEntries.length > 0" legend="Leaf provenance">
              <ul class="provenance-list">
                <li
                  v-for="entry in provenanceEntries"
                  :key="`${entry.unit}:${entry.path}`"
                  class="u-flex u-gap-2"
                  style="align-items: center; justify-content: space-between; flex-wrap: wrap"
                >
                  <span class="u-col" style="min-width: 0">
                    <code style="overflow-wrap: anywhere">{{ entry.path }}</code>
                    <span class="u-muted" style="font-size: 0.74rem">
                      {{ entry.unit }} - source v{{ entry.source_version }} - updated
                      {{ formatDateTime(entry.updated_at) || 'n/a' }}
                    </span>
                  </span>
                  <SeedBadge
                    :entry="entry"
                    :field-label="entry.path"
                    :busy="catalogBusy !== null"
                    @reset="resetLeaf(entry)"
                  />
                </li>
              </ul>
            </Fieldset>
          </template>
        </div>
      </template>
    </Card>

    <Card>
      <template #title>Party persona default</template>
      <template #content>
        <div class="u-col u-gap-3">
          <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
            <label for="defaults-party-persona">Persona character (`party.user_character_id`)</label>
            <SeedBadge
              :entry="settings.provenanceFor('party.user_character_id')"
              field-label="Party persona default"
              :busy="partyPersonaBusy"
              @reset="resetPartyPersona"
            />
          </div>
          <Select
            input-id="defaults-party-persona"
            :model-value="partyPersona"
            :options="characterOptions"
            option-label="label"
            option-value="value"
            placeholder="No persona character"
            show-clear
            style="width: 100%; max-width: 30rem"
            @update:model-value="(value: string | null | undefined) => { partyPersona = value ?? ''; }"
          />
          <small class="u-muted">
            Character sheet used to initialize the user party row for new chats; empty leaves the
            user row empty.
          </small>
          <Message v-if="partyMessage" severity="success" :closable="false" role="status">
            {{ partyMessage }}
          </Message>
        </div>
      </template>
    </Card>

    <Card>
      <template #title>Guided guide overrides</template>
      <template #content>
        <div class="u-col u-gap-3">
          <p class="u-muted" style="margin: 0; font-size: 0.82rem">
            Per-kind template and JSON schema overrides stored under
            <code>guided.&lt;kind&gt;.template</code> and <code>guided.&lt;kind&gt;.schema</code> in
            profile config. Empty fields inherit the shipped define. Effective previews reflect the
            resolved catalog.
          </p>
          <ErrorAlert :error="guidedCatalogError" title="Guided catalog error" retry-label="Retry" @retry="settings.refreshGuidedCatalog()" />
          <Message v-if="!settings.guidedCatalog" severity="info" :closable="false">
            Guided catalog has not loaded yet.
            <Button label="Refresh" size="small" severity="secondary" text @click="settings.refreshGuidedCatalog()" />
          </Message>
          <Fieldset v-for="entry in guidedKinds" :key="entry.kind" :legend="`${entry.label} guide`">
            <div class="u-col u-gap-3">
              <div class="u-col u-gap-1">
                <label :for="`guided-template-${entry.kind}`">
                  Template override (empty = shipped) - source: {{ overrideSource(entry.kind, 'template') }}
                </label>
                <Textarea
                  :id="`guided-template-${entry.kind}`"
                  :model-value="guidedDrafts[entry.kind]?.template ?? ''"
                  :rows="4"
                  style="width: 100%"
                  @update:model-value="(value: string | undefined) => { if (guidedDrafts[entry.kind]) guidedDrafts[entry.kind].template = value ?? ''; }"
                />
              </div>
              <div class="u-col u-gap-1">
                <label :for="`guided-schema-${entry.kind}`">
                  Schema override (JSON object; empty = shipped) - source:
                  {{ overrideSource(entry.kind, 'schema') }}
                </label>
                <Textarea
                  :id="`guided-schema-${entry.kind}`"
                  :model-value="guidedDrafts[entry.kind]?.schema ?? ''"
                  :rows="4"
                  spellcheck="false"
                  style="width: 100%; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
                  @update:model-value="(value: string | undefined) => { if (guidedDrafts[entry.kind]) guidedDrafts[entry.kind].schema = value ?? ''; }"
                />
              </div>
              <Message
                v-if="(guidedErrors[entry.kind]?.length ?? 0) > 0"
                severity="error"
                :closable="false"
                role="alert"
              >
                {{ guidedErrors[entry.kind]?.join('; ') }}
              </Message>
              <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                <Button
                  label="Reset to shipped"
                  size="small"
                  severity="secondary"
                  outlined
                  :disabled="guidedBusy !== null || catalogBusy !== null"
                  @click="resetGuidedOverride(entry.kind)"
                />
                <span v-if="guidedStatus[entry.kind]" class="u-muted" role="status" style="font-size: 0.8rem">
                  {{ guidedStatus[entry.kind] }}
                </span>
              </div>
              <div class="u-col u-gap-1">
                <label :for="`guided-effective-${entry.kind}`">Effective template preview</label>
                <Textarea
                  :id="`guided-effective-${entry.kind}`"
                  :model-value="effectiveTemplate(entry.kind)"
                  readonly
                  :rows="3"
                  placeholder="No effective template reported."
                  style="width: 100%"
                />
                <label :for="`guided-effective-schema-${entry.kind}`">Effective schema preview</label>
                <Textarea
                  :id="`guided-effective-schema-${entry.kind}`"
                  :model-value="effectiveSchema(entry.kind)"
                  readonly
                  :rows="3"
                  placeholder="No effective schema reported."
                  spellcheck="false"
                  style="width: 100%; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
                />
              </div>
            </div>
          </Fieldset>
          <span v-if="settings.guidedCatalog?.catalog_version" class="u-muted" style="font-size: 0.78rem">
            Guided catalog version: {{ settings.guidedCatalog.catalog_version }}
          </span>
        </div>
      </template>
    </Card>

    <Card>
      <template #title>Catalog actions</template>
      <template #content>
        <div class="u-col u-gap-3">
          <ErrorAlert
            v-if="catalogError && catalogFeedbackScope === 'actions'"
            :error="catalogError"
            retry-label="Retry"
            @retry="settings.refreshDefaults()"
          />
          <Message
            v-if="catalogMessage && catalogFeedbackScope === 'actions'"
            severity="success"
            :closable="false"
            role="status"
          >
            {{ catalogMessage }}
          </Message>
          <p class="u-muted" style="margin: 0; font-size: 0.82rem">
            Maintenance actions for the shipped seed catalogs. These never delete chats,
            characters, universes, lorebooks, connections, or secrets.
          </p>
          <div class="catalog-action">
            <Button
              label="Apply missing seeds"
              size="small"
              :loading="catalogBusy === '__apply__'"
              :disabled="catalogBusy !== null"
              @click="applyMissing"
            />
            <span class="u-muted catalog-action__help">
              Writes only seed leaves that are absent from the profile; existing values stay
              unchanged.
            </span>
          </div>
          <div class="catalog-action">
            <Button
              label="Skip this catalog version"
              size="small"
              severity="secondary"
              outlined
              :loading="catalogBusy === '__skip__'"
              :disabled="catalogBusy !== null"
              @click="skipCatalog"
            />
            <span class="u-muted catalog-action__help">
              Suppresses seed update prompts for this catalog hash; no values are changed.
            </span>
          </div>
          <div class="catalog-action">
            <Button
              label="Reapply all defaults"
              size="small"
              severity="danger"
              :loading="catalogBusy === '__all__'"
              :disabled="catalogBusy !== null"
              @click="reapplyAll"
            />
            <span class="u-muted catalog-action__help">
              Resets every seeded leaf to the shipped default. Edited values are replaced and cannot
              be recovered; the confirmation dialog names the effect before anything changes.
            </span>
          </div>
        </div>
      </template>
    </Card>
  </SettingsEditorShell>
</template>

<style scoped>
.defaults-dl {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 0.2rem 0.75rem;
  margin: 0;
  font-size: 0.86rem;
}
.defaults-dl dt {
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.defaults-dl dd {
  margin: 0;
}
.defaults-detail-heading {
  font-size: 0.82rem;
}
.defaults-compact-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  font-size: 0.8rem;
}
.catalog-action {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem 0.75rem;
  min-width: 0;
}
.catalog-action :deep(.p-button) {
  flex: 0 0 auto;
}
.catalog-action__help {
  flex: 1 1 14rem;
  min-width: 0;
  font-size: 0.8rem;
}
.defaults-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}
.provenance-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  max-height: 24rem;
  overflow-y: auto;
  font-size: 0.8rem;
}
.provenance-list > * {
  flex: 0 0 auto;
}
</style>
