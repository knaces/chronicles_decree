<script setup lang="ts">
// What a library record says about itself: tags, creator, version and note. The
// same section in every library editor, closed with a summary. The owner applies
// each `update` to its draft. `owner` names the fields for tests
// (`data-<owner>-tags`); a record without a note leaves `note` out.
import { computed, nextTick, ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import FormField from '@/components/container/FormField.vue';
import FormSection from '@/components/container/FormSection.vue';
import { icons } from '@/design/icons';
import { withStyleTags } from '@/shared/chat-style';
import { useCollectionsStore } from '@/stores';
import { tagsInUse } from '../library-helpers';
import { NOTE_PROPS } from './editor-helpers';
import type { MetadataPatch } from './editor-helpers';
import TagListInput from './TagListInput.vue';

const props = withDefaults(
  defineProps<{
    owner: string;
    tags: readonly string[];
    createdBy: string;
    version: string;
    note?: string | undefined;
    noteHelp?: string;
    /** Who reads these fields. */
    hint?: string;
    disabled?: boolean;
  }>(),
  {
    note: undefined,
    noteHelp: 'For yourself.',
    hint: 'Not sent to the AI.',
    disabled: false,
  },
);
const emit = defineEmits<{ update: [patch: MetadataPatch] }>();

const collections = useCollectionsStore();
const isUniverse = computed(() => props.owner === 'universe');
const STYLE_HELP =
  'Narrative and Free-form party also say which style of chat it suits. With both, a new chat starts with the one that comes first; drag to reorder.';
const knownTags = computed(() => {
  const used = tagsInUse([
    ...collections.universes,
    ...collections.characters,
    ...collections.lorebooks,
    ...collections.promptbookEntries,
    ...collections.quickReplies,
  ]);
  return isUniverse.value ? withStyleTags(used) : used;
});

const summary = computed(() =>
  [
    props.tags.length === 0
      ? 'No tags'
      : `${props.tags.length} ${props.tags.length === 1 ? 'tag' : 'tags'}`,
    props.createdBy.trim() && `by ${props.createdBy.trim()}`,
    props.version.trim(),
    props.note?.trim() && 'with a note',
  ]
    .filter(Boolean)
    .join(', '),
);

const attr = (field: string): Record<string, string> => ({ [`data-${props.owner}-${field}`]: '' });
const text = (next: unknown): string => (next === null || next === undefined ? '' : String(next));

const section = ref<InstanceType<typeof FormSection> | null>(null);
const fields = ref<HTMLElement | null>(null);
async function editTags(): Promise<void> {
  section.value?.show();
  // The body shows a moment after the section opens.
  await nextTick();
  await new Promise(requestAnimationFrame);
  fields.value?.querySelector('input')?.focus();
}
</script>

<template>
  <FormSection
    ref="section"
    title="Metadata"
    name="metadata"
    :data-metadata="props.owner"
    :summary="summary"
    closed
  >
    <template #actions>
      <UButton
        data-metadata-edit-tags
        :icon="icons.tag"
        label="Edit tags"
        size="xs"
        color="neutral"
        variant="soft"
        class="touch-target in-data-[open=true]:hidden"
        :disabled="props.disabled"
        @click="editTags"
      />
    </template>
    <div ref="fields" class="flex min-w-0 flex-wrap items-start gap-x-4 gap-y-3">
      <p data-metadata-hint class="m-0 w-full text-xs text-muted">{{ props.hint }}</p>
      <FormField
        label="Tags"
        :help="`Words to find it by: the library searches them and filters by them.${isUniverse ? ` ${STYLE_HELP}` : ''}`"
        name="tags"
        class="min-w-0 max-w-2xl flex-1 basis-80"
      >
        <TagListInput
          v-bind="attr('tags')"
          :model-value="props.tags"
          :suggestions="knownTags"
          :sortable="isUniverse"
          :disabled="props.disabled"
          @update:model-value="emit('update', { tags: $event })"
        />
      </FormField>
      <FormField label="Created by" help="Shown with the card and in exports." name="created_by" class="min-w-0 w-48">
        <UInput
          v-bind="attr('created-by')"
          :model-value="props.createdBy"
          :disabled="props.disabled"
          class="w-full"
          @update:model-value="emit('update', { created_by: text($event) })"
        />
      </FormField>
      <FormField
        label="Version"
        help="Numbers with dots, such as 1.2. Importing a higher version by the same creator can update this one."
        name="version"
        class="min-w-0 w-28"
      >
        <UInput
          v-bind="attr('version')"
          :model-value="props.version"
          :disabled="props.disabled"
          class="w-full"
          @update:model-value="emit('update', { version: text($event) })"
        />
      </FormField>
      <FormField
        v-if="props.note !== undefined"
        label="Note"
        :help="props.noteHelp"
        name="note"
        class="min-w-0 max-w-2xl flex-1 basis-80"
      >
        <UTextarea
          v-bind="{ ...NOTE_PROPS, ...attr('note') }"
          :model-value="props.note"
          :disabled="props.disabled"
          class="w-full"
          @update:model-value="emit('update', { note: text($event) })"
        />
      </FormField>
    </div>
  </FormSection>
</template>
