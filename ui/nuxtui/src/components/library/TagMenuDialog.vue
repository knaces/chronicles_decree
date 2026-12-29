<script setup lang="ts">
// Which tags the Tags menus offer and which share one name, for the whole library. Every change counts at once.
import { computed, ref, watch } from 'vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCheckbox from '@nuxt/ui/components/Checkbox.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import { LIBRARY_KINDS } from '@/app/guards';
import DialogContainer from '@/components/container/DialogContainer.vue';
import FormField from '@/components/container/FormField.vue';
import { icons } from '@/design/icons';
import { isNewTag, offerTags, setHideNew, tagKey, tagOffered, ungroupTags } from '@/shared/tag-menu';
import type { TagGroup, TagMenu } from '@/shared/tag-menu';
import { useCollectionsStore, useUiStateStore } from '@/stores';
import { LIBRARY_ADAPTERS, libraryEntitiesForKind, tagsInUse } from './library-helpers';
import TagGroupForm from './TagGroupForm.vue';

const open = defineModel<boolean>('open', { required: true });

const collections = useCollectionsStore();
const uiState = useUiStateStore();

const kinds = LIBRARY_KINDS.map((kind) => LIBRARY_ADAPTERS[kind].collectionKind);
watch(open, (now) => now && kinds.forEach((kind) => void collections.ensureLoaded(kind)), { immediate: true });
// The rule for new tags takes those in use as decided, so it needs all of them.
const loaded = computed(() => kinds.every((kind) => collections.loaded[kind]));

const menu = computed(() => uiState.prefs.tagMenu);
const entities = computed(() => LIBRARY_KINDS.flatMap((kind) => libraryEntitiesForKind(kind, collections)));
const single = computed(() => tagsInUse(entities.value));
const counts = computed(() => new Map(tagsInUse(entities.value, menu.value).map(({ tag, count }) => [tag, count])));
// A group nothing carries now is listed too, or it could not be undone.
const all = computed(() =>
  [...new Set([...counts.value.keys(), ...menu.value.groups.map(({ name }) => name)])].sort((a, b) =>
    a.localeCompare(b),
  ),
);
const groupOf = (name: string): TagGroup | undefined =>
  menu.value.groups.find((group) => group.name === name);
const spelling = computed(() => new Map(single.value.map(({ tag }) => [tagKey(tag), tag])));
const members = (name: string): string =>
  (groupOf(name)?.tags ?? []).map((tag) => spelling.value.get(tag) ?? tag).join(', ');
const waiting = (tag: string): boolean => menu.value.hideNew && isNewTag(menu.value, tag);

const search = ref('');
const found = computed(() => {
  const needle = search.value.trim().toLowerCase();
  const tags = all.value.filter((tag) => `${tag}\n${members(tag)}`.toLowerCase().includes(needle));
  const rank = (tag: string): number => (waiting(tag) ? 0 : groupOf(tag) ? 1 : 2);
  return tags.sort((a, b) => rank(a) - rank(b));
});
const count = computed(() => all.value.filter((tag) => tagOffered(menu.value, tag)).length);

const failed = ref(false);
async function save(next: TagMenu): Promise<void> {
  failed.value = !(await uiState.setPref('tagMenu', next));
}

/** The group being changed, `null` for a new one, undefined while the form is closed. */
const editing = ref<TagGroup | null>();
watch(open, () => (editing.value = undefined));
async function saveGroup(next: TagMenu): Promise<void> {
  await save(next);
  if (!failed.value) editing.value = undefined;
}
async function ungroup(name: string): Promise<void> {
  editing.value = undefined;
  await save(ungroupTags(menu.value, name));
}
</script>

<template>
  <DialogContainer :open="open" title="Tags in the menu" informational @update:open="open = $event">
    <template #body>
      <div data-tag-menu-dialog class="flex min-w-0 flex-col gap-3 p-3">
        <p class="m-0 text-sm text-muted">
          What the Tags menu offers, in the library and for a new chat. A hidden tag stays on its
          cards, and search still finds it.
        </p>
        <FormField
          label="Show new tags"
          name="tag-menu-new"
          help="On: a tag that arrives, for example with an imported card, is in the menu at once. Off: it waits here, marked as new, until you turn it on."
        >
          <USwitch
            data-tag-menu-new
            :model-value="!menu.hideNew"
            :disabled="!loaded"
            aria-label="Show new tags"
            @update:model-value="(on) => save(setHideNew(menu, on !== true, [...all, ...single.map(({ tag }) => tag)]))"
          />
        </FormField>
        <p v-if="failed" class="m-0 text-xs text-error" role="alert">This could not be saved. Try again.</p>
        <div class="flex min-w-0 flex-wrap items-center gap-2">
          <UInput
            v-model="search"
            data-tag-menu-search
            type="search"
            :icon="icons.search"
            placeholder="Search"
            aria-label="Search tags"
            :ui="{ base: 'touch-target' }"
            class="min-w-0 flex-1 basis-40"
          />
          <UButton
            data-tag-menu-show-all
            :label="search.trim() ? 'Show these' : 'Show all'"
            size="sm"
            color="neutral"
            variant="outline"
            class="touch-target"
            :disabled="found.every((tag) => tagOffered(menu, tag))"
            @click="save(offerTags(menu, found, true))"
          />
          <UButton
            data-tag-menu-hide-all
            :label="search.trim() ? 'Hide these' : 'Hide all'"
            size="sm"
            color="neutral"
            variant="outline"
            class="touch-target"
            :disabled="!found.some((tag) => tagOffered(menu, tag))"
            @click="save(offerTags(menu, found, false))"
          />
          <UButton
            data-tag-group-new
            label="Group tags"
            title="Show several tags under one name"
            size="sm"
            color="neutral"
            variant="outline"
            class="touch-target"
            :disabled="single.length === 0 || editing !== undefined"
            @click="editing = null"
          />
        </div>
        <TagGroupForm
          v-if="editing !== undefined"
          :key="editing?.name ?? ''"
          :menu="menu"
          :tags="single"
          :group="editing"
          @save="saveGroup"
          @cancel="editing = undefined"
        />
        <p data-tag-menu-count class="m-0 text-xs text-muted">
          {{ all.length === 0 ? 'Nothing in the library has tags yet.' : `${count} of ${all.length} shown. The number is how many cards and other entries use the tag.` }}
        </p>
        <p v-if="all.length > 0 && found.length === 0" class="m-0 text-sm text-muted">No tag matches.</p>
        <ul class="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-x-3 gap-y-1 p-0">
          <li
            v-for="tag in found"
            :key="tag"
            class="flex min-w-0 items-center gap-1.5"
            :class="groupOf(tag) && 'col-span-full'"
          >
            <UCheckbox
              :data-tag-menu-tag="tag"
              :model-value="tagOffered(menu, tag)"
              :label="tag"
              class="touch-target min-w-0 items-center"
              :ui="{ label: 'wrap-anywhere' }"
              @update:model-value="(on) => save(offerTags(menu, [tag], on === true))"
            />
            <span data-tag-menu-uses class="shrink-0 text-xs text-muted tabular-nums">{{ counts.get(tag) ?? 0 }}</span>
            <UBadge v-if="waiting(tag)" label="new" size="sm" color="info" variant="subtle" />
            <template v-if="groupOf(tag)">
              <span data-tag-group-members class="min-w-0 flex-1 truncate text-xs text-muted" :title="members(tag)">{{ members(tag) }}</span>
              <UButton
                data-tag-group-edit
                :icon="icons.pencil"
                :aria-label="`Change the group ${tag}`"
                title="Change this group"
                size="xs"
                color="neutral"
                variant="ghost"
                class="touch-target shrink-0"
                @click="editing = groupOf(tag)"
              />
              <UButton
                data-tag-group-undo
                label="Ungroup"
                title="Show its tags one by one again"
                size="xs"
                color="neutral"
                variant="ghost"
                class="touch-target shrink-0"
                @click="ungroup(tag)"
              />
            </template>
          </li>
        </ul>
      </div>
    </template>
  </DialogContainer>
</template>
