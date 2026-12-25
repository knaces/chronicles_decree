<script setup lang="ts">
// Settings > Regex: whole-set editor over `{request, response}` rules.
// One shared draft (`profile_regex:profile`) with baseline/echo/conflict CAS
// semantics mirrors the profile config form controller: save sends strict
// payload + expected_revision, echo/reload adopt normalized rules, and external
// store updates mirror while clean. Body owns one rows scroll region; rows
// virtualize above 50 filtered rules; inline validation errors block Save.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { ComponentPublicInstance } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import UTabs from '@nuxt/ui/components/Tabs.vue';
import { useVirtualizer } from '@tanstack/vue-virtual';
import FormFooter from '@/components/container/FormFooter.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import { icons } from '@/design/icons';
import { draftKey, useDraftsStore, useSettingsStore } from '@/stores';
import { isRecord } from '@/stores/helpers';
import type { DraftEcho, DraftState, UiError } from '@/stores';
import type { FooterConflict } from '@/components/container/types';
import type { Rule, RuleSet } from '@/contracts/wire.generated';
import RegexRuleRow from './regex/RegexRuleRow.vue';
import SettingsTabPanel from './SettingsTabPanel.vue';
import {
  PROFILE_REGEX_DRAFT_ID,
  PROFILE_REGEX_DRAFT_KIND,
  REGEX_SECTIONS,
  REGEX_VIRTUAL_ROW_HEIGHT,
  REGEX_VIRTUALIZE_ABOVE,
  addRuleToSet,
  createDefaultRule,
  duplicateRuleInSet,
  emptyRuleSet,
  filterRegexRules,
  newRuleId,
  normalizeRuleSet,
  removeRuleFromSet,
  rulesFromConflictCurrent,
  sortRegexRules,
  toRuleSetPayload,
  updateRuleInSet,
  validateRegexDraft,
} from './regex-core';
import type {
  RegexRuleSet,
  RegexRuleSort,
  RegexSection,
  RegexValidationIssue,
} from './regex-core';

const settings = useSettingsStore();
const drafts = useDraftsStore();
const key = draftKey(PROFILE_REGEX_DRAFT_KIND, PROFILE_REGEX_DRAFT_ID);

const EMPTY_SET: RegexRuleSet = emptyRuleSet();
const SORT_OPTIONS = [
  { label: 'Order', value: 'order' },
  { label: 'Name A-Z', value: 'name' },
];

const section = ref<RegexSection>('request');
const search = ref('');
const sort = ref<RegexRuleSort>('order');
const expandedIds = ref<string[]>([]);
const rowsEl = ref<InstanceType<typeof SettingsTabPanel> | null>(null);

function rowsElement(): HTMLElement | null {
  return rowsEl.value?.rootEl ?? null;
}
const pendingDelete = ref<{
  section: RegexSection;
  ruleId: string;
  name: string;
} | null>(null);

const state = computed<DraftState<RegexRuleSet> | undefined>(
  () => drafts.drafts[key] as DraftState<RegexRuleSet> | undefined,
);
const regexResponse = computed(() => settings.profileRegex);
const regexLoaded = computed(
  () => settings.regexLoaded && regexResponse.value !== null,
);
const ready = computed(() => regexLoaded.value);
const loadErrorObject = computed<UiError | null>(() => settings.regexError ?? null);
const loadError = computed(() => {
  const error = loadErrorObject.value;
  if (!error) return '';
  const message = error.message.trim();
  return message.length > 0 ? message : 'Unable to load regex rules';
});
const loading = computed(() => !ready.value && loadError.value.length === 0);

const value = computed<RegexRuleSet>(() => state.value?.value ?? EMPTY_SET);
const baseline = computed<RegexRuleSet>(() => state.value?.baseline ?? EMPTY_SET);
const dirty = computed(() => Boolean(drafts.drafts[key]) && drafts.isDirty(key));
const saving = computed(() => state.value?.saving ?? false);
const error = computed<UiError | null>(() => state.value?.error ?? null);
const conflict = computed<FooterConflict | null>(() => {
  const current = state.value?.conflict;
  if (!current) return null;
  return { message: current.message, current: current.current };
});

const snapshot = computed<{ value: RegexRuleSet; revision: number } | null>(() => {
  const response = regexResponse.value;
  if (!response) return null;
  return { value: normalizeRuleSet(response.rules), revision: response.revision };
});

async function saveValue(
  nextValue: RegexRuleSet,
  expectedRevision: number,
): Promise<DraftEcho<RegexRuleSet>> {
  const result = await settings.putProfileRegex({
    expected_revision: expectedRevision,
    rules: toRuleSetPayload(nextValue),
  });
  if (!result.ok) throw result.error;
  return {
    value: normalizeRuleSet(result.value.rules),
    revision: result.value.revision,
  };
}

function adoptValue(current: unknown): DraftEcho<RegexRuleSet> | null {
  const adopted = rulesFromConflictCurrent(current);
  if (!adopted) return null;
  return { value: normalizeRuleSet(adopted.rules), revision: adopted.revision };
}

async function loadValue(): Promise<DraftEcho<RegexRuleSet>> {
  await settings.loadProfileRegex(true);
  const response = settings.profileRegex;
  if (!response) {
    const reason: UiError = settings.regexError ?? {
      message: 'Unable to reload regex rules.',
      code: 'internal',
    };
    throw reason;
  }
  return { value: normalizeRuleSet(response.rules), revision: response.revision };
}

function openDraft(initial: { value: RegexRuleSet; revision: number }): void {
  drafts.open<RegexRuleSet>({
    kind: PROFILE_REGEX_DRAFT_KIND,
    id: PROFILE_REGEX_DRAFT_ID,
    value: initial.value,
    revision: initial.revision,
    save: (next, expectedRevision) => saveValue(next, expectedRevision),
    load: () => loadValue(),
    adopt: (current) => adoptValue(current),
  });
}

watch(
  () => (regexLoaded.value ? snapshot.value : null),
  (current) => {
    if (!current) return;
    const existing = drafts.drafts[key];
    if (!existing) {
      openDraft(current);
      return;
    }
    // Skip external adopt during an in-flight save so the server echo wins.
    if (existing.saving) return;
    drafts.external<RegexRuleSet>(key, current.value, current.revision);
  },
  { immediate: true },
);

const tabItems = computed(() => [
  { label: `Request rules (${value.value.request.length})`, value: 'request' },
  { label: `Response rules (${value.value.response.length})`, value: 'response' },
  { label: `Display rules (${value.value.display.length})`, value: 'display' },
]);

const rules = computed<Rule[]>(() => value.value[section.value] ?? []);
const filteredRules = computed<Rule[]>(() =>
  sortRegexRules(filterRegexRules(rules.value, search.value), sort.value),
);
const virtualized = computed(() => filteredRules.value.length > REGEX_VIRTUALIZE_ABOVE);

const validationIssues = computed<RegexValidationIssue[]>(() =>
  validateRegexDraft(value.value),
);
const errorCount = computed(
  () => validationIssues.value.filter((issue) => issue.severity === 'error').length,
);
const validationByRule = computed<Map<string, RegexValidationIssue[]>>(() => {
  const map = new Map<string, RegexValidationIssue[]>();
  for (const issue of validationIssues.value) {
    const entry = value.value[issue.section][issue.ruleIndex];
    const ruleId = entry?.id ?? issue.ruleId;
    const mapKey = `${issue.section}:${ruleId}`;
    const list = map.get(mapKey) ?? [];
    list.push(issue);
    map.set(mapKey, list);
  }
  return map;
});

function issuesForRule(rule: Rule): RegexValidationIssue[] {
  return validationByRule.value.get(`${section.value}:${rule.id ?? ''}`) ?? [];
}

const footerError = computed(() => {
  const parts: string[] = [];
  const serverMessage = error.value?.message?.trim() ?? '';
  if (serverMessage.length > 0) parts.push(serverMessage);
  if (errorCount.value > 0) {
    parts.push(
      `Fix ${errorCount.value} validation issue${errorCount.value === 1 ? '' : 's'} before saving`,
    );
  }
  return parts.join(' ');
});

const saveDisabled = computed(
  () => !dirty.value || saving.value || errorCount.value > 0,
);

const deleteMessage = computed(() => {
  const target = pendingDelete.value;
  if (!target) return '';
  return `Remove regex rule "${target.name}" from the ${target.section} set? Save the rule set to persist the removal.`;
});

function updateDraftSet(updater: (set: RegexRuleSet) => RegexRuleSet): void {
  if (!drafts.drafts[key]) return;
  drafts.setValue<RegexRuleSet>(key, (prev) => {
    const current = prev as RegexRuleSet | undefined;
    const base: RegexRuleSet =
      current && isRecord(current)
        ? {
            request: Array.isArray(current.request) ? current.request : [],
            response: Array.isArray(current.response) ? current.response : [],
            display: Array.isArray(current.display) ? current.display : [],
          }
        : emptyRuleSet();
    return updater(base);
  });
}

function onSectionChange(nextValue: string | number): void {
  const next = REGEX_SECTIONS.find((name) => name === nextValue) ?? 'request';
  if (next !== section.value) section.value = next;
}

function onSearchInput(nextValue: unknown): void {
  search.value = nextValue === null || nextValue === undefined ? '' : String(nextValue);
}

function clearSearch(): void {
  search.value = '';
}

function onSortChange(nextValue: unknown): void {
  sort.value = nextValue === 'name' ? 'name' : 'order';
}

function retryLoad(): Promise<void> {
  return settings.loadProfileRegex(true);
}

function isExpanded(rule: Rule): boolean {
  return typeof rule.id === 'string' && expandedIds.value.includes(rule.id);
}

function toggleExpand(rule: Rule): void {
  if (!rule.id) return;
  expandedIds.value = isExpanded(rule)
    ? expandedIds.value.filter((id) => id !== rule.id)
    : [...expandedIds.value, rule.id];
}

function onRuleUpdate(rule: Rule, patch: Partial<Rule>): void {
  const ruleId = rule.id;
  if (!ruleId) return;
  updateDraftSet((set) => updateRuleInSet(set, section.value, ruleId, patch));
}

function onAddRule(): void {
  if (saving.value) return;
  const rule = createDefaultRule(section.value);
  updateDraftSet((set) => addRuleToSet(set, section.value, rule));
  search.value = '';
  if (rule.id) expandedIds.value = [...expandedIds.value, rule.id];
}

function onDuplicate(rule: Rule): void {
  const ruleId = rule.id;
  if (!ruleId) return;
  const copyId = newRuleId();
  const next = duplicateRuleInSet(value.value, section.value, ruleId, copyId);
  if (!next) return;
  updateDraftSet(() => next);
  search.value = '';
  expandedIds.value = [...expandedIds.value, copyId];
}

function requestDelete(rule: Rule): void {
  if (!rule.id) return;
  const rawName = typeof rule.name === 'string' ? rule.name.trim() : '';
  pendingDelete.value = {
    section: section.value,
    ruleId: rule.id,
    name: rawName.length > 0 ? (rule.name as string) : 'Untitled rule',
  };
}

function confirmDelete(): void {
  const target = pendingDelete.value;
  if (!target) return;
  updateDraftSet((set) => removeRuleFromSet(set, target.section, target.ruleId));
  expandedIds.value = expandedIds.value.filter((id) => id !== target.ruleId);
  pendingDelete.value = null;
}

function cancelDelete(): void {
  pendingDelete.value = null;
}

function onDeleteOpen(open: boolean): void {
  if (!open) pendingDelete.value = null;
}

async function onSave(): Promise<void> {
  if (saveDisabled.value) return;
  await drafts.save(key);
}

function onCancel(): void {
  if (saving.value) return;
  drafts.discard(key);
  pendingDelete.value = null;
}

async function onReload(): Promise<void> {
  await drafts.reload(key);
}

async function onOverwrite(): Promise<void> {
  await drafts.overwrite(key);
}

const virtualizerOptions = computed(() => ({
  count: filteredRules.value.length,
  getScrollElement: () => rowsElement(),
  estimateSize: () => REGEX_VIRTUAL_ROW_HEIGHT,
  overscan: 5,
  enabled: virtualized.value,
  getItemKey: (index: number) => filteredRules.value[index]?.id ?? index,
  measureElement: (element: Element) => {
    const el = element as HTMLElement;
    const height = typeof el.offsetHeight === 'number' ? el.offsetHeight : 0;
    return height > 0 ? height : REGEX_VIRTUAL_ROW_HEIGHT;
  },
}));
const virtualizer = useVirtualizer(virtualizerOptions);

const virtualRows = computed(() => {
  if (!virtualized.value) return [];
  const count = filteredRules.value.length;
  return virtualizer.value
    .getVirtualItems()
    .filter((item) => item.index >= 0 && item.index < count)
    .map((item) => ({ item, rule: filteredRules.value[item.index] as Rule }));
});
const totalVirtualSize = computed(() =>
  virtualized.value ? virtualizer.value.getTotalSize() : 0,
);

function assignRowElement(target: Element | ComponentPublicInstance | null): void {
  if (target && typeof Element !== 'undefined' && target instanceof Element) {
    virtualizer.value.measureElement(target);
  }
}

watch(
  () => `${section.value}|${search.value}|${sort.value}`,
  () => {
    const element = rowsElement();
    if (element) element.scrollTop = 0;
    if (virtualized.value) virtualizer.value.scrollToOffset(0);
  },
);

onMounted(() => {
  void settings.ensureRegexLoaded();
});

onBeforeUnmount(() => {
  if (drafts.drafts[key] && !drafts.isDirty(key)) {
    drafts.close(key);
  }
});
</script>

<template>
  <div
    data-settings-regex
    data-regex-editor
    class="flex h-full min-h-0 min-w-0 flex-col"
  >
    <div
      v-if="loading"
      data-regex-loading
      aria-busy="true"
      aria-live="polite"
      class="flex min-h-0 min-w-0 flex-1 flex-col gap-3 p-3 sm:p-4"
    >
      <USkeleton class="h-4 w-1/3" />
      <USkeleton class="h-8 w-full" />
      <USkeleton class="h-10 w-full" />
    </div>
    <div
      v-else-if="loadError"
      class="flex min-h-0 min-w-0 flex-1 flex-col p-3 sm:p-4"
    >
      <UAlert
        data-regex-load-error
        color="error"
        variant="subtle"
        title="Unable to load regex rules"
        :description="loadError"
        role="alert"
      >
        <template #actions>
          <UButton
            class="touch-target touch-square"
            data-regex-retry
            type="button"
            label="Retry"
            size="xs"
            color="neutral"
            variant="outline"
            :loading="settings.regexLoading"
            @click="retryLoad"
          />
        </template>
      </UAlert>
    </div>
    <template v-else>
      <div data-regex-tabs class="min-w-0 max-w-full shrink-0 px-3 pt-2">
        <UTabs
          :items="tabItems"
          :model-value="section"
          :content="false"
          variant="link"
          color="primary"
          size="sm"
          :ui="{ list: 'flex-wrap', trigger: 'touch-target shrink-0' }"
          @update:model-value="onSectionChange"
        />
      </div>

      <div class="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2">
        <UInput
          data-regex-search
          :model-value="search"
          placeholder="Search rules"
          aria-label="Search rules"
          size="sm"
          class="touch-target min-w-0 flex-1 basis-40 sm:max-w-72"
          :ui="{ base: 'touch-target' }"
          @update:model-value="onSearchInput"
        />
        <UButton
          class="touch-target touch-square"
          v-if="search.trim().length > 0"
          data-regex-clear-search
          type="button"
          label="Clear"
          color="neutral"
          variant="ghost"
          size="sm"
          @click="clearSearch"
        />
        <USelect
          data-regex-sort
          :model-value="sort"
          :items="SORT_OPTIONS"
          aria-label="Sort rules"
          title="Sort the rules"
          size="sm"
          class="touch-target min-w-0 flex-1 basis-32 sm:flex-none sm:basis-auto"
          @update:model-value="onSortChange"
        />
        <UButton
          class="touch-target touch-square"
          data-regex-add
          type="button"
          label="Add rule"
          :icon="icons.plus"
          color="primary"
          variant="solid"
          size="sm"
          :disabled="saving"
          @click="onAddRule"
        />
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2 px-3 pb-1">
        <span
          data-regex-status
          role="status"
          aria-live="polite"
          class="text-xs text-muted"
        >
          {{ filteredRules.length }} of {{ rules.length }} rules
        </span>
        <span class="text-xs text-muted">
          Request rules change the prompt, response rules change a reply before it is saved, and
          display rules change only what you see. Saving writes the whole rule set once.
        </span>
      </div>

      <SettingsTabPanel
        ref="rowsEl"
        data-regex-rows
        :padded="false"
        class="p-2"
      >
        <p
          v-if="rules.length === 0"
          data-regex-empty
          class="m-0 p-2 text-sm text-muted"
        >
          No {{ section }} rules yet. Use Add rule to create one.
        </p>
        <div
          v-else-if="filteredRules.length === 0"
          data-regex-no-matches
          class="flex flex-col gap-2 p-2"
        >
          <p class="m-0 text-sm font-medium text-highlighted">No matches</p>
          <p class="m-0 text-xs text-muted">No {{ section }} rules match the search.</p>
          <div>
            <UButton
              class="touch-target touch-square"
              data-regex-no-matches-clear
              type="button"
              label="Clear search"
              size="xs"
              color="neutral"
              variant="outline"
              @click="clearSearch"
            />
          </div>
        </div>
        <div
          v-else-if="virtualized"
          data-regex-virtual
          role="list"
          :aria-label="`${section} regex rules`"
          class="relative w-full"
          :style="{ height: `${totalVirtualSize}px` }"
        >
          <div
            v-for="{ item, rule } in virtualRows"
            :key="String(item.key)"
            :data-index="item.index"
            :ref="(el) => assignRowElement(el)"
            role="listitem"
            :aria-setsize="String(filteredRules.length)"
            :aria-posinset="String(item.index + 1)"
            class="absolute left-0 top-0 w-full"
            :style="{ transform: `translateY(${item.start}px)` }"
          >
            <RegexRuleRow
              :rule="rule"
              :section="section"
              :expanded="isExpanded(rule)"
              :issues="issuesForRule(rule)"
              :saving="saving"
              @toggle-expand="toggleExpand(rule)"
              @update="(patch) => onRuleUpdate(rule, patch)"
              @duplicate="onDuplicate(rule)"
              @delete="requestDelete(rule)"
            />
          </div>
        </div>
        <div
          v-else
          data-regex-list
          role="list"
          :aria-label="`${section} regex rules`"
          class="flex flex-col gap-2"
        >
          <RegexRuleRow
            v-for="(rule, index) in filteredRules"
            :key="rule.id ?? index"
            role="listitem"
            :aria-setsize="String(filteredRules.length)"
            :aria-posinset="String(index + 1)"
            :rule="rule"
            :section="section"
            :expanded="isExpanded(rule)"
            :issues="issuesForRule(rule)"
            :saving="saving"
            @toggle-expand="toggleExpand(rule)"
            @update="(patch) => onRuleUpdate(rule, patch)"
            @duplicate="onDuplicate(rule)"
            @delete="requestDelete(rule)"
          />
        </div>
      </SettingsTabPanel>
    </template>

    <FormFooter
      :dirty="dirty"
      :saving="saving"
      :save-disabled="saveDisabled"
      save-label="Save regex rules"
      :error="footerError"
      :conflict="conflict"
      @save="onSave"
      @cancel="onCancel"
      @reload="onReload"
      @overwrite="onOverwrite"
    />

    <ConfirmDialog
      :open="pendingDelete !== null"
      title="Delete regex rule"
      :message="deleteMessage"
      confirm-label="Remove rule"
      :destructive="true"
      @confirm="confirmDelete"
      @cancel="cancelDelete"
      @update:open="onDeleteOpen"
    />
  </div>
</template>
