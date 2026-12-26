<script setup lang="ts">
// How full the context is, by what fills it. The bar alone fits a toolbar;
// `detailed` adds the list of parts and what makes the prompt tight. Every part
// of the bar names itself on hover; instructions that take too much turn amber.
import { computed } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UProgressGroup from '@nuxt/ui/components/ProgressGroup.vue';
import type { ProgressGroupItem } from '@nuxt/ui';
import { icons } from '@/design/icons';
import { contextShare } from './context-helpers';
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

/** Oversized instructions: their part of the bar and of the list is marked. */
const marked = (part: ContextPart | undefined): boolean =>
  part?.key === 'instructions' && props.usage.heavyInstructions;

const items = computed<ProgressGroupItem[]>(() =>
  props.usage.parts.map((part) => {
    const faint = FAINT[part.key];
    return {
      key: part.key,
      value: part.value,
      color: marked(part) ? 'warning' : COLORS[part.key],
      ...(props.detailed ? { label: part.label, ...(marked(part) ? { icon: icons.warning } : {}) } : {}),
      ui: faint
        ? { indicator: faint, itemLeadingDot: part.key === 'free' ? 'bg-accented' : faint }
        : // A small part of a large context still shows.
          part.value > 0
          ? { segment: 'min-w-1' }
          : undefined,
    };
  }),
);

const barMax = computed(() => Math.max(props.usage.size, props.usage.used));

function describe(part: ContextPart): string {
  const text = `${part.label}: ${part.value.toLocaleString('en-US')} tokens, ${contextShare(props.usage, part)} of the context`;
  return marked(part) ? `${text}. That is a lot.` : text;
}
</script>

<template>
  <div data-context-meter :data-state="props.usage.state" class="flex min-w-0 flex-col gap-2">
    <div class="relative min-w-0">
      <UProgressGroup :items="items" :max="barMax" size="md" :ui="props.detailed ? undefined : { list: 'hidden' }">
        <template #item-label="{ item, index }">
          {{ item.label }}
          <UBadge
            v-if="marked(props.usage.parts[index])"
            data-context-heavy
            label="A lot"
            color="warning"
            variant="subtle"
            size="sm"
          />
        </template>
        <template #item-trailing="{ index }">
          <span class="tabular-nums">{{ props.usage.parts[index]?.value.toLocaleString('en-US') }}</span>
          <span data-context-share class="inline-block w-10 text-end tabular-nums text-muted">{{ props.usage.parts[index] ? contextShare(props.usage, props.usage.parts[index]) : '' }}</span>
        </template>
      </UProgressGroup>
      <!-- The bar is thin, so what is hovered is a taller strip over it. -->
      <div class="absolute inset-x-0 -top-1.5 flex h-5" aria-hidden="true">
        <span
          v-for="part in props.usage.parts"
          :key="part.key"
          :data-context-segment="part.key"
          class="h-full shrink-0"
          :style="{ width: `${(part.value / barMax) * 100}%` }"
          :title="describe(part)"
        />
      </div>
    </div>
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
