<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import {
  Button,
  Card,
  Checkbox,
  Dialog,
  Fieldset,
  InlineMessage,
  InputText,
  Message,
  MultiSelect,
  Select,
  Tab,
  TabList,
  Tabs,
  Textarea,
} from 'openvue';
import { normalizeRuleSet, useSettingsStore } from '@/stores';
import type { RegexRuleSet, RegexSection, UiError } from '@/stores';
import type { Rule } from '@/contracts/wire.generated';
import { useConfirmAction } from '@/composables/useConfirmAction';
import { useSettingsDraftGuard } from '@/composables/useSettingsDraftGuard';
import { copyToClipboard } from '@/components/collections';
import ErrorAlert from '@/components/settings/ErrorAlert.vue';
import ConflictBanner from '@/components/settings/ConflictBanner.vue';
import {
  REQUEST_BLOCK_GROUPS,
  REQUEST_TARGET_OPTIONS,
  RESPONSE_TARGET_OPTIONS,
  deepEqual,
  formatJsonText,
  isConflictUiError,
  isPlainObject,
  parseOptionalNumber,
  validateRegexDraft,
} from '@/components/settings/settings-helpers';

// Regex page (Profile regex rules): whole-set editing over the wire Rule
// schema (`{request: Rule[], response: Rule[]}`). One local draft set is saved
// as one PUT with expected_revision CAS; import/export are client-side JSON of
// the rule set; add/edit/duplicate/delete/enable are rule-level edits in the draft set.

const settings = useSettingsStore();
const confirmAction = useConfirmAction();

const section = ref<RegexSection>('request');
const selectedId = ref<string | null>(null);
const draft = ref<RegexRuleSet>(cloneSet(settings.regexRuleSet));
const baseline = ref<RegexRuleSet>(cloneSet(settings.regexRuleSet));
const saving = ref(false);
const conflict = ref(false);
const localError = ref<UiError | null>(null);
const saveNote = ref<string | null>(null);

function cloneSet(set: RegexRuleSet): RegexRuleSet {
  return {
    request: set.request.map((rule) => ({ ...rule })),
    response: set.response.map((rule) => ({ ...rule })),
  };
}

function adoptFromStore(): void {
  const next = cloneSet(settings.regexRuleSet);
  baseline.value = next;
  draft.value = cloneSet(next);
  const list = next[section.value];
  if (!selectedId.value || !list.some((rule) => rule.id === selectedId.value)) {
    selectedId.value = list[0]?.id ?? null;
  }
}

function setAdoptedRules(set: RegexRuleSet): void {
  const next = cloneSet(set);
  baseline.value = next;
  draft.value = cloneSet(next);
  const list = next[section.value];
  if (!selectedId.value || !list.some((rule) => rule.id === selectedId.value)) {
    selectedId.value = list[0]?.id ?? null;
  }
}

const dirty = computed(() => !deepEqual(draft.value, baseline.value));
const error = computed<UiError | null>(() => localError.value ?? settings.errorFor('regex'));
const loading = computed(() => !settings.loaded && settings.loading);

const rules = computed(() => draft.value[section.value]);
const selectedRule = computed<Rule | null>(
  () => rules.value.find((rule) => rule.id === selectedId.value) ?? null,
);
const targetOptions = computed(() =>
  (section.value === 'request' ? REQUEST_TARGET_OPTIONS : RESPONSE_TARGET_OPTIONS).map((target) => ({
    label: target,
    value: target,
  })),
);

const validation = computed(() => {
  const issues: Array<{ section: RegexSection; ruleId: string; errors: string[]; warnings: string[] }> = [];
  for (const side of ['request', 'response'] as const) {
    for (const rule of draft.value[side]) {
      const outcome = validateRegexDraft({
        section: side,
        find: rule.find,
        flags: rule.flags,
        targets: rule.targets,
      });
      if (outcome.errors.length > 0 || outcome.warnings.length > 0) {
        issues.push({
          section: side,
          ruleId: rule.id ?? '',
          errors: outcome.errors,
          warnings: outcome.warnings,
        });
      }
    }
  }
  return issues;
});

const allErrors = computed(() => validation.value.flatMap((entry) => entry.errors));
const selectedValidation = computed(
  () => validation.value.find((entry) => entry.ruleId === (selectedRule.value?.id ?? '')) ?? null,
);
const selectedErrors = computed(() => selectedValidation.value?.errors ?? []);
const selectedWarnings = computed(() => selectedValidation.value?.warnings ?? []);

function newRuleId(): string {
  return `rule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function patchRuleById(side: RegexSection, ruleId: string, mutate: (rule: Rule) => Rule): void {
  const nextList = draft.value[side].map((rule) => (rule.id === ruleId ? mutate({ ...rule }) : rule));
  draft.value = { ...draft.value, [side]: nextList };
  saveNote.value = null;
  localError.value = null;
}

function setRuleField<K extends keyof Rule>(field: K, value: Rule[K] | undefined): void {
  const rule = selectedRule.value;
  if (!rule?.id) return;
  patchRuleById(section.value, rule.id, (next) => {
    if (value === undefined) delete next[field];
    else next[field] = value;
    return next;
  });
}

function toggleRuleEnabled(rule: Rule, enabled: unknown): void {
  if (!rule.id) return;
  const next = Boolean(enabled);
  patchRuleById(section.value, rule.id, (current) => ({ ...current, enabled: next }));
}

function toggleBlockGroup(group: string, checked: unknown): void {
  const rule = selectedRule.value;
  if (!rule?.id) return;
  const value = Boolean(checked) ? true : undefined;
  patchRuleById(section.value, rule.id, (current) => {
    const next = { ...current };
    if (value === undefined) delete (next as Record<string, unknown>)[group];
    else (next as Record<string, unknown>)[group] = value;
    return next;
  });
}

function blockGroupChecked(group: string): boolean {
  const rule = selectedRule.value;
  return Boolean(rule && (rule as Record<string, unknown>)[group] === true);
}

function setNullableInt(field: 'older_than' | 'capture_hold_ms' | 'capture_max_chars', text: string | undefined): void {
  const trimmed = (text ?? '').trim();
  if (trimmed.length === 0) {
    setRuleField(field, undefined);
    return;
  }
  const parsed = parseOptionalNumber(trimmed, { integer: true });
  if (parsed.ok && parsed.value !== null) setRuleField(field, parsed.value);
}

function setTargets(value: unknown): void {
  const list = Array.isArray(value) ? value.map(String) : [];
  setRuleField('targets', list.length > 0 ? list : undefined);
}

function addRule(): void {
  const rule: Rule = {
    id: newRuleId(),
    name: section.value === 'request' ? 'New request rule' : 'New response rule',
    find: '',
    replace: '',
    enabled: true,
    targets: [section.value === 'request' ? REQUEST_TARGET_OPTIONS[0] as string : RESPONSE_TARGET_OPTIONS[0] as string],
  };
  draft.value = { ...draft.value, [section.value]: [...draft.value[section.value], rule] };
  selectedId.value = rule.id ?? null;
  saveNote.value = null;
  localError.value = null;
}

function duplicateRule(): void {
  const rule = selectedRule.value;
  if (!rule?.id) return;
  const copyId = newRuleId();
  const copy: Rule = {
    ...rule,
    id: copyId,
    name: `${rule.name || 'Untitled rule'} copy`,
  };
  const list = draft.value[section.value];
  const index = list.findIndex((entry) => entry.id === rule.id);
  const nextList = [...list.slice(0, index + 1), copy, ...list.slice(index + 1)];
  draft.value = { ...draft.value, [section.value]: nextList };
  selectedId.value = copyId;
  saveNote.value = null;
  localError.value = null;
}

function confirmDeleteRule(): void {
  const rule = selectedRule.value;
  if (!rule?.id) return;
  const ruleId = rule.id;
  const ruleName = rule.name || 'Untitled rule';
  confirmAction({
    header: 'Delete regex rule',
    message: `Remove regex rule "${ruleName}" from the ${section.value} set? Save the rule set to persist the removal.`,
    acceptLabel: 'Remove rule',
    destructive: true,
    accept: () => {
      const list = draft.value[section.value].filter((entry) => entry.id !== ruleId);
      draft.value = { ...draft.value, [section.value]: list };
      selectedId.value = list[0]?.id ?? null;
      saveNote.value = null;
      localError.value = null;
    },
  });
}

function onSectionChange(nextValue: string | number): void {
  const next: RegexSection = nextValue === 'response' ? 'response' : 'request';
  if (next === section.value) return;
  section.value = next;
  const list = draft.value[next];
  selectedId.value = list[0]?.id ?? null;
}

async function save(): Promise<boolean> {
  if (saving.value) return false;
  if (allErrors.value.length > 0) {
    localError.value = {
      message: `Fix ${allErrors.value.length} validation issue${allErrors.value.length === 1 ? '' : 's'} before saving`,
      code: 'validation',
    };
    return false;
  }
  saving.value = true;
  conflict.value = false;
  localError.value = null;
  saveNote.value = null;
  try {
    const res = await settings.saveRegex(draft.value, settings.regexRevision);
    if (!res) {
      const err = settings.errorFor('regex');
      if (isConflictUiError(err)) {
        conflict.value = true;
      } else {
        localError.value = err;
      }
      return false;
    }
    setAdoptedRules(normalizeRuleSet(res.rules));
    saveNote.value = 'Saved';
    return true;
  } finally {
    saving.value = false;
  }
}

async function reload(): Promise<void> {
  conflict.value = false;
  localError.value = null;
  saveNote.value = null;
  await settings.refreshRegex();
  await nextTick();
  adoptFromStore();
  settings.clearError('regex');
}

async function overwrite(): Promise<void> {
  if (saving.value) return;
  conflict.value = false;
  localError.value = null;
  await settings.refreshRegex();
  await nextTick();
  await save();
}

function discardChanges(): void {
  draft.value = cloneSet(baseline.value);
  localError.value = null;
  saveNote.value = null;
  const list = draft.value[section.value];
  if (!selectedId.value || !list.some((rule) => rule.id === selectedId.value)) {
    selectedId.value = list[0]?.id ?? null;
  }
}

// --- Client-side JSON import / export ---------------------------------------

const ioOpen = ref(false);
const ioMode = ref<'export' | 'import'>('export');
const ioExportText = ref('');
const ioImportText = ref('');
const ioImportMode = ref<'merge' | 'replace'>('merge');
const ioBusy = ref(false);
const ioError = ref<string | null>(null);
const ioNote = ref<string | null>(null);

function openExport(): void {
  if (dirty.value) return;
  ioMode.value = 'export';
  ioExportText.value = formatJsonText(settings.exportRegexRules());
  ioError.value = null;
  ioNote.value = null;
  ioOpen.value = true;
}

function openImport(): void {
  if (dirty.value) return;
  ioMode.value = 'import';
  ioImportText.value = '';
  ioImportMode.value = 'merge';
  ioError.value = null;
  ioNote.value = null;
  ioOpen.value = true;
}

async function copyExport(): Promise<void> {
  const ok = await copyToClipboard(ioExportText.value);
  ioNote.value = ok ? 'Copied to clipboard.' : 'Clipboard unavailable; select and copy the JSON manually.';
}

async function submitImport(): Promise<void> {
  if (ioBusy.value) return;
  ioError.value = null;
  ioNote.value = null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(ioImportText.value);
  } catch (err) {
    ioError.value = err instanceof Error ? err.message : 'Invalid JSON';
    return;
  }
  if (!isPlainObject(parsed)) {
    ioError.value = 'Expected a JSON object with request and response arrays';
    return;
  }
  const request = parsed.request;
  const response = parsed.response;
  if (
    (request !== undefined && !Array.isArray(request)) ||
    (response !== undefined && !Array.isArray(response)) ||
    (request === undefined && response === undefined)
  ) {
    ioError.value = 'Expected request and/or response arrays of rules';
    return;
  }
  ioBusy.value = true;
  try {
    const res = await settings.importRegexRules(
      { request: request ?? [], response: response ?? [] } as RegexRuleSet,
      ioImportMode.value,
    );
    if (!res) {
      const err = settings.errorFor('regex');
      ioError.value = err?.message ?? 'Import failed';
      return;
    }
    setAdoptedRules(normalizeRuleSet(res.rules));
    saveNote.value = `Imported rules (${ioImportMode.value}).`;
    ioOpen.value = false;
  } finally {
    ioBusy.value = false;
  }
}

watch(
  () => settings.regexRuleSet,
  (next) => {
    if (!dirty.value && !saving.value) {
      setAdoptedRules(next);
    }
  },
  { deep: true },
);

useSettingsDraftGuard({
  id: 'regex',
  label: 'Regex rules',
  dirty: () => dirty.value,
  save,
  discard: discardChanges,
});

onMounted(() => {
  void settings.ensureLoaded().then(() => {
    adoptFromStore();
  });
});
</script>

<template>
  <div class="u-col u-gap-2" style="min-height: 0">
    <div class="u-col u-gap-1">
      <Tabs :value="section" @update:value="onSectionChange">
        <TabList>
          <Tab value="request">Request rules</Tab>
          <Tab value="response">Response rules</Tab>
        </TabList>
      </Tabs>
      <p class="u-muted" style="margin: 0; font-size: 0.8rem">
        Request rules target prompt messages (user_message, party_message, party_generation_request)
        and block groups (instruction, lore, scenario, history with optional older_than). Response
        rules target generated output (to_user_response, to_party_response, to_party_generation) and
        may declare stream boundaries, capture options, and commands. Targets must belong to one
        side only. Saving writes the whole rule set once.
      </p>
    </div>

    <ConflictBanner :visible="conflict" :busy="saving" @reload="reload" @overwrite="overwrite" />
    <ErrorAlert :error="error" title="Regex rule error" :retry-label="dirty ? 'Retry save' : ''" @retry="save" />
    <Message v-if="saveNote" severity="success" :closable="false" role="status">{{ saveNote }}</Message>

    <Card v-if="loading" class="u-col u-gap-2" aria-busy="true" aria-label="Loading regex rules">
      <div class="u-skeleton" style="height: 1.2rem; width: 35%"></div>
      <div class="u-skeleton" style="height: 10rem; width: 100%"></div>
    </Card>
    <template v-else>
      <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
        <Button label="Add rule" size="small" @click="addRule" />
        <Button
          label="Import"
          size="small"
          severity="secondary"
          outlined
          :disabled="dirty || saving"
          :title="dirty ? 'Save or discard edits before importing' : undefined"
          @click="openImport"
        />
        <Button
          label="Export"
          size="small"
          severity="secondary"
          outlined
          :disabled="dirty"
          :title="dirty ? 'Save or discard edits before exporting' : undefined"
          @click="openExport"
        />
        <Button
          label="Refresh"
          size="small"
          severity="secondary"
          text
          :loading="settings.loading"
          :disabled="saving"
          @click="reload"
        />
        <span class="u-muted" style="font-size: 0.78rem">
          Revision {{ settings.regexRevision }} - {{ rules.length }} {{ section }} rule{{ rules.length === 1 ? '' : 's' }}
        </span>
      </div>

      <div class="regex-layout">
        <Card class="regex-list-card">
          <template #content>
            <div v-if="rules.length === 0" class="u-muted">
              No {{ section }} rules yet. Use Add rule to create one.
            </div>
            <ul v-else class="regex-list" role="listbox" :aria-label="`${section} regex rules`">
              <li
                v-for="rule in rules"
                :key="rule.id"
                class="regex-row u-flex u-gap-2"
                :class="{ 'regex-row--active': rule.id === selectedId }"
              >
                <Checkbox
                  :input-id="`regex-enabled-${rule.id}`"
                  :model-value="rule.enabled !== false"
                  binary
                  :aria-label="`Enable ${rule.name || rule.id}`"
                  @update:model-value="(next: unknown) => toggleRuleEnabled(rule, next)"
                />
                <button
                  type="button"
                  class="regex-row-main u-col u-gap-1 u-grow"
                  :aria-current="rule.id === selectedId ? 'true' : undefined"
                  @click="selectedId = rule.id ?? null"
                >
                  <span style="font-weight: 600">{{ rule.name || 'Untitled rule' }}</span>
                  <span class="u-muted regex-preview">/{{ rule.find }}/{{ rule.flags ?? '' }}</span>
                  <span class="u-muted regex-preview">
                    {{ (rule.targets ?? []).join(', ') || 'no targets' }}
                    <template v-if="rule.note"> - {{ rule.note }}</template>
                  </span>
                </button>
              </li>
            </ul>
          </template>
        </Card>

        <Card class="regex-editor-card">
          <template #content>
            <div v-if="selectedRule" class="u-col u-gap-3">
              <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap; justify-content: space-between">
                <h3 style="margin: 0; font-size: 0.98rem">{{ selectedRule.name || 'Untitled rule' }}</h3>
                <div class="u-flex u-gap-1" style="flex-wrap: wrap">
                  <Button label="Duplicate" size="small" severity="secondary" outlined @click="duplicateRule" />
                  <Button label="Delete" size="small" severity="danger" text @click="confirmDeleteRule" />
                </div>
              </div>

              <Message v-if="selectedErrors.length > 0" severity="error" :closable="false" role="alert">
                {{ selectedErrors.join('; ') }}
              </Message>
              <InlineMessage v-if="selectedWarnings.length > 0" severity="warn" role="status">
                {{ selectedWarnings.join('; ') }}. Client-side check is a warning only; the server
                validates and compiles rules authoritatively.
              </InlineMessage>

              <Fieldset legend="Rule">
                <div class="u-grid-fields">
                  <div class="u-col u-gap-1">
                    <label :for="`regex-name-${selectedRule.id}`">Name</label>
                    <InputText
                      :id="`regex-name-${selectedRule.id}`"
                      :model-value="selectedRule.name"
                      style="width: 100%"
                      @update:model-value="(next: string | undefined) => setRuleField('name', next ?? '')"
                    />
                  </div>
                  <div class="u-col u-gap-1">
                    <label :for="`regex-note-${selectedRule.id}`">Note</label>
                    <InputText
                      :id="`regex-note-${selectedRule.id}`"
                      :model-value="selectedRule.note ?? ''"
                      style="width: 100%"
                      @update:model-value="(next: string | undefined) => setRuleField('note', (next ?? '').length > 0 ? next : undefined)"
                    />
                  </div>
                  <div class="u-col u-gap-1" style="justify-content: flex-end">
                    <label :for="`regex-enabled-edit-${selectedRule.id}`" class="u-flex u-gap-2" style="align-items: center">
                      <Checkbox
                        :input-id="`regex-enabled-edit-${selectedRule.id}`"
                        :model-value="selectedRule.enabled !== false"
                        binary
                        @update:model-value="(next: unknown) => setRuleField('enabled', Boolean(next))"
                      />
                      Enabled
                    </label>
                  </div>
                </div>
              </Fieldset>

              <Fieldset legend="Targets and pattern">
                <div class="u-col u-gap-3">
                  <div class="u-col u-gap-1">
                    <label :for="`regex-targets-${selectedRule.id}`">Targets ({{ section }} side only)</label>
                    <MultiSelect
                      :input-id="`regex-targets-${selectedRule.id}`"
                      :model-value="selectedRule.targets ?? []"
                      :options="targetOptions"
                      option-label="label"
                      option-value="value"
                      display="chip"
                      placeholder="Choose targets from this side"
                      :show-toggle-all="false"
                      style="width: 100%"
                      @update:model-value="setTargets"
                    />
                    <small class="u-muted">
                      {{ section === 'request'
                        ? 'Request targets: user_message, party_message, party_generation_request.'
                        : 'Response targets: to_user_response, to_party_response, to_party_generation.' }}
                    </small>
                  </div>
                  <div class="u-col u-gap-1">
                    <label :for="`regex-find-${selectedRule.id}`">Find (regular expression) <span aria-hidden="true">*</span></label>
                    <Textarea
                      :id="`regex-find-${selectedRule.id}`"
                      :model-value="selectedRule.find"
                      :rows="2"
                      spellcheck="false"
                      style="width: 100%; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
                      @update:model-value="(next: string | undefined) => setRuleField('find', next ?? '')"
                    />
                  </div>
                  <div class="u-col u-gap-1">
                    <label :for="`regex-replace-${selectedRule.id}`">Replace</label>
                    <Textarea
                      :id="`regex-replace-${selectedRule.id}`"
                      :model-value="selectedRule.replace"
                      :rows="3"
                      spellcheck="false"
                      style="width: 100%; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
                      @update:model-value="(next: string | undefined) => setRuleField('replace', next ?? '')"
                    />
                    <small class="u-muted">Capture groups use $1, $2, ... in the replacement text.</small>
                  </div>
                  <div class="u-col u-gap-1" style="max-width: 12rem">
                    <label :for="`regex-flags-${selectedRule.id}`">Flags</label>
                    <InputText
                      :id="`regex-flags-${selectedRule.id}`"
                      :model-value="selectedRule.flags ?? ''"
                      placeholder="i, m, s, U"
                      spellcheck="false"
                      style="width: 100%"
                      @update:model-value="(next: string | undefined) => setRuleField('flags', (next ?? '').length > 0 ? next : undefined)"
                    />
                    <small class="u-muted">Go/RE2 inline flags: i, m, s, U.</small>
                  </div>
                </div>
              </Fieldset>

              <Fieldset v-if="section === 'request'" legend="Block groups and history age">
                <div class="u-col u-gap-3">
                  <div class="u-flex u-gap-3" style="flex-wrap: wrap; align-items: center">
                    <label
                      v-for="group in REQUEST_BLOCK_GROUPS"
                      :key="group"
                      :for="`regex-group-${group}-${selectedRule.id}`"
                      class="u-flex u-gap-2"
                      style="align-items: center"
                    >
                      <Checkbox
                        :input-id="`regex-group-${group}-${selectedRule.id}`"
                        :model-value="blockGroupChecked(group)"
                        binary
                        @update:model-value="(next: unknown) => toggleBlockGroup(group, next)"
                      />
                      {{ group }}
                    </label>
                  </div>
                  <div class="u-col u-gap-1" style="max-width: 18rem">
                    <label :for="`regex-older-${selectedRule.id}`">Older than (history cutoff, turns)</label>
                    <InputText
                      :id="`regex-older-${selectedRule.id}`"
                      type="number"
                      step="1"
                      :model-value="selectedRule.older_than === undefined || selectedRule.older_than === null ? '' : String(selectedRule.older_than)"
                      placeholder="-1 = every turn"
                      style="width: 100%"
                      @update:model-value="(next: string | undefined) => setNullableInt('older_than', next)"
                    />
                    <small class="u-muted">Only applies with the history block group; blank uses the server default (-1).</small>
                  </div>
                </div>
              </Fieldset>

              <Fieldset v-else legend="Response capture and command">
                <div class="u-col u-gap-3">
                  <div class="u-grid-fields">
                    <div class="u-col u-gap-1">
                      <label :for="`regex-boundary-begin-${selectedRule.id}`">Boundary begin (optional regex)</label>
                      <InputText
                        :id="`regex-boundary-begin-${selectedRule.id}`"
                        :model-value="selectedRule.boundary_begin ?? ''"
                        spellcheck="false"
                        style="width: 100%"
                        @update:model-value="(next: string | undefined) => setRuleField('boundary_begin', (next ?? '').length > 0 ? next : undefined)"
                      />
                    </div>
                    <div class="u-col u-gap-1">
                      <label :for="`regex-boundary-end-${selectedRule.id}`">Boundary end (optional regex)</label>
                      <InputText
                        :id="`regex-boundary-end-${selectedRule.id}`"
                        :model-value="selectedRule.boundary_end ?? ''"
                        spellcheck="false"
                        style="width: 100%"
                        @update:model-value="(next: string | undefined) => setRuleField('boundary_end', (next ?? '').length > 0 ? next : undefined)"
                      />
                    </div>
                  </div>
                  <div class="u-grid-fields">
                    <div class="u-col u-gap-1">
                      <label :for="`regex-command-${selectedRule.id}`">Optional command</label>
                      <InputText
                        :id="`regex-command-${selectedRule.id}`"
                        :model-value="selectedRule.command ?? ''"
                        placeholder="/image $1 or /lastreply self $1"
                        style="width: 100%"
                        @update:model-value="(next: string | undefined) => setRuleField('command', (next ?? '').length > 0 ? next : undefined)"
                      />
                    </div>
                    <div class="u-col u-gap-1">
                      <label :for="`regex-capture-hold-${selectedRule.id}`">Capture hold (ms, optional)</label>
                      <InputText
                        :id="`regex-capture-hold-${selectedRule.id}`"
                        type="number"
                        min="0"
                        step="1"
                        :model-value="selectedRule.capture_hold_ms === undefined ? '' : String(selectedRule.capture_hold_ms)"
                        style="width: 100%"
                        @update:model-value="(next: string | undefined) => setNullableInt('capture_hold_ms', next)"
                      />
                    </div>
                    <div class="u-col u-gap-1">
                      <label :for="`regex-capture-max-${selectedRule.id}`">Capture max chars (optional)</label>
                      <InputText
                        :id="`regex-capture-max-${selectedRule.id}`"
                        type="number"
                        min="0"
                        step="1"
                        :model-value="selectedRule.capture_max_chars === undefined ? '' : String(selectedRule.capture_max_chars)"
                        style="width: 100%"
                        @update:model-value="(next: string | undefined) => setNullableInt('capture_max_chars', next)"
                      />
                    </div>
                  </div>
                  <label :for="`regex-capture-once-${selectedRule.id}`" class="u-flex u-gap-2" style="align-items: center">
                    <Checkbox
                      :input-id="`regex-capture-once-${selectedRule.id}`"
                      :model-value="selectedRule.capture_once === true"
                      binary
                      @update:model-value="(next: unknown) => setRuleField('capture_once', Boolean(next) ? true : undefined)"
                    />
                    Capture once
                  </label>
                </div>
              </Fieldset>
            </div>
            <p v-else class="u-muted" style="margin: 0">
              Select a rule or add a new one to edit it here.
            </p>

            <div class="regex-footer u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
              <Button
                label="Save rule set"
                size="small"
                :loading="saving"
                :disabled="!dirty || saving || allErrors.length > 0"
                @click="save"
              />
              <Button
                label="Discard changes"
                size="small"
                severity="secondary"
                text
                :disabled="!dirty || saving"
                @click="discardChanges"
              />
              <span class="u-muted" style="font-size: 0.8rem">{{ dirty ? 'Unsaved changes' : 'Saved' }}</span>
              <span v-if="allErrors.length > 0" class="field-error" role="alert">
                {{ allErrors.length }} validation issue{{ allErrors.length === 1 ? '' : 's' }}
              </span>
            </div>
          </template>
        </Card>
      </div>
    </template>

    <Dialog
      :visible="ioOpen"
      modal
      :header="ioMode === 'export' ? 'Export regex rule set (JSON)' : 'Import regex rule set (JSON)'"
      :style="{ width: 'min(44rem, 94vw)' }"
      @update:visible="(value: boolean) => { ioOpen = value; }"
    >
      <div class="u-col u-gap-3">
        <Message v-if="ioError" severity="error" :closable="false" role="alert">{{ ioError }}</Message>
        <template v-if="ioMode === 'export'">
          <p class="u-muted" style="margin: 0; font-size: 0.82rem">
            JSON snapshot of the current profile rule set (whole-set shape `{request, response}`).
          </p>
          <Textarea
            :model-value="ioExportText"
            readonly
            :rows="14"
            spellcheck="false"
            style="width: 100%; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
          />
          <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
            <Button label="Copy JSON" size="small" @click="copyExport" />
            <span v-if="ioNote" class="u-muted" role="status" style="font-size: 0.8rem">{{ ioNote }}</span>
          </div>
        </template>
        <template v-else>
          <p class="u-muted" style="margin: 0; font-size: 0.82rem">
            Paste a JSON rule set (`{request: [...], response: [...]}`). Merge appends imported
            rules with fresh ids where needed; Replace swaps the whole set. Import saves immediately.
          </p>
          <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
            <Select
              input-id="regex-import-mode"
              :model-value="ioImportMode"
              :options="[
                { label: 'Merge (append)', value: 'merge' },
                { label: 'Replace current set', value: 'replace' },
              ]"
              option-label="label"
              option-value="value"
              style="max-width: 14rem"
              @update:model-value="(value: string | null | undefined) => { ioImportMode = value === 'replace' ? 'replace' : 'merge'; }"
            />
          </div>
          <Textarea
            v-model="ioImportText"
            :rows="12"
            spellcheck="false"
            placeholder='{"request": [], "response": []}'
            style="width: 100%; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
          />
          <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
            <Button
              label="Import rule set"
              size="small"
              :loading="ioBusy"
              :disabled="ioBusy || ioImportText.trim().length === 0"
              @click="submitImport"
            />
          </div>
        </template>
      </div>
      <template #footer>
        <div class="u-flex u-gap-2" style="justify-content: flex-end">
          <Button label="Close" severity="secondary" text @click="ioOpen = false" />
        </div>
      </template>
    </Dialog>
  </div>
</template>

<style scoped>
.regex-layout {
  display: grid;
  grid-template-columns: minmax(14rem, 22rem) minmax(0, 1fr);
  gap: 0.75rem;
  min-height: 0;
}
@media (max-width: 900px) {
  .regex-layout {
    grid-template-columns: minmax(0, 1fr);
  }
}
.regex-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  max-height: 32rem;
  overflow-y: auto;
}
.regex-list > * {
  flex: 0 0 auto;
}
.regex-row {
  align-items: flex-start;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  border-radius: 6px;
  padding: 0.3rem 0.4rem;
}
.regex-row--active {
  background: var(--p-highlight-background, rgba(127, 127, 127, 0.14));
  border-color: var(--p-primary-color, currentColor);
}
.regex-row-main {
  background: transparent;
  border: none;
  padding: 0.15rem;
  text-align: left;
  color: inherit;
  font: inherit;
  cursor: pointer;
  min-width: 0;
}
.regex-preview {
  font-size: 0.76rem;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  overflow-wrap: anywhere;
}
.regex-editor-card {
  min-width: 0;
}
.regex-footer {
  position: sticky;
  bottom: 0;
  margin-top: 0.75rem;
  padding: 0.5rem 0;
  border-top: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  background: var(--p-content-background, inherit);
}
.u-grid-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr));
  gap: 0.75rem;
}
.field-error {
  color: var(--p-message-error-color, #dc2626);
  font-size: 0.8rem;
}
.u-skeleton {
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.12));
  border-radius: 8px;
}
</style>
