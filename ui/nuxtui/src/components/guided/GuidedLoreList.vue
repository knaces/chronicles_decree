<script setup lang="ts">
// The entries of a lorebook draft, one row each: open a row to edit it, or
// remove it. It writes the draft's JSON, so the JSON editor shows the same.
import { computed, ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import FormField from '@/components/container/FormField.vue';
import TagListInput from '@/components/library/editors/TagListInput.vue';
import { icons } from '@/design/icons';
import { parseGuidedArtifactDraft } from '@/stores/guided-helpers';

const props = defineProps<{ json: string }>();
const emit = defineEmits<{ update: [json: string] }>();

type Json = Record<string, unknown>;

const record = (value: unknown): Json =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {};
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

const artifact = computed(() => parseGuidedArtifactDraft(props.json).value);
const entries = computed(() => {
  const list = artifact.value?.entries;
  return (Array.isArray(list) ? list : []).map((entry) => {
    const spec = record(record(entry).spec);
    const words = record(record(spec.match).keyword).list;
    return {
      key: text(record(entry).key),
      description: text(spec.description),
      keywords: Array.isArray(words) ? words.map(String) : [],
    };
  });
});

const openRow = ref<number | null>(null);

function write(change: (draft: Json, list: Json[]) => void): void {
  if (!artifact.value) return;
  const draft = JSON.parse(JSON.stringify(artifact.value)) as Json;
  const list = (Array.isArray(draft.entries) ? draft.entries : []) as Json[];
  draft.entries = list;
  change(draft, list);
  emit('update', JSON.stringify(draft, null, 2));
}

function setEntry(index: number, patch: { key?: string; description?: string; keywords?: string[] }) {
  write((_draft, list) => {
    const entry = record(list[index]);
    const spec = record(entry.spec);
    if (patch.key !== undefined) entry.key = patch.key;
    if (patch.description !== undefined) spec.description = patch.description;
    if (patch.keywords !== undefined) {
      const match = record(spec.match);
      spec.match = { ...match, keyword: { ...record(match.keyword), list: patch.keywords } };
    }
    entry.spec = spec;
  });
}

function removeEntry(index: number): void {
  openRow.value = null;
  write((_draft, list) => list.splice(index, 1));
}

function setName(value: string): void {
  write((draft) => {
    draft.name = value;
  });
}
</script>

<template>
  <div v-if="artifact" data-guided-lore-list class="flex min-w-0 flex-col gap-2">
    <FormField label="Lorebook name" help="The name the lorebook is saved under.">
      <UInput
        data-guided-lore-name
        :model-value="text(artifact.name)"
        class="w-full"
        @update:model-value="(value) => setName(String(value))"
      />
    </FormField>
    <p class="m-0 text-meta text-muted" data-guided-lore-count>
      {{ entries.length }} {{ entries.length === 1 ? 'entry' : 'entries' }}
    </p>
    <ul class="m-0 flex list-none flex-col gap-1 p-0">
      <li
        v-for="(entry, index) in entries"
        :key="index"
        data-guided-lore-entry
        class="rounded-md border border-default"
      >
        <div class="flex min-w-0 items-start gap-1">
          <UButton
            data-guided-lore-toggle
            :icon="openRow === index ? icons.chevronDown : icons.chevronRight"
            :aria-expanded="openRow === index"
            color="neutral"
            variant="ghost"
            size="xs"
            class="min-w-0 flex-1 justify-start text-left touch-target"
            @click="openRow = openRow === index ? null : index"
          >
            <span class="min-w-0 wrap-anywhere">
              <span class="font-semibold text-highlighted">{{ entry.key || 'No title' }}</span>
              <span class="ml-2 text-muted">{{ entry.keywords.join(', ') }}</span>
            </span>
          </UButton>
          <UButton
            data-guided-lore-remove
            :icon="icons.trash"
            :aria-label="`Remove ${entry.key}`"
            :title="`Remove ${entry.key}`"
            color="neutral"
            variant="ghost"
            size="xs"
            class="touch-target"
            @click="removeEntry(index)"
          />
        </div>
        <div v-if="openRow === index" class="flex min-w-0 flex-col gap-2 p-2">
          <FormField label="Title" help="Names the entry. Each title in a lorebook is different.">
            <UInput
              data-guided-lore-title
              :model-value="entry.key"
              class="w-full"
              @update:model-value="(value) => setEntry(index, { key: String(value) })"
            />
          </FormField>
          <FormField label="Keywords" help="Any one of these in the recent messages brings the entry in.">
            <TagListInput
              :model-value="entry.keywords"
              aria-label="Keywords"
              @update:model-value="(keywords) => setEntry(index, { keywords })"
            />
          </FormField>
          <FormField label="Text" help="What the model reads when the entry is in the prompt.">
            <UTextarea
              data-guided-lore-text
              :model-value="entry.description"
              :rows="4"
              autoresize
              class="w-full"
              @update:model-value="(value) => setEntry(index, { description: String(value) })"
            />
          </FormField>
        </div>
      </li>
    </ul>
  </div>
</template>
