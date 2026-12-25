<script setup lang="ts">
// Bulk tagging for the selected gallery pictures: one tags field, added to or
// removed from every selected picture in one server transaction.
import { computed, ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import FormField from '@/components/container/FormField.vue';
import TagListInput from '@/components/library/editors/TagListInput.vue';
import TagSetPicker from './TagSetPicker.vue';
import { galleryTagsError } from './gallery-helpers';

const props = defineProps<{
  selected: number;
  total: number;
  busy: boolean;
  apply: (change: { add?: string[]; remove?: string[] }) => Promise<boolean>;
}>();
const emit = defineEmits<{ selectAll: []; clear: [] }>();

const tags = ref<string[]>([]);
const error = computed(() => galleryTagsError(tags.value));
const ready = computed(() => !props.busy && tags.value.length > 0 && error.value === null);

async function run(mode: 'add' | 'remove'): Promise<void> {
  if (!ready.value) return;
  const change = mode === 'add' ? { add: [...tags.value] } : { remove: [...tags.value] };
  if (await props.apply(change)) tags.value = [];
}
</script>

<template>
  <div
    data-gallery-tag-bar
    class="flex min-w-0 flex-col gap-2 rounded-md border border-default p-3"
  >
    <div class="flex flex-wrap items-center gap-2">
      <span data-gallery-selected class="text-sm text-highlighted">{{ selected }} selected</span>
      <UButton
        data-gallery-select-all
        label="Select all"
        size="xs"
        color="neutral"
        variant="ghost"
        :disabled="selected === total"
        class="touch-target"
        @click="emit('selectAll')"
      />
      <UButton
        data-gallery-select-none
        label="Clear"
        size="xs"
        color="neutral"
        variant="ghost"
        class="touch-target"
        @click="emit('clear')"
      />
    </div>
    <FormField label="Tags to add or remove" help="Applies to every selected picture." class="min-w-0 max-w-md">
      <TagListInput
        v-model="tags"
        data-gallery-bulk-tags
        aria-label="Tags for selected pictures"
        :disabled="busy"
      />
    </FormField>
    <p v-if="error" class="text-xs text-error" role="alert">{{ error }}</p>
    <TagSetPicker :tags="tags" :disabled="busy" @apply="tags = $event" />
    <div class="flex flex-wrap items-center gap-2">
      <UButton
        data-gallery-bulk-add
        label="Add tags"
        size="sm"
        :loading="busy"
        :disabled="!ready"
        class="touch-target"
        @click="run('add')"
      />
      <UButton
        data-gallery-bulk-remove
        label="Remove tags"
        size="sm"
        color="neutral"
        variant="outline"
        :disabled="!ready"
        class="touch-target"
        @click="run('remove')"
      />
    </div>
  </div>
</template>
