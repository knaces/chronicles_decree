<script setup lang="ts">
// The one field for a list of short words: tags and keywords. Enter, a comma or
// leaving the field adds what is typed; a pasted list is split. With
// `suggestions` a menu offers the words already used elsewhere while typing;
// Enter still adds the word as typed, the arrow keys reach the offered ones.
import { computed, ref, useTemplateRef } from 'vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import UInputMenu from '@nuxt/ui/components/InputMenu.vue';
import UInputTags from '@nuxt/ui/components/InputTags.vue';
import DragGrip from '@/components/container/DragGrip.vue';
import { placeBefore, useDragOrder } from '@/composables/use-drag-order';
import { icons } from '@/design/icons';

const props = withDefaults(
  defineProps<{
    modelValue: readonly string[];
    suggestions?: readonly string[] | undefined;
    disabled?: boolean;
    /** A grip in every word, for a list whose order matters. Needs `suggestions`. */
    sortable?: boolean;
    /** Words matched character by character: only Enter or leaving ends one, spaces and
     * commas stay, and a line break is shown and typed as \n. */
    exact?: boolean;
    placeholder?: string;
    ariaLabel?: string;
  }>(),
  {
    suggestions: undefined,
    disabled: false,
    sortable: false,
    exact: false,
    placeholder: 'Type and press Enter',
    ariaLabel: 'Tags',
  },
);
const emit = defineEmits<{ 'update:modelValue': [tags: string[]] }>();

const order = useDragOrder(
  () => props.modelValue,
  (id, beforeId) => emit('update:modelValue', placeBefore(props.modelValue, id, beforeId)),
);

const SEPARATOR = /[,\n]/;

const shown = (word: string): string => word.replaceAll('\n', '\\n');

function onChange(values: unknown): void {
  const words = (Array.isArray(values) ? values : []).map((value) =>
    props.exact ? String(value).replaceAll('\\n', '\n') : String(value).trim(),
  );
  emit('update:modelValue', [...new Set(words.filter(Boolean))]);
}

// One array until the tags change: the menu clears its text whenever it gets another.
const chosen = computed(() => [...props.modelValue]);
const typed = ref('');
const offered = computed(() => {
  const own = new Set(props.modelValue.map((tag) => tag.toLowerCase()));
  const needle = typed.value.trim().toLowerCase();
  const matches = (props.suggestions ?? []).filter((tag) => {
    const name = tag.toLowerCase();
    return !own.has(name) && name.includes(needle);
  });
  const starts = (tag: string) => tag.toLowerCase().startsWith(needle);
  return [...matches.filter(starts), ...matches.filter((tag) => !starts(tag))];
});

function add(text: string): void {
  typed.value = '';
  if (text.trim()) onChange([...props.modelValue, ...text.split(SEPARATOR)]);
}

function onType(text: string): void {
  if (SEPARATOR.test(text)) add(text);
  else typed.value = text;
}

const menu = useTemplateRef<{ inputRef?: HTMLInputElement }>('menu');

/** A choice in the menu takes the focus there; typing goes on in the field. */
function onPick(text?: string): void {
  if (text !== undefined) add(text);
  menu.value?.inputRef?.focus();
}

function onLeave(event: FocusEvent): void {
  const list = (event.target as HTMLElement).getAttribute('aria-controls');
  const next = event.relatedTarget as HTMLElement | null;
  if (list && next?.closest(`#${CSS.escape(list)}`)) return;
  add(typed.value);
}

function onPaste(event: ClipboardEvent): void {
  const text = event.clipboardData?.getData('text') ?? '';
  if (!SEPARATOR.test(text)) return;
  event.preventDefault();
  add(`${typed.value}${text}`);
}
</script>

<template>
  <UInputMenu
    v-if="suggestions"
    ref="menu"
    multiple
    :model-value="chosen"
    :search-term="typed"
    :items="offered"
    ignore-filter
    :create-item="{ position: 'top', when: 'always' }"
    :reset-search-term-on-blur="false"
    open-on-click
    :disabled="disabled"
    :placeholder="placeholder"
    :aria-label="ariaLabel"
    class="w-full"
    :ui="{ tagsItem: 'max-w-full' }"
    @update:model-value="(tags) => { typed = ''; onChange(tags); onPick(); }"
    @update:search-term="onType"
    @create="onPick"
    @paste="onPaste"
    @focusout="onLeave"
  >
    <template #tags-item-text="{ item }">
      <!-- The menu keys its words by place; this key moves the focus along with the word.
           The margin keeps the line of a drag inside the word's clipped box. -->
      <span v-if="sortable" :key="item" v-bind="order.item(item)" class="mx-1 flex min-w-0 items-center gap-0.5">
        <DragGrip :id="item" :order="order" :label="`tag ${item}`" :disabled="disabled" />
        <span class="truncate" :title="item">{{ item }}</span>
      </span>
      <template v-else>{{ item }}</template>
    </template>
    <template #tags-item-delete>
      <UIcon :name="icons.close" title="Remove" class="size-3.5" />
    </template>
    <template #create-item-label="{ item }">Add "{{ item }}"</template>
    <template #empty>No other tags yet</template>
  </UInputMenu>
  <UInputTags
    v-else
    :model-value="[...modelValue]"
    :disabled="disabled"
    :placeholder="placeholder"
    :aria-label="ariaLabel"
    :delimiter="exact ? undefined : SEPARATOR"
    :add-on-paste="!exact"
    add-on-blur
    class="w-full"
    :ui="{ item: 'max-w-full' }"
    @update:model-value="onChange"
  >
    <template #item-text="{ item }"><span class="whitespace-pre">{{ exact ? shown(String(item)) : item }}</span></template>
    <template #item-delete>
      <UIcon :name="icons.close" title="Remove" class="size-3.5" />
    </template>
  </UInputTags>
</template>
