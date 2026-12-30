<script setup lang="ts">
// One display of a card's storage: which table the State panel shows and how,
// with the result beside it.
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import FormField from '@/components/container/FormField.vue';
import NestedList from '@/components/library/editors/NestedList.vue';
import { duplicateArrayItem, moveArrayItem } from '../editor-helpers';
import CommitInput from './CommitInput.vue';
import StoragePreview from './StoragePreview.vue';
import * as core from './storage-core';
import type { JsonObject } from '@/contracts/common';
import type { StorageCard } from '@/composables/use-picture-galleries';

const props = defineProps<{ definition: JsonObject; index: number; card: StorageCard; saving?: boolean }>();
const emit = defineEmits<{ change: [definition: JsonObject] }>();

const VIEWS = [
  { value: 'cards', label: 'Cards' },
  { value: 'table', label: 'Table' },
];

const display = computed(() => core.displaysIn(props.definition)[props.index]!);
const table = computed(() => core.tablesOf(props.definition).find((item) => item.name === display.value.data));
const tables = computed(() =>
  core.tablesOf(props.definition).map((item) => ({ value: core.text(item.name), label: core.titleOf(item) })));
const fields = computed(() =>
  core.fieldsOf(table.value).map((item) => ({ value: core.text(item.name), label: core.titleOf(item) })));
const chosen = computed(() => (Array.isArray(display.value.fields) ? display.value.fields.map(String) : []));

function set(changes: Record<string, unknown>): void {
  emit('change', core.setDisplay(props.definition, props.index, changes));
}
function setActions(change: (list: JsonObject[]) => JsonObject[]): void {
  emit('change', core.setActions(props.definition, props.index, change));
}
const setAction = (at: number, changes: Record<string, unknown>): void =>
  setActions((list) => list.map((item, i) => (i === at ? core.patched(item, changes) : item)));
</script>

<template>
  <div class="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,14rem),1fr))] items-start gap-x-6 gap-y-3">
    <FormField label="Table" name="display_table" required>
      <USelect
        :data-storage-display-table="index"
        :model-value="core.text(display.data)"
        :items="tables"
        class="w-full"
        @update:model-value="emit('change', core.setDisplayTable(definition, index, String($event)))"
      />
    </FormField>
    <FormField label="Title" name="display_label" help="Its heading in the State panel. Empty uses the title of the table.">
      <UInput
        :data-storage-display-label="index"
        :model-value="core.text(display.label)"
        class="w-full"
        @update:model-value="set({ label: String($event ?? '') || undefined })"
      />
    </FormField>
    <FormField label="Name" name="display_name" help="Keeps its place in the panel when the user orders the displays. Each needs one of its own." required>
      <CommitInput
        :model-value="core.text(display.name)"
        :clean="core.cleanName"
        :check="(next) => core.nameError(next, core.namesBeside(core.displaysIn(definition), index))"
        @commit="set({ name: $event })"
      />
    </FormField>
    <FormField v-if="!display.layout" label="Shown as" name="display_view" help="Cards show one box for each entry, a table one row.">
      <USelect
        :data-storage-display-view="index"
        :model-value="display.view === 'table' ? 'table' : 'cards'"
        :items="VIEWS"
        class="w-full"
        @update:model-value="set({ view: $event })"
      />
    </FormField>
    <FormField v-if="!display.layout && fields.length > 0" label="Fields" name="display_fields" help="Which fields show, in the order you pick them. None picked shows all.">
      <USelectMenu
        :data-storage-display-fields="index"
        :model-value="chosen"
        :items="fields"
        value-key="value"
        multiple
        placeholder="All fields"
        class="w-full"
        @update:model-value="set({ fields: $event.length > 0 ? $event : undefined })"
      />
    </FormField>
    <FormField label="Open at start" name="display_show" help="Whether it is open until the user closes it. A chat whose card has an open display starts with the State panel open.">
      <USwitch
        :data-storage-display-show="index"
        :model-value="display.show !== false"
        aria-label="Open at start"
        @update:model-value="set({ show: $event ? undefined : false })"
      />
    </FormField>
  </div>

  <div class="@container min-w-0">
  <div class="grid min-w-0 grid-cols-1 items-start gap-x-6 gap-y-3 @2xl:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]">
    <FormField
      label="Own layout"
      name="display_layout"
      help="Draws each entry your way. Tags: div, p, span, b, i, small, h3, h4, ul, ol, li, table, tr, th, td, mark (a badge), progress (a bar), img (a picture), hr, br. {{= entry }} is the entry's name, {{= value.hp }} one of its fields, img src=&quot;{{= value.look }}&quot; the picture a field names; expressions work as in commands. Classes: row, columns, box, right, center, big, muted, good, warn, bad, accent. hidden=&quot;{{= condition }}&quot; leaves a tag out."
    >
      <UTextarea
        :data-storage-display-layout="index"
        :model-value="core.text(display.layout)"
        autoresize
        :rows="6"
        :maxrows="24"
        spellcheck="false"
        placeholder="Empty: the cards or table above"
        class="w-full"
        :ui="{ base: 'font-mono text-meta' }"
        @update:model-value="set({ layout: String($event ?? '') || undefined })"
      />
      <UButton
        v-if="!display.layout"
        :data-storage-display-starter="index"
        label="Start from a simple layout"
        size="sm"
        color="neutral"
        variant="outline"
        class="touch-target mt-2"
        @click="set({ layout: core.starterLayout(table, display.fields) })"
      />
    </FormField>
    <StoragePreview class="@2xl:sticky @2xl:top-0" :definition="definition" :display="display" :card="card" />
  </div>
  </div>

  <NestedList
    name="storage-action"
    :list-key="String(index)"
    title="Buttons"
    noun="button"
    help="Shown with every entry. A button writes a text into the message box; the user reads and sends it."
    empty="None."
    :items="core.actionsOf(display)"
    :title-of="(action) => core.text(action.label) || 'Unnamed'"
    :summary-of="(action) => core.text(action.text)"
    :disabled="saving"
    :full="core.actionsOf(display).length >= core.MAX_ACTIONS"
    @add="setActions((list) => [...list, { label: 'Button', text: '{entry}' }])"
    @move="(from, to) => setActions((list) => moveArrayItem(list, from, to))"
    @duplicate="(at) => setActions((list) => duplicateArrayItem(list, at))"
    @remove="(at) => setActions((list) => list.filter((_, i) => i !== at))"
  >
    <template #default="{ item: action, index: at }">
      <div class="grid min-w-0 grid-cols-1 items-start gap-3 sm:grid-cols-[1fr_2fr]">
        <FormField label="Label" name="action_label" required>
          <UInput :model-value="core.text(action.label)" maxlength="40" class="w-full" @update:model-value="setAction(at, { label: String($event ?? '') })" />
        </FormField>
        <FormField label="Text" name="action_text" help="{entry} is the entry's name, {hp} one of its fields." required>
          <UInput :model-value="core.text(action.text)" maxlength="500" class="w-full" @update:model-value="setAction(at, { text: String($event ?? '') })" />
        </FormField>
      </div>
    </template>
  </NestedList>
</template>
