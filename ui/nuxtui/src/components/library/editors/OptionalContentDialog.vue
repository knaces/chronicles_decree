<script setup lang="ts">
// What a card or character sends only when it is chosen or triggered: a summary,
// then every item by kind with its size and what brings it in.
import { computed } from 'vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import { aboutTokens } from '@/components/panels/lore-helpers';
import LoreTrigger from './LoreTrigger.vue';
import type { OptionalGroup, OptionalItem } from './content-size';

const props = defineProps<{
  groups: readonly OptionalGroup[];
  /** What works without taking tokens, in words. */
  free: readonly string[];
  /** Tokens of each text, as far as counted. */
  tokens: ReadonlyMap<string, number>;
  failed?: boolean;
  /** Where nothing can be edited: no way to a tab. */
  reading?: boolean;
}>();
const emit = defineEmits<{ close: []; open: [tab: string] }>();

const sizeOf = (item: OptionalItem): number | undefined => (item.text.trim() ? props.tokens.get(item.text) : 0);

/** Nothing until every item is counted: half a sum is a wrong one. */
function sum(items: readonly OptionalItem[]): string {
  const sizes = items.map(sizeOf);
  if (sizes.some((size) => size === undefined)) return '';
  return `${aboutTokens(sizes.reduce<number>((total, size) => total + size!, 0))} tokens`;
}
const all = computed(() => props.groups.flatMap((group) => group.items));
const summary = computed(() => {
  const count = `${all.value.length} ${all.value.length === 1 ? 'item' : 'items'}`;
  if (props.failed) return `${count}. Token count unavailable`;
  const size = sum(all.value);
  return size ? `${count}, ${size} in all` : `${count}. Counting tokens...`;
});
</script>

<template>
  <DialogContainer mode="modal" informational open title="Optional / triggered" @update:open="emit('close')">
    <template #body>
      <div class="flex min-w-0 flex-col gap-3 p-3 text-sm" data-optional-content>
        <div>
          <p class="m-0 font-medium text-highlighted" role="status" data-optional-content-summary>{{ summary }}</p>
          <p class="m-0 text-muted">Each is sent only when it is chosen or triggered.</p>
          <p v-if="props.free.length > 0" class="m-0 text-muted">Not in this list: {{ props.free.join(' and ') }}, which take no tokens.</p>
        </div>
        <UCard
          v-for="group in props.groups"
          :key="group.key"
          as="section"
          :aria-label="group.label"
          :data-optional-content-group="group.key"
          :ui="{ header: 'flex flex-wrap items-center gap-2 px-3 py-2 sm:px-3', body: 'p-0 sm:p-0' }"
        >
          <template #header>
            <h3 class="m-0 font-medium text-highlighted">{{ group.label }}</h3>
            <UBadge :label="String(group.items.length)" color="neutral" variant="soft" size="sm" />
            <span class="text-meta text-muted">{{ sum(group.items) }}</span>
            <UButton
              v-if="!props.reading"
              label="Edit"
              :aria-label="`Edit ${group.label}`"
              size="xs"
              color="neutral"
              variant="outline"
              class="touch-target ms-auto"
              @click="emit('open', group.tab)"
            />
            <p v-if="group.note" class="m-0 w-full text-meta text-muted">{{ group.note }}</p>
          </template>
          <ul class="m-0 flex list-none flex-col divide-y divide-default p-0">
            <li
              v-for="(item, index) in group.items"
              :key="index"
              data-optional-content-item
              class="flex min-w-0 items-start gap-2 px-3 py-1.5"
            >
              <div class="min-w-0 flex-1">
                <p class="m-0 line-clamp-2 wrap-anywhere text-default">{{ item.name }}</p>
                <p class="m-0 wrap-anywhere text-meta text-muted">{{ item.when }}</p>
              </div>
              <LoreTrigger v-if="item.lore" :spec="item.lore.spec" :variant="item.lore.variant" class="mt-0.5" />
              <span v-if="sizeOf(item) !== undefined" class="shrink-0 text-meta tabular-nums text-muted">{{ sizeOf(item)!.toLocaleString('en-US') }} tokens</span>
            </li>
          </ul>
        </UCard>
      </div>
    </template>
  </DialogContainer>
</template>
