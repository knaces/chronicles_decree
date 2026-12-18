<script setup lang="ts">
import { computed, ref } from 'vue';
import { Button, Fieldset, InputText, Panel, Tag } from 'openvue';
import { ChevronDownIcon, ChevronRightIcon } from '@/design';
import { useCollectionsStore } from '@/stores';
import type { CollectionKind } from '@/stores';
import type { UniverseLoreEntry } from '@/contracts/wire.generated';
import {
  asArray,
  fieldDomId,
  getPathValue,
  isPlainObject,
  moveListItem,
  updateListItem,
} from './collection-helpers';
import LoreEntrySpecEditor from '../lorebook/LoreEntrySpecEditor.vue';
import {
  conditionSummary,
  createDefaultLoreSpec,
  specRecord,
} from '../lorebook/lorebook-helpers';

// Editable embedded lore-entry list (`{key, position, spec}[]`) shared by
// universe `data.lorebook` and character `data.entries`. Writes nested draft
// paths; reorder/remove reassign sequential positions; each spec uses the
// shared structured lore spec editor.

const props = withDefaults(
  defineProps<{
    kind: CollectionKind;
    pathPrefix: string;
    legend?: string;
    addLabel?: string;
    emptyText?: string;
    description?: string;
  }>(),
  {
    legend: 'Lore entries',
    addLabel: 'Add entry',
    emptyText: 'No entries yet.',
    description: '',
  },
);

const collections = useCollectionsStore();

const value = computed<Record<string, unknown>>(
  () => collections.workspace(props.kind).draft?.value ?? {},
);
const rawList = computed<unknown[]>(() => asArray<unknown>(getPathValue(value.value, props.pathPrefix)));
const entries = computed<Record<string, unknown>[]>(() => rawList.value as Record<string, unknown>[]);
const expanded = ref<number | null>(0);

function specFor(entry: Record<string, unknown>): Record<string, unknown> {
  return specRecord(entry.spec);
}

function summaryFor(entry: Record<string, unknown>): string {
  return conditionSummary(specFor(entry));
}

function nextKey(): string {
  const used = new Set(
    entries.value
      .map((entry) => (typeof entry.key === 'string' ? entry.key.trim() : ''))
      .filter((key) => key.length > 0),
  );
  if (!used.has('new-entry')) return 'new-entry';
  let n = 2;
  while (used.has(`new-entry-${n}`)) n += 1;
  return `new-entry-${n}`;
}

function writeEntries(next: Record<string, unknown>[]): void {
  const positioned = next.map((entry, index) => ({ ...entry, position: index }));
  collections.setField(props.kind, props.pathPrefix, positioned);
}

function addEntry(): void {
  const next: UniverseLoreEntry & Record<string, unknown> = {
    key: nextKey(),
    position: entries.value.length,
    spec: createDefaultLoreSpec(),
  };
  const list = [...entries.value, next];
  writeEntries(list);
  expanded.value = list.length - 1;
}

function updateEntry(index: number, patch: Record<string, unknown>): void {
  const next = updateListItem(entries.value, index, patch);
  collections.setField(props.kind, props.pathPrefix, next);
}

function setKey(index: number, text: string | undefined): void {
  updateEntry(index, { key: text ?? '' });
}

function setSpec(index: number, nextSpec: Record<string, unknown>): void {
  updateEntry(index, { spec: nextSpec });
}

function removeEntry(index: number): void {
  writeEntries(entries.value.filter((_, i) => i !== index));
  expanded.value = null;
}

function moveEntry(index: number, dir: -1 | 1): void {
  writeEntries(moveListItem(entries.value, index, dir));
  expanded.value = null;
}

function onEntryCollapsed(index: number, collapsed: boolean): void {
  if (collapsed) {
    if (expanded.value === index) expanded.value = null;
  } else {
    expanded.value = index;
  }
}
</script>

<template>
  <Fieldset :legend="legend">
    <div class="u-col u-gap-2">
      <div class="u-flex u-gap-2" style="align-items: center; justify-content: space-between; flex-wrap: wrap">
        <span v-if="description" class="u-muted" style="font-size: 0.85rem">{{ description }}</span>
        <Button :label="addLabel" size="small" severity="secondary" outlined @click="addEntry" />
      </div>
      <p v-if="entries.length === 0" class="u-muted" style="margin: 0">{{ emptyText }}</p>

      <Panel
        v-for="(entry, index) in entries"
        :key="index"
        :header="typeof entry.key === 'string' && entry.key.trim() ? entry.key : `Entry ${index + 1}`"
        :toggleable="true"
        :collapsed="expanded !== index"
        @update:collapsed="(collapsed: boolean) => onEntryCollapsed(index, collapsed)"
      >
        <template #toggleicon="{ collapsed }">
          <ChevronRightIcon v-if="collapsed" width="14" height="14" aria-hidden="true" />
          <ChevronDownIcon v-else width="14" height="14" aria-hidden="true" />
        </template>
        <template #header>
          <div class="u-flex u-gap-2 u-grow" style="align-items: flex-end; flex-wrap: wrap">
            <div class="u-col u-gap-1 u-grow" style="min-width: 9rem">
              <label :for="fieldDomId(`${pathPrefix}.${index}.key`)">
                Entry key <span aria-hidden="true">*</span>
              </label>
              <InputText
                :id="fieldDomId(`${pathPrefix}.${index}.key`)"
                :data-field="`${pathPrefix}.${index}.key`"
                :model-value="typeof entry.key === 'string' ? entry.key : ''"
                size="small"
                placeholder="unique key"
                @update:model-value="(next: string | undefined) => setKey(index, next)"
              />
            </div>
            <Tag :value="summaryFor(entry)" severity="secondary" />
          </div>
        </template>
        <template #icons>
          <div class="u-flex u-gap-1">
            <Button
              label="Up"
              size="small"
              severity="secondary"
              text
              :aria-label="`Move entry ${index + 1} up`"
              :disabled="index === 0"
              @click="moveEntry(index, -1)"
            />
            <Button
              label="Down"
              size="small"
              severity="secondary"
              text
              :aria-label="`Move entry ${index + 1} down`"
              :disabled="index === entries.length - 1"
              @click="moveEntry(index, 1)"
            />
            <Button
              label="Remove"
              size="small"
              severity="danger"
              text
              :aria-label="`Remove entry ${index + 1}`"
              @click="removeEntry(index)"
            />
          </div>
        </template>
        <LoreEntrySpecEditor
          :model-value="specFor(entry)"
          :path-prefix="`${pathPrefix}.${index}.spec`"
          @update:model-value="(next) => setSpec(index, next)"
        />
      </Panel>
    </div>
  </Fieldset>
</template>
