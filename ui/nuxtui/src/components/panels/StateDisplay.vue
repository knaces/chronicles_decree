<script setup lang="ts">
// What one display of the State panel shows: its records as cards, as a table,
// or in the card's own layout. The panel and a display's own window share it.
// A card's buttons only put text into the message box; the person sends it.
import { h } from 'vue';
import StateFields from '@/components/panels/StateFields.vue';
import StateLayout from '@/components/panels/StateLayout.vue';
import StateValue from '@/components/panels/StateValue.vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UTable from '@nuxt/ui/components/Table.vue';
import type { TableColumn } from '@nuxt/ui/components/Table.vue';
import type { StateAction, StateEntry, StateField, StateSection } from '@/components/context/state-view';
import { useChatStore } from '@/stores';

const props = defineProps<{
  section: StateSection;
  disabled: boolean;
  /** Only a picture of the display: its buttons do nothing. */
  preview?: boolean;
}>();
const emit = defineEmits<{ save: [field: StateField, value: unknown] }>();

const chat = useChatStore();

function save(field: StateField, value: unknown): void {
  emit('save', field, value);
}

function actionButton(action: StateAction, index: number) {
  return h(UButton, {
    key: index,
    label: action.label,
    title: `Write in the message box: ${action.text}`,
    size: 'xs',
    color: 'neutral',
    variant: 'outline',
    class: 'touch-target',
    disabled: props.preview,
    'data-state-action': '',
    onClick: () => chat.addToDraft(action.text),
  });
}

function tableColumns(section: StateSection): TableColumn<StateEntry>[] {
  const columns: TableColumn<StateEntry>[] = [
    { id: 'entry', header: 'Name', cell: ({ row }) => row.original.entry },
    ...section.columns.map((column) => ({
      id: `field:${column.key}`,
      header: column.label,
      cell: ({ row }: { row: { original: StateEntry } }) => {
        const field = row.original.fields.find((item) => item.key === column.key);
        return field
          ? h(StateValue, { field, disabled: props.disabled, thumb: true, onSave: (value: unknown) => save(field, value) })
          : '-';
      },
    })),
  ];
  if (section.entries.some((entry) => entry.actions.length > 0)) {
    columns.push({
      id: 'actions',
      header: '',
      cell: ({ row }) => h('div', { class: 'flex flex-wrap gap-2' }, row.original.actions.map(actionButton)),
    });
  }
  return columns;
}
</script>

<template>
  <div class="flex min-w-0 flex-col gap-2">
    <p v-if="section.description" class="m-0 break-words text-meta text-muted">
      {{ section.description }}
    </p>
    <p v-if="section.undeclared" class="m-0 text-meta text-muted" data-state-undeclared>
      The card no longer declares these, so the model does not see them.
    </p>
    <UAlert
      v-if="section.layoutError"
      color="warning"
      variant="subtle"
      title="The card's layout has a mistake, so this is the plain list"
      :description="section.layoutError"
      data-state-layout-error
    />
    <UTable
      v-if="section.view === 'table'"
      :data="section.entries"
      :columns="tableColumns(section)"
      :caption="section.title"
      class="min-w-0"
    />
    <UCard
      v-for="entry in section.view === 'cards' ? section.entries : []"
      :key="entry.key"
      :ui="{ body: 'flex min-w-0 flex-col gap-2 p-3 sm:p-3' }"
      :data-state-entry="entry.entry"
    >
      <StateLayout v-if="entry.layout" :nodes="entry.layout" :entry="entry" :disabled="disabled" @save="save" />
      <template v-else>
        <h4 v-if="entry.entry" class="m-0 break-words text-compact font-medium text-highlighted">{{ entry.entry }}</h4>
        <StateFields :fields="entry.fields" :disabled="disabled" @save="save" />
      </template>
      <div v-if="entry.actions.length > 0" class="flex flex-wrap gap-2">
        <component :is="actionButton(action, index)" v-for="(action, index) in entry.actions" :key="index" />
      </div>
    </UCard>
  </div>
</template>
