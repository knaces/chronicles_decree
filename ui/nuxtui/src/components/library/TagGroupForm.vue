<script setup lang="ts">
// Several tags under one name, in the menus only. The cards keep their tags.
import { computed, onMounted, ref, useTemplateRef } from 'vue';
import { useMediaQuery } from '@vueuse/core';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import FormField from '@/components/container/FormField.vue';
import { groupOfTag, setTagGroup, tagKey } from '@/shared/tag-menu';
import type { TagGroup, TagMenu } from '@/shared/tag-menu';
import type { TagCount } from './library-helpers';

const props = defineProps<{
  menu: TagMenu;
  /** Every tag in use, without groups. */
  tags: readonly TagCount[];
  /** The group to change, or null for a new one. */
  group: TagGroup | null;
}>();
const emit = defineEmits<{ save: [menu: TagMenu]; cancel: [] }>();

const name = ref(props.group?.name ?? '');
const picked = ref<string[]>([...(props.group?.tags ?? [])]);
const touch = useMediaQuery('(pointer: coarse)');

const other = (tag: string): TagGroup | undefined => {
  const group = groupOfTag(props.menu, tag);
  return group?.name === props.group?.name ? undefined : group;
};
const items = computed(() => {
  const free = props.tags
    .filter(({ tag }) => !other(tag))
    .map(({ tag, count }) => ({ label: tag, value: tagKey(tag), count }));
  // A tag of the group that nothing carries now must stay to be taken out.
  const gone = picked.value.filter((tag) => !free.some(({ value }) => value === tag));
  return [...free, ...gone.map((tag) => ({ label: tag, value: tag, count: 0 }))];
});
const label = computed(() =>
  items.value.filter(({ value }) => picked.value.includes(value)).map((item) => item.label).join(', '),
);
const taken = computed(() => {
  const group = name.value.trim() === '' ? undefined : other(name.value);
  return group ? `This name is already used by the group "${group.name}".` : undefined;
});
// Another window can put a picked tag into a group of its own meanwhile.
const claimed = computed(() => {
  const tag = picked.value.find((one) => other(one));
  return tag ? `"${tag}" is in the group "${other(tag)?.name}" now. Take it out of one of them.` : undefined;
});
const ready = computed(() => name.value.trim() !== '' && picked.value.length > 0 && !taken.value && !claimed.value);

// It opens above the list, which may be scrolled.
const form = useTemplateRef<HTMLFormElement>('form');
onMounted(() => form.value?.scrollIntoView({ block: 'nearest' }));

function save(): void {
  if (!ready.value) return;
  emit('save', setTagGroup(props.menu, props.group?.name ?? null, { name: name.value, tags: picked.value }));
}
</script>

<template>
  <form
    ref="form"
    data-tag-group-form
    class="flex min-w-0 flex-col gap-3 rounded-md border border-default p-3"
    @submit.prevent="save"
  >
    <div class="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-3">
      <FormField label="Tags" name="tag-group-tags" :error="claimed">
        <USelectMenu
          v-model="picked"
          data-tag-group-tags
          multiple
          :items="items"
          value-key="value"
          :search-input="{ placeholder: `Search ${items.length} tags`, autofocus: !touch }"
          :reset-search-term-on-select="false"
          class="touch-target w-full min-w-0"
          :ui="{ content: 'max-h-[min(20rem,var(--reka-combobox-content-available-height))]' }"
        >
          <span class="truncate" :class="label === '' && 'text-muted'">{{ label || 'Pick tags' }}</span>
          <template #item-trailing="{ item }"><span class="text-xs text-muted tabular-nums">{{ item.count }}</span></template>
          <template #empty>No tag matches.</template>
        </USelectMenu>
      </FormField>
      <FormField label="Shown as" name="tag-group-name" :error="taken">
        <UInput
          v-model="name"
          data-tag-group-name
          maxlength="80"
          autocomplete="off"
          placeholder="One name for them"
          :ui="{ base: 'touch-target' }"
          class="w-full min-w-0"
        />
      </FormField>
    </div>
    <div class="flex justify-end gap-2">
      <UButton
        data-tag-group-cancel
        label="Cancel"
        size="sm"
        color="neutral"
        variant="ghost"
        class="touch-target"
        @click="emit('cancel')"
      />
      <UButton
        data-tag-group-save
        type="submit"
        :label="group ? 'Save group' : 'Group'"
        size="sm"
        class="touch-target"
        :disabled="!ready"
      />
    </div>
  </form>
</template>
