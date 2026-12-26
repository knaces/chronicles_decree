<script setup lang="ts">
// Picks one greeting of a scenario. Greetings have no names, so each is one line
// with its opening words. With room, the full text sits beside the list in a box
// of a fixed height: pointing at a line or moving to it with the arrow keys shows
// it there, a click or Enter picks it. In a narrow place the picked line opens
// its text below itself. A single greeting is only its text.
import { computed, nextTick, ref, watch } from 'vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import FieldHelp from '@/components/container/FieldHelp.vue';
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

/** The line under the pointer or the focus. */
const looked = ref<number | null>(null);
const shown = computed(() => (sideBySide.value ? looked.value : null) ?? picked.value);
const shownText = computed(() => props.greetings[shown.value]?.trim() ?? '');

const list = ref<HTMLElement | null>(null);
const panel = ref<HTMLElement | null>(null);

watch(() => props.greetings, () => (looked.value = null));
watch(shown, async () => {
  await nextTick();
  if (panel.value) panel.value.scrollTop = 0;
});

function onFocusOut(event: FocusEvent): void {
  if (!root.value?.contains(event.relatedTarget as Node | null)) looked.value = null;
}

function moveFocus(event: KeyboardEvent, from: number): void {
  const last = props.greetings.length - 1;
  const to = { ArrowDown: from + 1, ArrowUp: from - 1, Home: 0, End: last }[event.key];
  if (to === undefined) return;
  event.preventDefault();
  list.value
    ?.querySelector<HTMLElement>(`[data-greeting-line="${Math.min(last, Math.max(0, to))}"]`)
    ?.focus();
}
</script>

<template>
  <div
    ref="root"
    data-greeting-picker
    class="flex min-w-0 flex-col gap-1.5"
    @mouseleave="looked = null"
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
      v-else
      class="min-w-0 overflow-hidden rounded-md border border-default"
      :class="sideBySide && 'grid h-72 grid-cols-[minmax(0,2fr)_minmax(0,3fr)]'"
    >
      <ul
        ref="list"
        aria-label="Greetings"
        class="m-0 min-h-0 list-none p-1"
        :class="sideBySide && 'overflow-y-auto border-e border-default'"
      >
        <li v-for="(line, i) in lines" :key="i" class="min-w-0">
          <button
            type="button"
            :data-greeting-line="i"
            class="touch-target flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-default"
            :class="[
              i === picked ? 'bg-primary/10 font-medium text-highlighted' : 'text-default',
              i !== picked && i === shown && 'bg-elevated',
            ]"
            :aria-pressed="i === picked"
            :tabindex="i === picked ? 0 : -1"
            :disabled="disabled"
            @mouseenter="looked = i"
            @focus="looked = i"
            @keydown="moveFocus($event, i)"
            @click="picked = i"
          >
            <span class="w-5 shrink-0 text-end text-meta tabular-nums text-muted">{{ i + 1 }}</span>
            <span class="min-w-0 flex-1 truncate" :class="!line && 'text-muted italic'">{{ line || 'Empty' }}</span>
            <UIcon v-if="i === picked" :name="icons.check" class="size-4 shrink-0 text-primary" aria-hidden="true" />
          </button>
          <div v-if="!sideBySide && i === picked" class="px-2 pt-1 pb-2">
            <GreetingPreview
              v-if="shownText"
              data-greeting-text
              :text="shownText"
              :universe="universe"
              :user-name="userName"
            />
            <p v-else data-greeting-empty class="m-0 text-sm text-muted">{{ EMPTY_TEXT }}</p>
          </div>
        </li>
      </ul>
      <div
        v-if="sideBySide"
        ref="panel"
        data-greeting-panel
        role="region"
        :aria-label="`Text of greeting ${shown + 1}`"
        tabindex="0"
        class="min-h-0 min-w-0 overflow-y-auto p-3 text-sm wrap-anywhere focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
      >
        <MarkdownProse v-if="shownText" data-greeting-text :text="shownText" :macros="macros" />
        <p v-else data-greeting-empty class="m-0 text-muted">{{ EMPTY_TEXT }}</p>
      </div>
    </div>
  </div>
</template>
