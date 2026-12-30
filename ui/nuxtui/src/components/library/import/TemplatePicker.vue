<script setup lang="ts">
// What the app ships, by kind, with a tick each: what it is, what comes along
// with it, and how the library's copy compares. A lorebook also names its
// entries, each with its note. The list is what the server ships. Used by
// Library > Templates and, without lorebooks, by the first choice of a new profile.
import { computed } from 'vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCheckbox from '@nuxt/ui/components/Checkbox.vue';
import FieldHelp from '@/components/container/FieldHelp.vue';
import EntityAvatar from '@/components/media/EntityAvatar.vue';
import type { TemplateItem } from '@/contracts/wire.generated';
import { useLibraryStore } from '@/stores';
import { templateBrings, templateMarks, templateText, toggleSelectedName } from './import-helpers';
import type { TemplateSelection } from './import-helpers';

const library = useLibraryStore();
const props = defineProps<{
  universes: TemplateItem[];
  characters: TemplateItem[];
  /** Left out where lorebooks are not offered. */
  lorebooks?: TemplateItem[];
  disabled?: boolean;
}>();
const selected = defineModel<TemplateSelection>({ required: true });

const GROUPS = [
  { key: 'universes', kind: 'universe', title: 'Universes', label: 'Universe templates', empty: 'No universe templates.' },
  { key: 'characters', kind: 'character', title: 'Characters', label: 'Character templates', empty: 'No character templates.' },
  { key: 'lorebooks', kind: 'lorebook', title: 'Lorebooks', label: 'Lorebook templates', empty: 'No lorebook templates.' },
] as const;
type GroupKey = (typeof GROUPS)[number]['key'];
const groups = computed(() =>
  GROUPS.filter((group) => props[group.key]).map((group) => ({ ...group, items: props[group.key] ?? [] })),
);
const names = (key: GroupKey): string[] => (props[key] ?? []).map((item) => item.name);

function toggle(key: GroupKey, name: string, checked: unknown): void {
  if (props.disabled) return;
  selected.value = { ...selected.value, [key]: toggleSelectedName(selected.value[key], name, checked === true) };
}

const all = (key: GroupKey): boolean => names(key).every((name) => selected.value[key].includes(name));

function toggleAll(key: GroupKey): void {
  selected.value = { ...selected.value, [key]: all(key) ? [] : names(key) };
}
</script>

<template>
  <section
    v-for="group in groups"
    :key="group.key"
    :data-templates-section="group.key"
    class="flex min-w-0 flex-col gap-1"
    :aria-label="group.label"
  >
    <div class="flex flex-wrap items-center gap-2">
      <h3 class="text-sm font-semibold text-highlighted">{{ group.title }} ({{ group.items.length }})</h3>
      <UButton
        v-if="group.items.length > 0"
        :data-templates-all="group.key"
        :label="all(group.key) ? 'Clear' : 'Select all'"
        :aria-label="`${all(group.key) ? 'Clear' : 'Select all'}: ${group.title}`"
        size="xs"
        color="neutral"
        variant="ghost"
        class="touch-target"
        :disabled="disabled"
        @click="toggleAll(group.key)"
      />
    </div>
    <p v-if="group.items.length === 0" :data-templates-section-empty="group.key" class="text-xs text-muted">
      {{ group.empty }}
    </p>
    <ul v-else class="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-1">
      <li
        v-for="item in group.items"
        :key="item.name"
        :data-templates-item="`${group.kind}:${item.name}`"
        :data-templates-imported="item.imported ? 'true' : 'false'"
        class="flex min-w-0 flex-wrap items-start gap-2 rounded border border-default px-2 py-1"
      >
        <UCheckbox
          :data-templates-checkbox="`${group.kind}:${item.name}`"
          :model-value="selected[group.key].includes(item.name)"
          :disabled="disabled"
          class="min-w-0 flex-1"
          :ui="{ wrapper: 'min-w-0 flex-1', description: 'text-xs' }"
          @update:model-value="(checked) => toggle(group.key, item.name, checked)"
        >
          <template #label>
            <span class="wrap-anywhere">{{ item.display_name || item.name }}</span>
          </template>
          <template #description>
            <span v-if="templateText(item)" class="line-clamp-2 wrap-anywhere" :title="templateText(item)">
              {{ templateText(item) }}
            </span>
            <span v-if="templateBrings(item)" data-templates-brings class="block text-dimmed">
              {{ templateBrings(item) }}
            </span>
          </template>
        </UCheckbox>
        <span v-if="item.imported" class="flex shrink-0 flex-col items-end gap-1">
          <UBadge
            v-for="mark in templateMarks(item)"
            :key="mark.label"
            data-templates-imported-badge
            :label="mark.label"
            :color="mark.color"
            variant="subtle"
            size="sm"
          />
        </span>
        <EntityAvatar v-if="group.kind !== 'lorebook'" :src="library.templatePictureUrl(group.kind, item)" :name="item.display_name || item.name" class="size-10" />
        <ul v-if="item.entries?.length" data-templates-entries class="m-0 flex w-full list-none flex-wrap gap-x-3 gap-y-1 p-0 ps-6 text-xs text-toned">
          <li v-for="entry in item.entries" :key="entry.name" class="flex min-w-0 items-center gap-1">
            <span class="wrap-anywhere">{{ entry.name }}</span>
            <FieldHelp v-if="entry.note" :label="entry.name" :text="entry.note" />
          </li>
        </ul>
      </li>
    </ul>
  </section>
</template>
