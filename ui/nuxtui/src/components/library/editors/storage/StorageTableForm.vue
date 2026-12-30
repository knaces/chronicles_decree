<script setup lang="ts">
// One table of a card's storage: its names, its fields, and the entries a new
// chat starts with.
import { computed } from 'vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import FormField from '@/components/container/FormField.vue';
import NestedList from '@/components/library/editors/NestedList.vue';
import CommitInput from './CommitInput.vue';
import StoredValueInput from './StoredValueInput.vue';
import * as core from './storage-core';
import type { JsonObject } from '@/contracts/common';
import type { StorageCard } from '@/composables/use-picture-galleries';

const props = defineProps<{ definition: JsonObject; index: number; card: StorageCard; saving?: boolean }>();
const emit = defineEmits<{ change: [definition: JsonObject] }>();

const table = computed(() => core.tablesOf(props.definition)[props.index]!);
const name = computed(() => core.text(table.value.name));
const fields = computed(() => core.fieldsOf(table.value));
const entries = computed(() => Object.entries(core.entriesOf(props.definition, name.value)));
const entryNames = computed(() => entries.value.map(([entry]) => entry));

function set(changes: Record<string, unknown>): void {
  emit('change', core.setTable(props.definition, props.index, changes));
}
function setField(index: number, changes: Record<string, unknown>): void {
  emit('change', core.setField(props.definition, props.index, index, changes));
}
function setEntryField(entry: string, field: string, value: unknown): void {
  const old = core.entriesOf(props.definition, name.value)[entry] as JsonObject;
  emit('change', core.setEntry(props.definition, name.value, entry, core.patched(old, { [field]: value })));
}
const isGroup = (value: unknown): value is JsonObject => core.fitsType('object', value);
</script>

<template>
  <div class="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,14rem),1fr))] items-start gap-x-6 gap-y-3">
    <FormField label="Name" name="table_name" help="What commands and layouts call the table. A new name is followed by the displays, starting entries and short commands of this card, but not by the text of regex rules, instructions and layouts." required>
      <CommitInput
        :data-storage-table-name="index"
        :model-value="name"
        :clean="core.cleanName"
        :check="(next) => core.nameError(next, core.namesBeside(core.tablesOf(definition), index))"
        @commit="emit('change', core.renameTable(definition, index, $event))"
      />
    </FormField>
    <FormField label="Title" name="table_label" help="What the State panel and the prompt call it.">
      <UInput
        :data-storage-table-label="index"
        :model-value="core.text(table.label)"
        class="w-full"
        @update:model-value="set({ label: String($event ?? '') || undefined })"
      />
    </FormField>
    <FormField label="Description" name="table_description" help="Shown to the user above the values.">
      <UInput
        :model-value="core.text(table.description)"
        class="w-full"
        @update:model-value="set({ description: String($event ?? '') || undefined })"
      />
    </FormField>
  </div>
  <p class="m-0 break-words text-xs text-muted">
    A regex rule or a reply stores values with
    <code class="break-all font-mono text-default" data-storage-command>{{ core.writeCommand(definition, table) }}</code>
  </p>

  <NestedList
    name="storage-field"
    :list-key="String(index)"
    title="Fields"
    noun="field"
    help="What every entry of this table holds."
    empty="No fields: each entry holds one value, such as a place or a number."
    :items="fields"
    :title-of="core.titleOf"
    :summary-of="core.fieldSummary"
    :disabled="saving"
    @add="emit('change', core.addField(definition, index))"
    @move="(from, to) => emit('change', core.moveField(definition, index, from, to))"
    @duplicate="(at) => emit('change', core.duplicateField(definition, index, at))"
    @remove="(at) => emit('change', core.removeField(definition, index, at))"
  >
    <template #default="{ item: field, index: at }">
      <div class="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,11rem),1fr))] items-start gap-x-6 gap-y-3">
        <FormField label="Name" name="field_name" help="What commands and layouts call the field, such as hp." required>
          <CommitInput
            :data-storage-field-name="`${index}:${at}`"
            :model-value="core.text(field.name)"
            :check="(next) => core.plainNameError(next, core.namesBeside(fields, at))"
            @commit="emit('change', core.renameField(definition, index, at, $event))"
          />
        </FormField>
        <FormField label="Title" name="field_label" help="What the State panel calls it.">
          <UInput
            :model-value="core.text(field.label)"
            class="w-full"
            @update:model-value="setField(at, { label: String($event ?? '') || undefined })"
          />
        </FormField>
        <FormField label="Type" name="field_type">
          <USelect
            :data-storage-field-type="`${index}:${at}`"
            :model-value="core.text(field.type) || undefined"
            :items="core.FIELD_TYPES"
            placeholder="Any value"
            class="w-full"
            @update:model-value="emit('change', core.setFieldType(definition, index, at, String($event)))"
          />
        </FormField>
        <FormField label="Starts at" name="field_default" help="What a new entry begins with, before the first change to it.">
          <StoredValueInput
            :card="card"
            :data-storage-field-default="`${index}:${at}`"
            :value="field.default"
            :type="core.text(field.type)"
            label="Starts at"
            @update="setField(at, { default: $event })"
          />
        </FormField>
        <template v-if="!field.type || core.isNumeric(field.type)">
          <FormField
            v-for="bound in (['min', 'max'] as const)"
            :key="bound"
            :label="bound === 'min' ? 'Lowest' : 'Highest'"
            :name="`field_${bound}`"
            :help="
              bound === 'min'
                ? 'A number, or the name of another field that holds it. No change goes below it.'
                : 'A number, or the name of another field that holds it, such as max_hp. No change goes above it, and the value is drawn as a bar.'
            "
          >
            <CommitInput
              :data-storage-field-bound="`${index}:${at}:${bound}`"
              :model-value="field[bound] === undefined ? '' : String(field[bound])"
              :check="(next) => core.boundError(next, core.namesBeside(fields, at))"
              placeholder="No limit"
              @commit="setField(at, { [bound]: core.boundOf($event) })"
            />
          </FormField>
        </template>
      </div>
    </template>
  </NestedList>

  <NestedList
    name="storage-entry"
    :list-key="String(index)"
    title="Starting entries"
    noun="entry"
    help="What a new chat has in this table before the first message, such as the hero or a shop."
    empty="None: the table starts empty and replies fill it."
    unordered
    :items="entries"
    :title-of="([entry]) => entry"
    :summary-of="([, value]) => core.entrySummary(value)"
    :disabled="saving"
    @add="emit('change', core.addEntry(definition, table))"
    @duplicate="(at) => emit('change', core.duplicateEntry(definition, name, entryNames[at]!))"
    @remove="(at) => emit('change', core.removeEntry(definition, name, entryNames[at]!))"
  >
    <template #default="{ item: [entry, value], index: at }">
      <div class="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,11rem),1fr))] items-start gap-x-6 gap-y-3">
        <FormField label="Name" name="entry_name" help="Who or what the values belong to. Macros such as {{user}} are not filled in here." required>
          <CommitInput
            :data-storage-entry-name="`${index}:${at}`"
            :model-value="entry"
            :check="(next) => core.plainNameError(next, entryNames.filter((other) => other !== entry))"
            @commit="emit('change', core.renameEntry(definition, name, entry, $event))"
          />
        </FormField>
        <template v-if="isGroup(value)">
          <FormField v-for="field in core.entryFields(table, value)" :key="field.name" :label="field.label" :name="`entry_${field.name}`">
            <StoredValueInput
            :card="card"
              :data-storage-entry-value="`${index}:${at}:${field.name}`"
              :value="field.value"
              :type="field.type"
              :label="field.label"
              @update="setEntryField(entry, field.name, $event)"
            />
          </FormField>
        </template>
        <FormField v-else label="Value" name="entry_value">
          <StoredValueInput
            :card="card"
            :data-storage-entry-value="`${index}:${at}`"
            :value="value"
            type=""
            label="Value"
            @update="emit('change', core.setEntry(definition, name, entry, $event ?? ''))"
          />
        </FormField>
      </div>
    </template>
  </NestedList>
</template>
