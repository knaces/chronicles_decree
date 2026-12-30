<script setup lang="ts">
// The cards the app ships, by kind, with a tick each: what it is, what comes
// along with it, and how the library's copy compares. The list is what the
// server ships. Used by Library > Templates and by the first choice of a new
// profile.
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCheckbox from '@nuxt/ui/components/Checkbox.vue';
import EntityAvatar from '@/components/media/EntityAvatar.vue';
import type { TemplateItem } from '@/contracts/wire.generated';
import { useLibraryStore } from '@/stores';
import { templateBrings, templateMarks, templateText, toggleSelectedName } from './import-helpers';
import type { TemplateSelection } from './import-helpers';

const library = useLibraryStore();
const props = defineProps<{
  universes: TemplateItem[];
  characters: TemplateItem[];
  disabled?: boolean;
}>();
const selected = defineModel<TemplateSelection>({ required: true });

const GROUPS = [
  { key: 'universes', kind: 'universe', title: 'Universes', label: 'Universe templates', empty: 'No universe templates.' },
  { key: 'characters', kind: 'character', title: 'Characters', label: 'Character templates', empty: 'No character templates.' },
] as const;
type GroupKey = (typeof GROUPS)[number]['key'];

function toggle(key: GroupKey, name: string, checked: unknown): void {
  if (props.disabled) return;
  selected.value = { ...selected.value, [key]: toggleSelectedName(selected.value[key], name, checked === true) };
}

const all = (key: GroupKey): boolean => props[key].every((item) => selected.value[key].includes(item.name));

function toggleAll(key: GroupKey): void {
  selected.value = { ...selected.value, [key]: all(key) ? [] : props[key].map((item) => item.name) };
}
</script>

<template>
  <section
    v-for="group in GROUPS"
    :key="group.key"
    :data-templates-section="group.key"
    class="flex min-w-0 flex-col gap-1"
    :aria-label="group.label"
  >
    <div class="flex flex-wrap items-center gap-2">
      <h3 class="text-sm font-semibold text-highlighted">{{ group.title }} ({{ props[group.key].length }})</h3>
      <UButton
        v-if="props[group.key].length > 0"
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
    <p v-if="props[group.key].length === 0" :data-templates-section-empty="group.key" class="text-xs text-muted">
      {{ group.empty }}
    </p>
    <ul v-else class="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-1">
      <li
        v-for="item in props[group.key]"
        :key="item.name"
        :data-templates-item="`${group.kind}:${item.name}`"
        :data-templates-imported="item.imported ? 'true' : 'false'"
        class="flex min-w-0 items-start gap-2 rounded border border-default px-2 py-1"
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
        <EntityAvatar :src="library.templatePictureUrl(group.kind, item)" :name="item.display_name || item.name" class="size-10" />
      </li>
    </ul>
  </section>
</template>
