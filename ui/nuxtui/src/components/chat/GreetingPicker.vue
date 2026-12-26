<script setup lang="ts">
// Picks one greeting of a scenario. Greetings have no names, so each is one line
// with its opening words. With room, the full text sits beside the list in a box
// of a fixed height: pointing at a line or moving to it with the arrow keys shows
// it there, a click or Enter picks it. In a narrow place the picked line opens
// its text below itself. A single greeting is only its text.
import { computed, ref, watch } from 'vue';
import { useTimeoutFn } from '@vueuse/core';
import UAccordion from '@nuxt/ui/components/Accordion.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import UListbox from '@nuxt/ui/components/Listbox.vue';
import FieldHelp from '@/components/container/FieldHelp.vue';
import ScrollPane from '@/components/container/ScrollPane.vue';
import { firstLine } from '@/components/library/editors/editor-helpers';
import { useContainerWidth } from '@/composables/use-container-width';
import { useGreetingMacros } from '@/composables/view-macros';
import type { Card } from '@/contracts/wire.generated';
import { icons } from '@/design/icons';
import GreetingPreview from './GreetingPreview.vue';
import MarkdownProse from './MarkdownProse.vue';
import { expandMacros } from './view-transforms';

/** Least width that holds the list and the text side by side. */
const SIDE_BY_SIDE_WIDTH = 560;
const EMPTY_TEXT = 'This greeting is empty.';

const props = withDefaults(
  defineProps<{
    greetings: readonly string[];
    universe: Card | null;
    userName?: string;
    disabled?: boolean;
  }>(),
  { userName: undefined, disabled: false },
);
const picked = defineModel<number>('index', { required: true });

const macros = useGreetingMacros(
  () => props.universe,
  () => props.userName,
);
const lines = computed(() =>
  props.greetings.map((text) => expandMacros(firstLine(text), macros.value)),
);

const { target: root, width } = useContainerWidth();
const sideBySide = computed(() => width.value >= SIDE_BY_SIDE_WIDTH);

const items = computed(() =>
  lines.value.map((label, i) => ({ label, value: String(i), number: i + 1 })),
);

/** The line under the pointer or the arrow keys. */
const looked = ref<number | null>(null);
const shown = computed(() => (sideBySide.value ? looked.value : null) ?? picked.value);
const shownText = computed(() => textOf(shown.value));

function textOf(index: number): string {
  return props.greetings[index]?.trim() ?? '';
}

// On the way to the text beside the list the pointer crosses other lines. A line
// passed while moving towards the text shows only once the pointer rests on it.
const showSoon = useTimeoutFn((index: number) => (looked.value = index), 200, { immediate: false });

function onPointerMove(event: PointerEvent): void {
  showSoon.stop();
  const line = (event.target as Element).closest('[role="option"]')?.querySelector<HTMLElement>('[data-greeting-line]');
  if (!line) return;
  const index = Number(line.dataset.greetingLine);
  if (event.movementX > 0) showSoon.start(index);
  else looked.value = index;
}

function onHighlight(line: { value: unknown } | undefined): void {
  if (line) looked.value = Number(line.value);
}

function reset(): void {
  showSoon.stop();
  looked.value = null;
}

function onFocusOut(event: FocusEvent): void {
  if (!root.value?.contains(event.relatedTarget as Node | null)) reset();
}

function pick(value: unknown): void {
  if (typeof value === 'string') picked.value = Number(value);
}

watch(() => props.greetings, reset);
</script>

<template>
  <div
    ref="root"
    data-greeting-picker
    class="flex min-w-0 flex-col gap-1.5"
    @mouseleave="reset"
    @focusout="onFocusOut"
  >
    <div class="flex items-center gap-1 text-sm font-medium text-default">
      <span>{{ greetings.length > 1 ? `Greeting (${greetings.length} to choose from)` : 'Greeting' }}</span>
      <FieldHelp label="Greeting" text="The message the chat opens with." />
    </div>

    <template v-if="greetings.length === 1">
      <GreetingPreview
        v-if="shownText"
        data-greeting-text
        :text="shownText"
        :universe="universe"
        :user-name="userName"
      />
      <p v-else data-greeting-empty class="m-0 text-sm text-muted">{{ EMPTY_TEXT }}</p>
    </template>

    <div
      v-else-if="sideBySide"
      class="grid h-72 min-w-0 grid-cols-[minmax(0,2fr)_minmax(0,3fr)] overflow-hidden rounded-md border border-default"
    >
      <UListbox
        :model-value="String(picked)"
        :items="items"
        value-key="value"
        selection-behavior="replace"
        :highlight-on-hover="false"
        :disabled="disabled"
        aria-label="Greetings"
        class="rounded-none border-e border-default ring-0"
        :ui="{ content: 'max-h-none', item: 'cursor-pointer items-center hover:before:bg-elevated/50 data-[state=checked]:font-medium data-[state=checked]:before:bg-primary/10', itemTrailingIcon: 'text-primary' }"
        @pointermove="onPointerMove"
        @highlight="onHighlight"
        @update:model-value="pick"
      >
        <template #item-leading="{ item }">
          <span class="w-5 shrink-0 text-end text-meta tabular-nums text-muted">{{ item.number }}</span>
        </template>
        <template #item-label="{ item }">
          <span :data-greeting-line="item.value" :class="!item.label && 'text-muted italic'">{{ item.label || 'Empty' }}</span>
        </template>
      </UListbox>
      <ScrollPane
        :key="shown"
        data-greeting-panel
        role="region"
        :aria-label="`Text of greeting ${shown + 1}`"
        tabindex="0"
        class="p-3 text-sm wrap-anywhere focus-visible:-outline-offset-2"
        @pointerenter="showSoon.stop()"
      >
        <MarkdownProse v-if="shownText" data-greeting-text :text="shownText" :macros="macros" />
        <p v-else data-greeting-empty class="m-0 text-muted">{{ EMPTY_TEXT }}</p>
      </ScrollPane>
    </div>

    <UAccordion
      v-else
      :model-value="String(picked)"
      :items="items"
      :collapsible="false"
      :disabled="disabled"
      class="min-w-0 rounded-md border border-default px-3"
      :ui="{ label: 'truncate', trigger: 'touch-target py-2' }"
      @update:model-value="pick"
    >
      <template #leading="{ item }">
        <span class="w-5 shrink-0 text-end text-meta tabular-nums text-muted">{{ item.number }}</span>
      </template>
      <template #default="{ item }">
        <span :data-greeting-line="item.value" :class="!item.label && 'text-muted italic'">{{ item.label || 'Empty' }}</span>
      </template>
      <template #trailing="{ open }">
        <UIcon v-if="open" :name="icons.check" class="ms-auto size-4 shrink-0 text-primary" aria-hidden="true" />
      </template>
      <template #body="{ index }">
        <GreetingPreview
          v-if="textOf(index)"
          data-greeting-text
          :text="textOf(index)"
          :universe="universe"
          :user-name="userName"
        />
        <p v-else data-greeting-empty class="m-0 text-sm text-muted">{{ EMPTY_TEXT }}</p>
      </template>
    </UAccordion>
  </div>
</template>
