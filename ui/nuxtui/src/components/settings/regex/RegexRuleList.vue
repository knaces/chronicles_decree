<script setup lang="ts">
// The rule list of Settings > Regex and of the universe editor: the request,
// response and display lists with search, sort, add, edit, on/off, reorder,
// duplicate and delete. The owner holds the rules, their issues and the save;
// each change hands it one whole list, with the rules nobody touched as they
// were. Rows are told apart by their id, or by place when a rule has none.
// `fill` makes the rows the scroll region of a settings tab, and virtualizes
// them above 50; otherwise they grow with the page around them.
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import UScrollArea from '@nuxt/ui/components/ScrollArea.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import UTabs from '@nuxt/ui/components/Tabs.vue';
import { WRAPPING_TABS } from '@/components/container/wrapping-tabs';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import DragGrip from '@/components/container/DragGrip.vue';
import { placeBefore, useDragOrder } from '@/composables/use-drag-order';
import { icons } from '@/design/icons';
import type { Rule } from '@/contracts/wire.generated';
import RegexRuleRow from './RegexRuleRow.vue';
import SettingsTabPanel from '../SettingsTabPanel.vue';
import {
  REGEX_SECTIONS,
  REGEX_VIRTUAL_ROW_HEIGHT,
  REGEX_VIRTUALIZE_ABOVE,
  createDefaultRule,
  duplicateRuleAt,
  filterRegexRules,
  sortRegexRules,
  updateRuleAt,
} from '../regex-core';
import type {
  RegexRuleSet,
  RegexRuleSort,
  RegexSection,
  RegexValidationIssue,
} from '../regex-core';

const props = defineProps<{
  rules: RegexRuleSet;
  issues: readonly RegexValidationIssue[];
  saving?: boolean;
  fill?: boolean;
  /** The rules of a character, which say whose messages they read. */
  character?: boolean;
  /** Id of a rule to open and bring into view. */
  show?: string | undefined;
}>();
const emit = defineEmits<{ change: [section: RegexSection, rules: Rule[]] }>();

const SORT_OPTIONS = [
  { label: 'Order', value: 'order' },
  { label: 'Name A-Z', value: 'name' },
];

interface Row {
  rule: Rule;
  /** Place in the whole list, whatever the search and sort show. */
  index: number;
  key: string;
}

const section = ref<RegexSection>(REGEX_SECTIONS.find((name) => props.rules[name].length > 0) ?? 'request');
const search = ref('');
const sort = ref<RegexRuleSort>('order');
const expanded = ref<Record<RegexSection, string[]>>({ request: [], response: [], display: [] });
const pendingDelete = ref<{ section: RegexSection; index: number; name: string } | null>(null);
const rowsEl = ref<InstanceType<typeof SettingsTabPanel> | HTMLElement | null>(null);

const tabItems = computed(() => [
  { label: `Request rules (${props.rules.request.length})`, value: 'request' },
  { label: `Response rules (${props.rules.response.length})`, value: 'response' },
  { label: `Display rules (${props.rules.display.length})`, value: 'display' },
]);
const list = computed<Rule[]>(() => props.rules[section.value]);

function keysOf(rules: readonly Rule[]): string[] {
  const seen = new Set<string>();
  return rules.map((rule, index) => {
    if (!rule.id || seen.has(rule.id)) return `#${index}`;
    seen.add(rule.id);
    return rule.id;
  });
}
const keys = computed(() => keysOf(list.value));

const shown = computed<Row[]>(() => {
  const places = new Map(list.value.map((rule, index) => [rule, index]));
  return sortRegexRules(filterRegexRules(list.value, search.value), sort.value).map((rule) => {
    const index = places.get(rule)!;
    return { rule, index, key: keys.value[index]! };
  });
});
const virtualized = computed(() => props.fill && shown.value.length > REGEX_VIRTUALIZE_ABOVE);
/** Neighbours are only visible as such in the whole list in its own order. */
const movable = computed(() => sort.value === 'order' && search.value.trim().length === 0);

const issuesByIndex = computed(() => {
  const map = new Map<number, RegexValidationIssue[]>();
  for (const issue of props.issues) {
    if (issue.section !== section.value) continue;
    map.set(issue.ruleIndex, [...(map.get(issue.ruleIndex) ?? []), issue]);
  }
  return map;
});

/** Hand over the new list; `origins` says where each rule was, null for a new one (it opens). */
function commit(next: Rule[], origins: readonly (number | null)[]): void {
  const open = new Set(expanded.value[section.value]);
  const before = keys.value;
  expanded.value[section.value] = keysOf(next).filter((_, index) => {
    const origin = origins[index] ?? null;
    return origin === null || open.has(before[origin]!);
  });
  emit('change', section.value, next);
}
const places = (): number[] => list.value.map((_, index) => index);

function toggleExpand(key: string): void {
  const open = expanded.value[section.value];
  expanded.value[section.value] = open.includes(key)
    ? open.filter((item) => item !== key)
    : [...open, key];
}

function onAdd(): void {
  search.value = '';
  commit([...list.value, createDefaultRule(section.value, undefined, props.character)], places());
}

function onUpdate(index: number, patch: Partial<Rule>): void {
  commit(updateRuleAt(list.value, index, patch), places());
}

function onDuplicate(index: number): void {
  search.value = '';
  const origins: (number | null)[] = places();
  origins.splice(index + 1, 0, null);
  commit(duplicateRuleAt(list.value, index), origins);
}

/** Rules run from top to bottom. */
const order = useDragOrder(
  () => (movable.value ? keys.value : []),
  (id, beforeId) => {
    const origins = placeBefore(places(), id, beforeId, (place) => keys.value[place]!);
    commit(origins.map((place) => list.value[place]!), origins);
  },
);

function requestDelete(row: Row): void {
  pendingDelete.value = {
    section: section.value,
    index: row.index,
    name: row.rule.name?.trim() || 'Untitled rule',
  };
}

function confirmDelete(): void {
  const target = pendingDelete.value;
  pendingDelete.value = null;
  if (!target || target.section !== section.value) return;
  const keep = (_: unknown, index: number): boolean => index !== target.index;
  commit(list.value.filter(keep), places().filter(keep));
}

const deleteMessage = computed(() => {
  const target = pendingDelete.value;
  return target
    ? `Remove regex rule "${target.name}" from the ${target.section} rules? It is gone once you save.`
    : '';
});

function onSectionChange(next: string | number): void {
  section.value = REGEX_SECTIONS.find((name) => name === next) ?? 'request';
}

function onSearchInput(next: unknown): void {
  search.value = next === null || next === undefined ? '' : String(next);
}

function clearSearch(): void {
  search.value = '';
}

function onSortChange(next: unknown): void {
  sort.value = next === 'name' ? 'name' : 'order';
}

function scrollElement(): HTMLElement | null {
  const root = rowsEl.value;
  return root && 'rootEl' in root ? root.rootEl : null;
}

/** UScrollArea virtualizes the rows; the tab panel around them does the scrolling. */
const virtualize = {
  getScrollElement: scrollElement,
  estimateSize: REGEX_VIRTUAL_ROW_HEIGHT,
  overscan: 5,
  gap: 8,
  getItemKey: (index: number) => shown.value[index]?.key ?? index,
};

watch([section, search, sort], () => {
  const element = scrollElement();
  if (element) element.scrollTop = 0;
});

onMounted(() =>
  watch(
    () => props.show,
    async (id) => {
      const found = id && REGEX_SECTIONS.find((name) => props.rules[name].some((rule) => rule.id === id));
      if (!found) return;
      section.value = found;
      search.value = '';
      if (!expanded.value[found].includes(id)) expanded.value[found].push(id);
      await nextTick();
      scrollElement()
        ?.querySelector(`[data-regex-row-id="${CSS.escape(id)}"]`)
        ?.scrollIntoView?.({ block: 'start' });
    },
    { immediate: true },
  ),
);
</script>

<template>
  <div data-regex-rules class="flex min-w-0 flex-col" :class="props.fill && 'min-h-0 flex-1'">
    <div data-regex-tabs class="min-w-0 max-w-full shrink-0 px-3 pt-2">
      <UTabs
        :items="tabItems"
        :model-value="section"
        :content="false"
        variant="link"
        color="primary"
        size="sm"
        :ui="WRAPPING_TABS"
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
        v-if="search.trim().length > 0"
        class="touch-target touch-square"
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
        :disabled="props.saving"
        @click="onAdd"
      />
    </div>

    <div class="flex flex-wrap items-center justify-between gap-2 px-3 pb-1">
      <span data-regex-status role="status" aria-live="polite" class="text-xs text-muted">
        {{ shown.length }} of {{ list.length }} rules
      </span>
      <span class="text-xs text-muted">
        Request rules change the prompt, response rules change a reply before it is saved, and
        display rules change only what you see. They run from top to bottom.
      </span>
    </div>

    <component
      :is="props.fill ? SettingsTabPanel : 'div'"
      ref="rowsEl"
      data-regex-rows
      v-bind="props.fill ? { padded: false } : {}"
      class="p-2"
    >
      <p v-if="list.length === 0" data-regex-empty class="m-0 p-2 text-sm text-muted">
        No {{ section }} rules yet. Use Add rule to create one.
      </p>
      <div v-else-if="shown.length === 0" data-regex-no-matches class="flex flex-col gap-2 p-2">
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
      <UScrollArea
        v-else-if="virtualized"
        v-slot="{ item: row, index: place }"
        data-regex-virtual
        role="list"
        :aria-label="`${section} regex rules`"
        :items="shown"
        :virtualize="virtualize"
        class="shrink-0"
      >
        <RegexRuleRow
          role="listitem"
          :aria-setsize="String(shown.length)"
          :aria-posinset="String(place + 1)"
          :rule="row.rule"
          :section="section"
          :expanded="expanded[section].includes(row.key)"
          :issues="issuesByIndex.get(row.index) ?? []"
          :saving="props.saving"
          :character="props.character"
          @toggle-expand="toggleExpand(row.key)"
          @update="(patch) => onUpdate(row.index, patch)"
          @duplicate="onDuplicate(row.index)"
          v-bind="movable ? order.item(row.key) : {}"
          @delete="requestDelete(row)"
        >
          <template v-if="movable" #leading>
            <DragGrip :id="row.key" :order="order" :label="row.rule.name || 'rule'" :disabled="props.saving" />
          </template>
        </RegexRuleRow>
      </UScrollArea>
      <div
        v-else
        data-regex-list
        role="list"
        :aria-label="`${section} regex rules`"
        class="flex flex-col gap-2"
      >
        <RegexRuleRow
          v-for="(row, place) in shown"
          :key="row.key"
          role="listitem"
          :aria-setsize="String(shown.length)"
          :aria-posinset="String(place + 1)"
          :rule="row.rule"
          :section="section"
          :expanded="expanded[section].includes(row.key)"
          :issues="issuesByIndex.get(row.index) ?? []"
          :saving="props.saving"
          :character="props.character"
          @toggle-expand="toggleExpand(row.key)"
          @update="(patch) => onUpdate(row.index, patch)"
          @duplicate="onDuplicate(row.index)"
          v-bind="movable ? order.item(row.key) : {}"
          @delete="requestDelete(row)"
        >
          <template v-if="movable" #leading>
            <DragGrip :id="row.key" :order="order" :label="row.rule.name || 'rule'" :disabled="props.saving" />
          </template>
        </RegexRuleRow>
      </div>
    </component>

    <ConfirmDialog
      :open="pendingDelete !== null"
      title="Delete regex rule"
      :message="deleteMessage"
      confirm-label="Remove rule"
      :destructive="true"
      @confirm="confirmDelete"
      @cancel="pendingDelete = null"
      @update:open="(open) => { if (!open) pendingDelete = null; }"
    />
  </div>
</template>
