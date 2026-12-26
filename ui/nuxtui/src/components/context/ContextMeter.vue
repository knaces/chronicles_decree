<script setup lang="ts">
// How full the context is, by what fills it. The bar alone fits a toolbar;
// `detailed` adds the list of parts and what makes the prompt tight.
import { computed } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UProgressGroup from '@nuxt/ui/components/ProgressGroup.vue';
import type { ProgressGroupItem } from '@nuxt/ui';
import { icons } from '@/design/icons';
import type { ContextPart, ContextUsage } from './context-helpers';

const props = defineProps<{ usage: ContextUsage; detailed?: boolean }>();

const COLORS: Record<ContextPart['key'], ProgressGroupItem['color']> = {
  instructions: 'info',
  lore: 'success',
  older: 'secondary',
  turns: 'primary',
  free: 'neutral',
};
// The unused end is the track itself.
const FAINT: Partial<Record<ContextPart['key'], string>> = {
  free: 'bg-transparent',
};

const items = computed<ProgressGroupItem[]>(() =>
  props.usage.parts.map((part) => {
    const faint = FAINT[part.key];
    return {
      key: part.key,
      value: part.value,
      color: COLORS[part.key],
      ...(props.detailed ? { label: part.label } : {}),
      ui: faint
        ? { indicator: faint, itemLeadingDot: part.key === 'free' ? 'bg-accented' : faint }
        : // A small part of a large context still shows.
          part.value > 0
          ? { segment: 'min-w-1' }
          : undefined,
    };
  }),
);

/** A part's share of the context, so oversized instructions stand out. */
function share(index: number): string {
  const percent = ((props.usage.parts[index]?.value ?? 0) / props.usage.size) * 100;
  return percent > 0 && percent < 1 ? '<1%' : `${Math.round(percent)}%`;
}
</script>

<template>
  <div data-context-meter :data-state="props.usage.state" class="flex min-w-0 flex-col gap-2">
    <UProgressGroup :items="items" :max="Math.max(props.usage.size, props.usage.used)" size="md" :ui="props.detailed ? undefined : { list: 'hidden' }">
      <template #item-trailing="{ index }">
        <span class="tabular-nums">{{ props.usage.parts[index]?.value.toLocaleString('en-US') }}</span>
        <span data-context-share class="inline-block w-10 text-end tabular-nums text-muted">{{ share(index) }}</span>
      </template>
    </UProgressGroup>
    <template v-if="props.detailed">
      <UAlert
        v-for="hint in props.usage.hints"
        :key="hint"
        data-context-hint
        color="warning"
        variant="subtle"
        :icon="icons.warning"
        :description="hint"
      />
    </template>
  </div>
</template>
