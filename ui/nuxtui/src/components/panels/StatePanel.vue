<script setup lang="ts">
// State surface body (chat.state): what the card tracks in this chat, shown
// from the card's declared `display`. A card's buttons only put text into the
// message box; the person reads and sends it.
import { computed, watch } from 'vue';
import PanelEmpty from '@/components/panels/PanelEmpty.vue';
import { icons } from '@/design/icons';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UProgress from '@nuxt/ui/components/Progress.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import UTable from '@nuxt/ui/components/Table.vue';
import type { TableColumn } from '@nuxt/ui/components/Table.vue';
import { stateSections } from '@/components/context/state-view';
import type { StateEntry, StateSection } from '@/components/context/state-view';
import { useChatStore } from '@/stores';
import type { SurfaceContext } from '@/surfaces/types';

const props = defineProps<{ context?: SurfaceContext }>();

const chat = useChatStore();
const chatId = computed(() => props.context?.chatId ?? chat.activeChatId ?? null);
const sections = computed(() => stateSections(chat.extensionRecords, chat.extensionDefinitions));

function load(): void {
  if (chatId.value) void chat.loadExtensions(chatId.value);
}
watch(chatId, load, { immediate: true });

function tableColumns(section: StateSection): TableColumn<StateEntry>[] {
  return [
    { id: 'entry', header: 'Name', cell: ({ row }) => row.original.entry },
    ...section.columns.map((column) => ({
      id: `field:${column.key}`,
      header: column.label,
      cell: ({ row }: { row: { original: StateEntry } }) =>
        row.original.fields.find((field) => field.key === column.key)?.cell.text ?? '-',
    })),
  ];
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

    <section
      v-for="section in sections"
      :key="section.key"
      class="flex min-w-0 flex-col gap-2"
      :aria-label="section.title"
      :data-state-section="`${section.extUid}:${section.namespace}`"
    >
      <h3 class="m-0 break-words text-compact font-semibold text-highlighted">{{ section.title }}</h3>
      <p v-if="section.description" class="m-0 break-words text-meta text-muted">
        {{ section.description }}
      </p>
      <p v-if="section.undeclared" class="m-0 text-meta text-muted" data-state-undeclared>
        The card no longer declares these, so the model does not see them.
      </p>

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
        <h4 class="m-0 break-words text-compact font-medium text-highlighted">{{ entry.entry }}</h4>
        <dl class="m-0 flex min-w-0 flex-col gap-2">
          <div v-for="field in entry.fields" :key="field.key" class="min-w-0" :data-state-field="field.key">
            <div class="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3">
              <dt class="text-meta text-muted">{{ field.label }}</dt>
              <dd class="m-0 min-w-0 break-words text-compact text-default">
                <span v-if="field.cell.kind === 'badges'" class="flex flex-wrap gap-1">
                  <UBadge
                    v-for="(item, index) in field.cell.items"
                    :key="index"
                    :label="item"
                    color="neutral"
                    variant="subtle"
                    size="sm"
                    class="max-w-full whitespace-normal break-words"
                  />
                </span>
                <template v-else>{{ field.cell.text }}</template>
              </dd>
            </div>
            <UProgress
              v-if="field.cell.kind === 'meter'"
              :model-value="field.cell.value"
              :max="field.cell.max"
              size="sm"
              class="mt-1"
              :aria-label="field.label"
            />
          </div>
        </dl>
        <div v-if="entry.actions.length > 0" class="flex flex-wrap gap-2">
          <UButton
            v-for="(action, index) in entry.actions"
            :key="index"
            :label="action.label"
            :title="`Write in the message box: ${action.text}`"
            size="xs"
            color="neutral"
            variant="outline"
            class="touch-target"
            data-state-action
            @click="chat.addToDraft(action.text)"
          />
        </div>
      </UCard>
    </section>
  </div>
</template>
