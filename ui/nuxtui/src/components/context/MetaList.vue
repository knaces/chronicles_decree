<script setup lang="ts">
// Shared label/value rows for context + payload metadata: monospace wrapping
// values, optional guarded clipboard copy with inline copied feedback.
import { ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import { icons } from '@/design/icons';
import { copyToClipboard } from './context-helpers';
import type { KeyValueRow } from './context-helpers';

const props = defineProps<{ rows: KeyValueRow[] }>();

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
    class="m-0 grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-1 text-meta"
  >
    <template v-for="row in props.rows" :key="row.key">
      <dt class="text-muted" :data-meta-label="row.key">{{ row.label }}</dt>
      <dd
        class="m-0 flex min-w-0 flex-wrap items-center gap-1 text-highlighted"
        :data-meta-value="row.key"
      >
        <code v-if="row.mono" class="min-w-0 break-all font-mono text-meta">{{ row.value }}</code>
        <span v-else class="min-w-0 break-words">{{ row.value }}</span>
        <UButton
          v-if="row.copyable && row.value"
          :icon="copiedKey === row.key ? icons.check : icons.copy"
          :aria-label="copiedKey === row.key ? `${row.label} copied` : `Copy ${row.label}`"
          size="xs"
          color="neutral"
          variant="ghost"
          square
          class="shrink-0 hit-target"
          :data-meta-copy="row.key"
          @click="copyRow(row)"
        />
      </dd>
    </template>
  </dl>
  <p v-else class="m-0 text-meta text-muted" data-meta-empty>No data.</p>
</template>
