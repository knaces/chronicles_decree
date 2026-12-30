<script setup lang="ts">
// One stored value in the State panel. A click edits it in place and it is saved
// by itself: a line when it is left, a list or pictures as they are changed. The
// saved value keeps its type. Text from the model is shown as text only.
import { computed, nextTick, ref, useTemplateRef } from 'vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import PictureInput from '@/components/media/PictureInput.vue';
import StatePictures from '@/components/panels/StatePictures.vue';
import TagListInput from '@/components/library/editors/TagListInput.vue';
import { useAutoSave } from '@/composables/use-auto-save';
import { icons } from '@/design/icons';
import type { StateField } from '@/components/context/state-view';

const props = defineProps<{ field: StateField; disabled?: boolean; /** In a table, where pictures stay small. */ thumb?: boolean }>();
const emit = defineEmits<{ save: [value: unknown] }>();

const root = useTemplateRef<HTMLElement>('root');
const editing = ref(false);
const text = ref('');
const items = ref<string[]>([]);
const picture = ref<string | string[]>('');

const isNumber = computed(() => typeof props.field.value === 'number');
const isList = computed(() => props.field.cell.kind === 'badges');
const editable = computed(() => props.field.cell.kind !== 'group' && !props.disabled);

async function start(): Promise<void> {
  if (!editable.value) return;
  if (props.field.cell.kind === 'pictures') {
    const names = props.field.cell.items.map((item) => item.name);
    picture.value = props.field.cell.many ? names : (names[0] ?? '');
  }
  text.value = props.field.value === null ? '' : String(props.field.value);
  items.value = props.field.cell.kind === 'badges' ? [...props.field.cell.items] : [];
  sent.value = '';
  editing.value = true;
  await nextTick();
  root.value?.querySelector('input')?.focus();
}

function edited(): unknown {
  if (props.field.cell.kind === 'pictures') return picture.value;
  if (isList.value) {
    const before = props.field.value as unknown[];
    const numbers = before.length > 0 && before.every((item) => typeof item === 'number');
    return numbers && items.value.every((item) => item !== '' && Number.isFinite(Number(item)))
      ? items.value.map(Number)
      : items.value;
  }
  if (!isNumber.value) return text.value;
  const number = Number(text.value);
  return String(text.value).trim() !== '' && Number.isFinite(number) ? number : props.field.value;
}

/** What was handed over last; the stored value follows a moment later. */
const sent = ref('');
const changed = computed(() => {
  if (!editing.value) return '';
  const next = JSON.stringify(edited());
  return next === (sent.value || JSON.stringify(props.field.value)) ? '' : next;
});
function hand(): void {
  if (!changed.value) return;
  sent.value = changed.value;
  emit('save', edited());
}
const inSteps = computed(() => isList.value || props.field.cell.kind === 'pictures');
useAutoSave({
  pending: () => (inSteps.value ? changed.value : ''),
  save: async () => {
    hand();
    return {};
  },
  root: () => root.value,
});

function finish(): void {
  hand();
  editing.value = false;
}
</script>

<template>
  <span ref="root" class="inline-flex min-w-0 max-w-full" :class="field.cell.kind === 'pictures' && !thumb && 'w-full'" :data-state-value="field.key">
    <USwitch
      v-if="typeof field.value === 'boolean'"
      :model-value="field.value"
      :disabled="!editable"
      :aria-label="field.label"
      @update:model-value="emit('save', $event)"
    />
    <span v-else-if="field.cell.kind === 'pictures' && editing" class="flex w-full min-w-0 flex-wrap items-center gap-1" @keydown.esc.stop="finish">
      <PictureInput v-model="picture" :aria-label="field.label" class="basis-full" />
      <UButton label="Done" size="xs" color="neutral" variant="outline" class="touch-target" data-state-done @click="finish" />
    </span>
    <span v-else-if="field.cell.kind === 'pictures'" class="group/picture relative w-full min-w-0">
      <StatePictures :items="field.cell.items" :size="thumb ? 'thumb' : field.cell.many ? 'small' : 'medium'" />
      <span v-if="editable" class="absolute right-1 top-1 opacity-0 focus-within:opacity-100 group-hover/picture:opacity-100 pointer-coarse:opacity-100">
        <UButton
          :icon="icons.pencil"
          size="xs"
          color="neutral"
          variant="subtle"
          square
          class="hit-target"
          :aria-label="`Change ${field.label}`"
          :title="`Change ${field.label}`"
          data-state-edit
          @click="start"
        />
      </span>
    </span>
    <span v-else-if="editing && isList" class="flex min-w-0 flex-wrap items-center gap-1" @keydown.esc.stop="finish">
      <TagListInput v-model="items" :aria-label="field.label" placeholder="Add an item" />
      <UButton label="Done" size="xs" color="neutral" variant="outline" class="touch-target" data-state-done @click="finish" />
    </span>
    <UInput
      v-else-if="editing"
      v-model="text"
      :type="isNumber ? 'number' : 'text'"
      :step="isNumber ? 'any' : undefined"
      size="sm"
      :class="isNumber ? 'w-20' : 'w-full min-w-24'"
      :aria-label="field.label"
      @keydown.enter.prevent="finish"
      @keydown.esc.stop="editing = false"
      @blur="finish"
    />
    <button
      v-else-if="editable"
      type="button"
      class="touch-target min-w-0 cursor-text break-words rounded-sm px-1 text-left hover:bg-accented/75 focus-visible:outline-2 focus-visible:outline-primary"
      :title="`Edit ${field.label}`"
      data-state-edit
      @click="start"
    >
      <span v-if="field.cell.kind === 'badges' && field.cell.items.length > 0" class="flex flex-wrap gap-1">
        <UBadge
          v-for="(item, index) in field.cell.items"
          :key="index"
          :label="item"
          color="neutral"
          variant="subtle"
          size="sm"
          class="max-w-full whitespace-normal break-words"
        />
      </span>
      <template v-else>{{ field.cell.text || '-' }}</template>
    </button>
    <span v-else class="min-w-0 break-words px-1">{{ field.cell.text || '-' }}</span>
  </span>
</template>
