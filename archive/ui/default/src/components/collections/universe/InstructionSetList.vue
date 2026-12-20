<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Button, Checkbox, InputText, MultiSelect, Panel, Textarea } from 'openvue';
import { ChevronDownIcon, ChevronRightIcon } from '@/design';
import type { InstructionSet } from '@/contracts/wire.generated';
import {
  PROMPT_SCOPE_SELECT_OPTIONS,
  applyPromptScopeSelection,
  asArray,
  fieldDomId,
  moveListItem,
  promptScopeSelection,
  removeListItem,
  updateListItem,
} from '../collection-helpers';

// Editable list of card instruction sets (real universe.InstructionSet:
// name, note?, instructions, default_toggle?, required?, scope?). Scope uses
// the prompt-surface vocabulary (empty = all surfaces). Each item is a vendor
// collapsible Panel (chevron toggle); the parent may drive collapse/expand all
// through `allCollapsed`.

const props = withDefaults(
  defineProps<{
    modelValue?: InstructionSet[] | null;
    label: string;
    addLabel?: string;
    emptyText?: string;
    pathPrefix?: string;
    allCollapsed?: boolean;
  }>(),
  {
    modelValue: null,
    addLabel: 'Add instruction set',
    emptyText: 'No instruction sets yet.',
    pathPrefix: '',
    allCollapsed: false,
  },
);

const emit = defineEmits<{
  (event: 'update:modelValue', value: InstructionSet[]): void;
  (event: 'update:allCollapsed', value: boolean): void;
}>();

const items = computed<InstructionSet[]>(() =>
  Array.isArray(props.modelValue) ? props.modelValue : [],
);
const prefix = computed(() => props.pathPrefix || 'instructions');
const slug = computed(() => props.label.replace(/[^a-zA-Z0-9]+/g, '-'));
const itemNoun = computed(() => {
  const label = props.label.trim();
  return label.endsWith('s') ? label.slice(0, -1) : label;
});

function fieldId(index: number, field: string): string {
  if (props.pathPrefix) return fieldDomId(`${props.pathPrefix}.${index}.${field}`);
  return `is-${field}-${slug.value}-${index}`;
}

// Stable local keys keep expanded/collapsed state attached to an item across
// add/remove/move (instruction sets have no server id).
const itemKeys = ref<string[]>([]);
const collapsedKeys = ref<Set<string>>(new Set());
let nextKey = 0;

function makeKey(): string {
  nextKey += 1;
  return `set-${nextKey}`;
}

function keyFor(index: number): string {
  return itemKeys.value[index] ?? `set-index-${index}`;
}

function ensureKeys(count: number): void {
  if (itemKeys.value.length === count) return;
  if (itemKeys.value.length > count) {
    itemKeys.value = itemKeys.value.slice(0, count);
    return;
  }
  const next = [...itemKeys.value];
  const added: string[] = [];
  while (next.length < count) {
    const key = makeKey();
    next.push(key);
    added.push(key);
  }
  itemKeys.value = next;
  if (props.allCollapsed && added.length > 0) {
    collapsedKeys.value = new Set([...collapsedKeys.value, ...added]);
  }
}

let lastEmittedAll: boolean | null = null;

function applyAllCollapsed(collapsed: boolean): void {
  if (lastEmittedAll !== null && collapsed === lastEmittedAll) {
    lastEmittedAll = null;
    return;
  }
  lastEmittedAll = null;
  if (collapsed) collapsedKeys.value = new Set(itemKeys.value);
  else collapsedKeys.value = new Set();
}

function emitAllCollapsed(keys: readonly string[], collapsed: ReadonlySet<string>): void {
  const all = keys.length > 0 && keys.every((key) => collapsed.has(key));
  lastEmittedAll = all;
  emit('update:allCollapsed', all);
}

ensureKeys(items.value.length);
watch(
  () => items.value.length,
  (count) => ensureKeys(count),
);
watch(
  () => props.allCollapsed,
  (collapsed) => applyAllCollapsed(collapsed),
  { immediate: true },
);

function isCollapsed(index: number): boolean {
  return collapsedKeys.value.has(keyFor(index));
}

function setCollapsed(index: number, collapsed: boolean): void {
  const key = keyFor(index);
  const next = new Set(collapsedKeys.value);
  if (collapsed) next.add(key);
  else next.delete(key);
  collapsedKeys.value = next;
  emitAllCollapsed(itemKeys.value, next);
}

function emitNext(next: InstructionSet[]): void {
  emit('update:modelValue', next);
}

function add(): void {
  const key = makeKey();
  itemKeys.value = [...itemKeys.value, key];
  if (props.allCollapsed) collapsedKeys.value = new Set([...collapsedKeys.value, key]);
  emitNext([
    ...items.value,
    { name: '', instructions: '', scope: [], default_toggle: false, required: false },
  ]);
}

function update(index: number, patch: Partial<InstructionSet>): void {
  emitNext(updateListItem(items.value, index, patch));
}

function remove(index: number): void {
  if (index < 0 || index >= items.value.length) return;
  const removedKey = keyFor(index);
  const keys = [...itemKeys.value];
  keys.splice(index, 1);
  itemKeys.value = keys;
  const collapsed = new Set(collapsedKeys.value);
  collapsed.delete(removedKey);
  collapsedKeys.value = collapsed;
  emitNext(removeListItem(items.value, index));
  emitAllCollapsed(keys, collapsed);
}

function move(index: number, dir: -1 | 1): void {
  const target = index + dir;
  const keys = [...itemKeys.value];
  if (index >= 0 && target >= 0 && index < keys.length && target < keys.length) {
    const swap = keys[index] as string;
    keys[index] = keys[target] as string;
    keys[target] = swap;
    itemKeys.value = keys;
  }
  emitNext(moveListItem(items.value, index, dir));
}

function scopesOf(item: InstructionSet): string[] {
  return asArray<unknown>(item.scope).filter((entry): entry is string => typeof entry === 'string');
}

function setScopes(index: number, value: unknown): void {
  const item = items.value[index];
  update(index, { scope: applyPromptScopeSelection(value, item?.scope ?? []) });
}
</script>

<template>
  <div class="u-col u-gap-2">
    <div class="u-flex u-gap-2" style="align-items: center; justify-content: flex-end; flex-wrap: wrap">
      <Button :label="addLabel" size="small" severity="secondary" outlined @click="add" />
    </div>
    <p v-if="items.length === 0" class="u-muted" style="margin: 0">{{ emptyText }}</p>
    <Panel
      v-for="(item, index) in items"
      :key="keyFor(index)"
      :header="item.name || `${itemNoun} ${index + 1}`"
      :toggleable="true"
      :collapsed="isCollapsed(index)"
      @update:collapsed="(collapsed: boolean) => setCollapsed(index, collapsed)"
    >
      <template #toggleicon="{ collapsed }">
        <ChevronRightIcon v-if="collapsed" width="14" height="14" aria-hidden="true" />
        <ChevronDownIcon v-else width="14" height="14" aria-hidden="true" />
      </template>
      <div class="u-col u-gap-2">
        <div class="u-flex u-gap-2" style="align-items: flex-end; flex-wrap: wrap">
          <div class="u-col u-gap-1 u-grow" style="min-width: 10rem">
            <label :for="fieldId(index, 'name')">Name <span aria-hidden="true">*</span></label>
            <InputText
              :id="fieldId(index, 'name')"
              :data-field="`${prefix}.${index}.name`"
              :model-value="item.name ?? ''"
              size="small"
              @update:model-value="(value: string | undefined) => update(index, { name: value ?? '' })"
            />
          </div>
          <div class="u-flex u-gap-1">
            <Button
              label="Up"
              size="small"
              severity="secondary"
              text
              :aria-label="`Move ${label} item ${index + 1} up`"
              :disabled="index === 0"
              @click="move(index, -1)"
            />
            <Button
              label="Down"
              size="small"
              severity="secondary"
              text
              :aria-label="`Move ${label} item ${index + 1} down`"
              :disabled="index === items.length - 1"
              @click="move(index, 1)"
            />
            <Button
              label="Remove"
              size="small"
              severity="danger"
              text
              :aria-label="`Remove ${label} item ${index + 1}`"
              @click="remove(index)"
            />
          </div>
        </div>

        <div class="u-col u-gap-1">
          <label :for="fieldId(index, 'instructions')">Instructions <span aria-hidden="true">*</span></label>
          <Textarea
            :id="fieldId(index, 'instructions')"
            :data-field="`${prefix}.${index}.instructions`"
            :model-value="item.instructions ?? ''"
            :rows="3"
            style="width: 100%"
            @update:model-value="(value: string | undefined) => update(index, { instructions: value ?? '' })"
          />
        </div>

        <div class="u-col u-gap-1">
          <label :for="fieldId(index, 'note')">Note</label>
          <InputText
            :id="fieldId(index, 'note')"
            :data-field="`${prefix}.${index}.note`"
            :model-value="item.note ?? ''"
            size="small"
            placeholder="Optional one-line note"
            @update:model-value="(value: string | undefined) => update(index, { note: value ?? '' })"
          />
        </div>

        <div class="u-flex u-gap-3" style="align-items: flex-end; flex-wrap: wrap">
          <div class="u-col u-gap-1" style="min-width: 12rem">
            <label :for="fieldId(index, 'scope')">Surfaces / scopes</label>
            <MultiSelect
              :input-id="fieldId(index, 'scope')"
              :data-field="`${prefix}.${index}.scope`"
              :model-value="promptScopeSelection(scopesOf(item))"
              :options="PROMPT_SCOPE_SELECT_OPTIONS"
              option-label="label"
              option-value="value"
              display="chip"
              :show-toggle-all="false"
              placeholder="All surfaces"
              size="small"
              @update:model-value="(value: unknown) => setScopes(index, value)"
            />
          </div>
          <label class="u-flex u-gap-1" style="align-items: center">
            <Checkbox
              :model-value="item.default_toggle ?? false"
              binary
              :data-field="`${prefix}.${index}.default_toggle`"
              @update:model-value="(value: unknown) => update(index, { default_toggle: Boolean(value) })"
            />
            Default on
          </label>
          <label class="u-flex u-gap-1" style="align-items: center">
            <Checkbox
              :model-value="item.required ?? false"
              binary
              :data-field="`${prefix}.${index}.required`"
              @update:model-value="(value: unknown) => update(index, { required: Boolean(value) })"
            />
            Required
          </label>
        </div>
      </div>
    </Panel>
  </div>
</template>
