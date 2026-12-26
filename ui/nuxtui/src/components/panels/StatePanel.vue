<script setup lang="ts">
// State surface body (chat.state): what the card tracks in this chat, shown
// through the displays the card lists. Every value can be edited in place. A
// card's buttons only put text into the message box; the person sends it.
import { computed, h, ref, watch } from 'vue';
import PanelEmpty from '@/components/panels/PanelEmpty.vue';
import StateFields from '@/components/panels/StateFields.vue';
import StateLayout from '@/components/panels/StateLayout.vue';
import StateValue from '@/components/panels/StateValue.vue';
import { icons } from '@/design/icons';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UCollapsible from '@nuxt/ui/components/Collapsible.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import UTable from '@nuxt/ui/components/Table.vue';
import type { TableColumn } from '@nuxt/ui/components/Table.vue';
import { stateSections, withValueAt } from '@/components/context/state-view';
import type { StateAction, StateEntry, StateField, StateSection } from '@/components/context/state-view';
import { useChatStore } from '@/stores';
import type { SurfaceContext } from '@/surfaces/types';

const props = defineProps<{ context?: SurfaceContext }>();

const chat = useChatStore();
const chatId = computed(() => props.context?.chatId ?? chat.activeChatId ?? null);
const sections = computed(() => stateSections(chat.extensionRecords, chat.extensionDefinitions, chat.extensionLayouts));
/** What the person opened or closed; the card decides the rest. */
const toggled = ref<Record<string, boolean>>({});
const saveError = ref<string | null>(null);
/** The reply being written was asked for with the values as they are. */
const locked = computed(() => chat.isGenerating === true);

function load(): void {
  if (chatId.value) void chat.loadExtensions(chatId.value);
}
watch(
  chatId,
  () => {
    toggled.value = {};
    saveError.value = null;
    load();
  },
  { immediate: true },
);

async function save(field: StateField, value: unknown): Promise<void> {
  saveError.value = await chat.setStoredValue(field.record, withValueAt(field.record.value, field.path, value));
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
          ? h(StateValue, { field, disabled: locked.value, onSave: (value: unknown) => void save(field, value) })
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
  <div class="flex min-w-0 flex-col gap-4 p-3" data-state-panel>
    <UAlert
      v-if="chat.extensionsError"
      color="error"
      variant="subtle"
      role="alert"
      :title="chat.extensionsError.message"
      :actions="[{ label: 'Retry', color: 'neutral', variant: 'outline', class: 'touch-target', onClick: load }]"
    />
    <UAlert
      v-if="saveError"
      color="error"
      variant="subtle"
      role="alert"
      title="The value was not saved"
      :description="saveError"
      close
      data-state-save-error
      @update:open="saveError = null"
    />
    <USkeleton
      v-if="sections.length === 0 && chat.extensionsLoading"
      class="h-16 w-full"
      aria-label="Loading state"
    />
    <PanelEmpty
      v-else-if="sections.length === 0 && !chat.extensionsError"
      data-state-empty
      :icon="icons.info"
      title="State"
      text="Nothing is tracked in this chat yet. A card that tracks things, such as health or items, shows them here once a reply changes them."
    />
    <p v-if="locked && sections.length > 0" class="m-0 text-meta text-muted" data-state-locked>
      Values can be edited once the reply is finished.
    </p>

    <UCollapsible
      v-for="section in sections"
      :key="section.key"
      as="section"
      :open="toggled[section.key] ?? section.show"
      class="min-w-0"
      :ui="{ content: 'flex min-w-0 flex-col gap-2 pt-2' }"
      :aria-label="section.title"
      :data-state-section="`${section.extUid}:${section.namespace}`"
      @update:open="toggled[section.key] = $event"
    >
      <UButton
        :label="section.title"
        color="neutral"
        variant="ghost"
        size="sm"
        block
        :trailing-icon="icons.chevronDown"
        class="touch-target group justify-between px-1 text-left font-semibold"
        :ui="{ label: 'whitespace-normal break-words', trailingIcon: 'transition-transform group-data-[state=open]:rotate-180' }"
        data-state-toggle
      />
      <template #content>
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
          <StateLayout v-if="entry.layout" :nodes="entry.layout" :entry="entry" :disabled="locked" @save="save" />
          <template v-else>
            <h4 v-if="entry.entry" class="m-0 break-words text-compact font-medium text-highlighted">{{ entry.entry }}</h4>
            <StateFields :fields="entry.fields" :disabled="locked" @save="save" />
          </template>
          <div v-if="entry.actions.length > 0" class="flex flex-wrap gap-2">
            <component :is="actionButton(action, index)" v-for="(action, index) in entry.actions" :key="index" />
          </div>
        </UCard>
      </template>
    </UCollapsible>
  </div>
</template>
