<script setup lang="ts" generic="T">
// A list of big items inside a card: scenarios, the greetings of a scenario,
// instruction sets, characters, lore entries. Framed and counted; every item
// is a collapsed row with its number, name, first line and size, and carries
// its own move, duplicate and delete. The owner holds the items and answers the
// events. `name` prefixes the data hooks, `listKey` tells lists of one name apart.
import { nextTick, onMounted, ref, watch } from 'vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import DragGrip from '@/components/container/DragGrip.vue';
import FieldHelp from '@/components/container/FieldHelp.vue';
import FormSection from '@/components/container/FormSection.vue';
import InTurn from '@/components/container/InTurn.vue';
import SectionGroup from '@/components/container/SectionGroup.vue';
import SectionToggles from '@/components/container/SectionToggles.vue';
import GuidedAddButton from '@/components/guided/GuidedAddButton.vue';
import TokenCount from '@/components/tokens/TokenCount.vue';
import { placeBefore, useDragOrder } from '@/composables/use-drag-order';
import { icons } from '@/design/icons';

const props = withDefaults(
  defineProps<{
    items: readonly T[];
    title: string;
    name: string;
    /** One item in words: "greeting". */
    noun: string;
    listKey?: string;
    /** What such items are, behind a question mark beside the title. */
    help?: string;
    empty?: string;
    disabled?: boolean;
    /** The items have no order of their own, so none can be moved. */
    unordered?: boolean;
    /** As many as there may be: none can be added. */
    full?: boolean;
    /** Offer to have the AI draft one. */
    guided?: boolean;
    titleOf: (item: T, index: number) => string;
    summaryOf?: (item: T, index: number) => string;
    /** The texts of an item that reach the model, for its size. */
    textOf?: (item: T) => string;
    /** Items that just arrived from elsewhere: opened, and one scrolled to. */
    landed?: { open: readonly number[]; scrollTo: number } | null;
  }>(),
  { landed: null, listKey: '', help: '', empty: '', summaryOf: undefined, textOf: undefined },
);
const emit = defineEmits<{
  add: [];
  guided: [];
  move: [from: number, to: number];
  duplicate: [index: number];
  remove: [index: number];
}>();
defineSlots<{
  default?: (scope: { item: T; index: number }) => unknown;
  /** Beside an item's title, before its size. */
  status?: (scope: { item: T; index: number }) => unknown;
}>();

// Items have no identity of their own; rows keep theirs through moves and edits.
let lastId = 0;
const ids = ref<number[]>([]);
/** An item just added is there to be filled in. */
const opened = ref<number | null>(null);
watch(
  () => props.items.length,
  (length) => {
    while (ids.value.length < length) ids.value.push(++lastId);
    ids.value.length = length;
  },
  { immediate: true, flush: 'sync' },
);

/** More rows than a tall window shows; the rest of a long list follows (InTurn). */
const FIRST_ROWS = 24;
function atOnce(index: number): boolean {
  const { landed } = props;
  return (
    index < FIRST_ROWS ||
    ids.value[index] === opened.value ||
    (landed !== null && (landed.scrollTo === index || landed.open.includes(index)))
  );
}

const list = ref<HTMLElement | null>(null);
const rows = ref<Array<{ show: () => void; $el: HTMLElement } | null>>([]);
async function showLanded(): Promise<void> {
  const landed = props.landed;
  if (!landed) return;
  for (const index of landed.open) rows.value[index]?.show();
  await nextTick();
  const target = rows.value[landed.scrollTo]?.$el;
  // While a row still opens, there may be nothing to scroll yet.
  if (list.value?.getAnimations) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
    await Promise.allSettled(
      // A scrollbar's animation (design/theme.css) follows the scroll position and never ends.
      list.value
        .getAnimations({ subtree: true })
        .filter((animation) => animation.timeline === document.timeline)
        .map((animation) => animation.finished),
    );
  }
  target?.scrollIntoView?.({ block: 'start' });
}
onMounted(showLanded);
watch(() => props.landed, showLanded, { flush: 'post' });

const itemKey = (index: number): string => (props.listKey ? `${props.listKey}:${index}` : `${index}`);
const hook = (part: string, value: string): Record<string, string> => ({
  [`data-${props.name}-${part}`]: value,
});

function add(): void {
  opened.value = ++lastId;
  ids.value.push(lastId);
  emit('add');
}
const order = useDragOrder(
  () => ids.value.map(String),
  (id, beforeId) => {
    const next = placeBefore(ids.value.map(String), id, beforeId);
    const from = ids.value.indexOf(Number(id));
    ids.value = next.map(Number);
    emit('move', from, next.indexOf(id));
  },
);
function duplicate(index: number): void {
  opened.value = ++lastId;
  ids.value.splice(index + 1, 0, lastId);
  emit('duplicate', index);
}
function remove(index: number): void {
  ids.value.splice(index, 1);
  emit('remove', index);
}
</script>

<template>
  <SectionGroup :id="props.name">
    <div ref="list" class="flex min-w-0 flex-col gap-2 rounded-lg border border-default bg-elevated/30 p-2 sm:p-3" data-nested-list>
      <div class="flex min-w-0 flex-wrap items-center gap-2">
        <span class="text-sm font-semibold text-highlighted">{{ props.title }}</span>
        <UBadge :label="String(props.items.length)" color="neutral" variant="soft" size="sm" data-nested-list-count />
        <FieldHelp v-if="props.help" :text="props.help" :label="props.title" />
        <span class="flex-1" />
        <SectionToggles />
      </div>
      <p v-if="props.items.length === 0" v-bind="hook('empty', props.listKey)" class="m-0 text-sm text-muted">
        {{ props.empty || `No ${props.title.toLowerCase()} yet.` }}
      </p>
      <InTurn v-for="(item, index) in props.items" :key="ids[index]" :now="atOnce(index)">
        <FormSection
          :ref="(row) => { rows[index] = row as never; }"
          row
          later
          class="scroll-mt-3"
          v-bind="{ ...hook('row', itemKey(index)), ...order.item(String(ids[index])) }"
          :closed="props.items.length > 1 && ids[index] !== opened"
          :title="`${index + 1}. ${props.titleOf(item, index)}`"
          :summary="props.summaryOf?.(item, index)"
          body-class="flex min-w-0 flex-col gap-3"
        >
          <template #leading>
            <DragGrip
              v-if="!props.unordered"
              :order="order"
              :id="String(ids[index])"
              :label="`${props.noun} ${index + 1}`"
              :disabled="props.disabled"
            />
          </template>
          <template #actions>
            <slot name="status" :item="item" :index="index" />
            <span v-if="props.textOf?.(item).trim()" class="flex whitespace-nowrap text-meta text-muted max-sm:hidden">
              <TokenCount compact :text="props.textOf(item)" />&nbsp;tokens
            </span>
            <UButton
              v-bind="hook('duplicate', itemKey(index))"
              :icon="icons.copy"
              :aria-label="`Duplicate ${props.noun} ${index + 1}`"
              title="Duplicate"
              size="xs"
              color="neutral"
              variant="ghost"
              square
              :disabled="props.disabled || props.full"
              class="hit-target"
              @click="duplicate(index)"
            />
            <UButton
              v-bind="hook('remove', itemKey(index))"
              :icon="icons.trash"
              :aria-label="`Delete ${props.noun} ${index + 1}`"
              title="Delete"
              size="xs"
              color="error"
              variant="ghost"
              square
              :disabled="props.disabled"
              class="hit-target"
              @click="remove(index)"
            />
          </template>
          <slot :item="item" :index="index" />
        </FormSection>
        <template #placeholder><USkeleton class="h-10 w-full shrink-0" /></template>
      </InTurn>
      <div class="flex flex-wrap items-center gap-2">
        <UButton
          v-bind="hook('add', props.listKey)"
          :icon="icons.plus"
          :label="`Add ${props.noun}`"
          size="sm"
          color="neutral"
          variant="outline"
          class="touch-target self-start"
          :disabled="props.disabled || props.full"
          @click="add"
        />
        <GuidedAddButton
          v-if="props.guided"
          v-bind="hook('guided', props.listKey)"
          :disabled="props.disabled"
          @click="emit('guided')"
        />
      </div>
    </div>
  </SectionGroup>
</template>
