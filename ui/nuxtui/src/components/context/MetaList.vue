<script setup lang="ts">
// Shared label/value rows for context + payload metadata: monospace wrapping
// values, optional guarded clipboard copy with inline copied feedback.
import { ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UTable from '@nuxt/ui/components/Table.vue';
import { icons } from '@/design/icons';
import { copyToClipboard } from './context-helpers';
import type { KeyValueRow } from './context-helpers';

const props = defineProps<{ rows: KeyValueRow[] }>();

const columns = [
  { accessorKey: 'label', header: 'Field', size: 112, meta: { class: { td: 'w-28' } } },
  { accessorKey: 'value', header: 'Value' },
];

const copiedKey = ref<string | null>(null);

async function copyRow(row: KeyValueRow): Promise<void> {
  if (!row.value) return;
  const ok = await copyToClipboard(row.value);
  copiedKey.value = ok ? row.key : null;
}
</script>

<template>
  <UTable
    v-if="props.rows.length > 0"
    data-meta-list
    :data="props.rows"
    :columns="columns"
    :ui="{
      root: 'min-w-0 overflow-visible',
      base: 'w-full table-fixed',
      th: 'px-2 py-1 text-meta whitespace-normal',
      td: 'px-2 py-1 text-meta align-top whitespace-normal break-words',
    }"
  >
    <template #label-cell="{ row }">
      <span class="text-muted" :data-meta-label="row.original.key">{{ row.original.label }}</span>
    </template>
    <template #value-cell="{ row }">
      <div class="flex min-w-0 flex-wrap items-center gap-1 text-highlighted" :data-meta-value="row.original.key">
        <code v-if="row.original.mono" class="min-w-0 break-all font-mono text-meta">{{ row.original.value }}</code>
        <span v-else class="min-w-0 break-words">{{ row.original.value }}</span>
        <UButton
          v-if="row.original.copyable && row.original.value"
          :icon="copiedKey === row.original.key ? icons.check : icons.copy"
          :aria-label="copiedKey === row.original.key ? `${row.original.label} copied` : `Copy ${row.original.label}`"
          size="xs"
          color="neutral"
          variant="ghost"
          square
          class="shrink-0 hit-target"
          :data-meta-copy="row.original.key"
          @click="copyRow(row.original)"
        />
      </div>
    </template>
  </UTable>
  <p v-else class="m-0 text-meta text-muted" data-meta-empty>No data.</p>
</template>
