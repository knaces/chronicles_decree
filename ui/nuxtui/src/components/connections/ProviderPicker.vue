<script setup lang="ts">
// Who runs the model: the presets by group, found by other names too.
import { computed } from 'vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import { API_PROVIDERS, onlyPictures } from '@/stores';
import type { ApiProviderGroup } from '@/stores';

interface ProviderItem {
  label: string;
  id?: string;
  type?: 'label';
  search?: string;
}

/** `chats`: leave out the programs that only make pictures. */
const props = defineProps<{ modelValue: string | undefined; chats?: boolean; disabled?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [id: string] }>();

const GROUPS: ReadonlyArray<[ApiProviderGroup, string]> = [
  ['hosted', 'Hosted'],
  ['local', 'On your own computer'],
  ['other', 'Other'],
];
const items = computed<ProviderItem[][]>(() =>
  GROUPS.map(([group, label]) => [
    { type: 'label' as const, label },
    ...API_PROVIDERS.filter((each) => each.group === group && !(props.chats && onlyPictures(each.protocol))).map(
      ({ id, label: name, search }) => ({ id, label: name, search: search ?? '' }),
    ),
  ]),
);
</script>

<template>
  <USelectMenu
    data-api-provider
    :items="items"
    :model-value="modelValue"
    value-key="id"
    :filter-fields="['label', 'search']"
    placeholder="Choose a provider"
    aria-label="Provider"
    class="w-full"
    :disabled="disabled"
    @update:model-value="(id) => emit('update:modelValue', String(id))"
  />
</template>
