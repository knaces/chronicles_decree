<script setup lang="ts">
// Shared label/value rows for context + payload metadata: monospace wrapping
// values packed into as many columns as the host width allows, optional guarded clipboard copy with inline copied feedback.
import { ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import { icons } from '@/design/icons';
import { copyToClipboard } from './context-helpers';
import type { KeyValueRow } from './context-helpers';

// `amounts`: short values at the end of the line, so numbers stand under each other.
const props = defineProps<{ rows: KeyValueRow[]; amounts?: boolean }>();

const copiedKey = ref<string | null>(null);

async function copyRow(row: KeyValueRow): Promise<void> {
  if (!row.value) return;
  const ok = await copyToClipboard(row.value);
  copiedKey.value = ok ? row.key : null;
}
</script>

<template>
  <dl
    v-if="props.rows.length > 0"
    data-meta-list
    class="m-0 grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,17rem),1fr))] gap-x-6 gap-y-1 text-meta"
  >
    <div v-for="row in props.rows" :key="row.key" class="flex min-w-0 items-start gap-2">
      <dt class="text-muted" :class="props.amounts ? 'min-w-0 flex-1' : 'w-28 shrink-0'" :data-meta-label="row.key">{{ row.label }}</dt>
      <dd
        class="m-0 flex min-w-0 items-start gap-1 text-highlighted"
        :class="props.amounts ? 'max-w-1/2 text-end tabular-nums' : 'flex-1'"
        :data-meta-value="row.key">
        <code v-if="row.mono" class="min-w-0 break-all font-mono text-meta">{{ row.value }}</code>
        <span v-else class="min-w-0 break-words">{{ row.value }}</span>
        <UButton
          v-if="row.copyable && row.value"
          :icon="copiedKey === row.key ? icons.check : icons.copy"
          :aria-label="copiedKey === row.key ? `${row.label} copied` : `Copy ${row.label}`"
          :title="copiedKey === row.key ? `${row.label} copied` : `Copy ${row.label}`"
          size="xs"
          color="neutral"
          variant="ghost"
          square
          class="hit-target -my-0.5 shrink-0 text-muted"
          :data-meta-copy="row.key"
          @click="copyRow(row)"
        />
      </dd>
    </div>
  </dl>
  <p v-else class="m-0 text-meta text-muted" data-meta-empty>No data.</p>
</template>
