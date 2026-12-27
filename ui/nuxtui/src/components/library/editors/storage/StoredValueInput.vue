<script setup lang="ts">
// One value a card brings for its storage: the start of a field, or a field of
// a starting entry. The control follows the type; a value of another shape is
// edited as JSON. Undefined is a value the card does not set.
import { computed } from 'vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import PictureInput from '@/components/media/PictureInput.vue';
import TagListInput from '@/components/library/editors/TagListInput.vue';
import CommitInput from './CommitInput.vue';
import { fitsType, isNumeric } from './storage-core';
import type { StorageCard } from '@/composables/use-picture-galleries';

const props = defineProps<{ value: unknown; type: string; label: string; card: StorageCard }>();
const emit = defineEmits<{ update: [value: unknown] }>();

const kind = computed<'number' | 'choice' | 'list' | 'text' | 'picture' | 'json'>(() => {
  const { value } = props;
  const type = props.type || (Array.isArray(value) ? 'array' : value === undefined ? 'string' : typeof value);
  if (value !== undefined && !fitsType(type, value)) return 'json';
  if (isNumeric(type)) return 'number';
  if (type === 'image' || type === 'images') return 'picture';
  if (type === 'boolean') return 'choice';
  if (type === 'string') return 'text';
  if (type === 'array' && ((value ?? []) as unknown[]).every((item) => typeof item === 'string')) return 'list';
  return 'json';
});

const CHOICES = [
  { value: 'unset', label: 'Not set' },
  { value: 'true', label: 'Yes' },
  { value: 'false', label: 'No' },
];

function numberError(text: string): string {
  if (!text) return '';
  if (!Number.isFinite(Number(text))) return 'Not a number';
  return props.type === 'integer' && !Number.isInteger(Number(text)) ? 'Not a whole number' : '';
}

function jsonError(text: string): string {
  if (!text) return '';
  try {
    JSON.parse(text);
    return '';
  } catch {
    return 'Not valid JSON';
  }
}
</script>

<template>
  <CommitInput
    v-if="kind === 'number'"
    :model-value="value === undefined ? '' : String(value)"
    :check="numberError"
    :aria-label="label"
    placeholder="Not set"
    @commit="emit('update', $event === '' ? undefined : Number($event))"
  />
  <PictureInput
    v-else-if="kind === 'picture'"
    :model-value="(value as string | string[] | undefined) ?? (type === 'images' ? [] : '')"
    :card="card"
    :aria-label="label"
    @update:model-value="emit('update', $event.length > 0 ? $event : undefined)"
  />
  <USelect
    v-else-if="kind === 'choice'"
    :model-value="value === undefined ? 'unset' : String(value)"
    :items="CHOICES"
    :aria-label="label"
    class="w-full"
    @update:model-value="emit('update', $event === 'unset' ? undefined : $event === 'true')"
  />
  <TagListInput
    v-else-if="kind === 'list'"
    :model-value="(value as string[] | undefined) ?? []"
    :aria-label="label"
    placeholder="Add an item"
    @update:model-value="emit('update', $event)"
  />
  <UInput
    v-else-if="kind === 'text'"
    :model-value="(value as string | undefined) ?? ''"
    :aria-label="label"
    :placeholder="value === undefined ? 'Not set' : 'Empty'"
    class="w-full"
    @update:model-value="emit('update', String($event ?? ''))"
  />
  <CommitInput
    v-else
    multiline
    :model-value="value === undefined ? '' : JSON.stringify(value, null, 1)"
    :check="jsonError"
    :aria-label="label"
    placeholder="Not set"
    @commit="emit('update', $event === '' ? undefined : JSON.parse($event))"
  />
</template>
