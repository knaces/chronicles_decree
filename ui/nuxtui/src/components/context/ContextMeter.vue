<script setup lang="ts">
// How full the context is, by what fills it. The bar alone fits a toolbar;
// it says which part the pointer is on, and `detailed` marks that one in the list.
// `detailed` adds the list of parts and what makes the prompt tight; instructions that take too much turn amber.
import { computed } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UProgressGroup from '@nuxt/ui/components/ProgressGroup.vue';
import type { ProgressGroupItem } from '@nuxt/ui';
import FieldHelp from '@/components/container/FieldHelp.vue';
import { icons } from '@/design/icons';
import { FREE_UI, PROMPT_PARTS } from './context-parts';
import { contextShare } from './context-helpers';
import type { ContextPart, ContextUsage } from './context-helpers';

const props = defineProps<{ usage: ContextUsage; detailed?: boolean; pointed?: ContextPart['key'] | null }>();
const emit = defineEmits<{ point: [part: ContextPart['key'] | null] }>();

/** The segments are the vendor's own; their order is that of the parts. */
function onPoint(event: PointerEvent): void {
  const segment = event.target instanceof Element ? event.target.closest('[data-slot="segment"]') : null;
  const index = segment?.parentElement ? [...segment.parentElement.children].indexOf(segment) : -1;
  emit('point', props.usage.parts[index]?.key ?? null);
}

/** Oversized instructions: their part of the bar and of the list is marked. */
const marked = (part: ContextPart | undefined): boolean =>
  part?.key === 'instructions' && props.usage.heavyInstructions;

const items = computed<ProgressGroupItem[]>(() =>
  props.usage.parts.map((part) => {
    const { color, icon } = PROMPT_PARTS[part.key];
    return {
      key: part.key,
      value: part.value,
      color: marked(part) ? 'warning' : color,
      ...(props.detailed ? { label: part.label, icon: marked(part) ? icons.warning : icon } : {}),
      // A small part of a large context still shows.
      ui: part.key === 'free' ? FREE_UI : part.value > 0 ? { segment: 'min-w-1.5' } : undefined,
      class: part.key === props.pointed ? 'rounded-sm bg-accented font-medium' : undefined,
    };
  }),
);

const barMax = computed(() => Math.max(props.usage.size, props.usage.used));
</script>

<template>
  <div data-context-meter :data-state="props.usage.state" class="flex min-w-0 flex-col gap-2">
    <UProgressGroup
      :items="items"
      :max="barMax" size="md" :ui="props.detailed ? undefined : { base: 'gap-px', list: 'hidden' }"
      @pointermove="onPoint"
    >
      <template #item-label="{ item, index }">
        <span class="inline-flex items-center gap-1">
          {{ item.label }}
          <FieldHelp v-if="props.usage.parts[index]?.help" :text="props.usage.parts[index]?.help ?? ''" :label="item.label" />
        </span>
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
    <template v-if="props.detailed">
      <p v-if="props.usage.turns" data-context-turns class="m-0 text-xs text-muted">History turns: {{ props.usage.turns }}</p>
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
