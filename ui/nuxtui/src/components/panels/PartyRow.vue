<script setup lang="ts">
// One person of the party as a small row: who they are, one line about them,
// and what must be at hand. The rest opens below it, and opens by itself when
// something in it is wrong. The picture opens a look at the character.
import { computed, useId } from 'vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UCollapsible from '@nuxt/ui/components/Collapsible.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import ULink from '@nuxt/ui/components/Link.vue';
import UPopover from '@nuxt/ui/components/Popover.vue';
import { useSection } from '@/components/container/sections';
import EntityAvatar from '@/components/media/EntityAvatar.vue';
import type { Sheet } from '@/contracts/wire.generated';
import { icons } from '@/design/icons';
import { useAvatarsStore } from '@/stores';
import { characterLabel } from './party-helpers';

const props = defineProps<{ name: string; character?: Sheet | undefined }>();
defineSlots<{ leading?: () => unknown; line?: () => unknown; actions?: () => unknown; default?: () => unknown }>();

const contentId = useId();
const { open, setOpen, error } = useSection({ key: 'party-row', defaultOpen: false, forget: true });
defineExpose({ show: () => setOpen(true) });

const avatars = useAvatarsStore();
const picture = computed(() => (props.character ? avatars.urlFor('character', props.character.id) : ''));
</script>

<template>
  <UCard :data-open="open ? 'true' : 'false'" :ui="{ body: 'p-0 sm:p-0' }" class="min-w-0">
    <div data-party-row class="flex min-w-0 items-center gap-2 p-2">
      <slot name="leading" />
      <UPopover v-if="props.character" :content="{ side: 'bottom', align: 'start' }">
        <UButton
          data-party-avatar
          color="neutral"
          variant="link"
          :aria-label="`About ${props.name}`"
          :title="`About ${props.name}`"
          class="hit-target shrink-0 rounded-full p-0 hover:ring-2 hover:ring-primary/50"
        >
          <EntityAvatar :src="picture" :name="props.name" class="size-10" />
        </UButton>
        <template #content>
          <div data-party-peek class="flex max-w-[min(20rem,calc(100vw-2rem))] flex-col gap-2 p-3">
            <EntityAvatar v-if="picture" :src="picture" :name="props.name" openable class="size-28" />
            <span class="text-sm font-medium text-highlighted">{{ characterLabel(props.character) }}</span>
            <p class="m-0 line-clamp-6 whitespace-pre-line break-words text-sm text-toned">
              {{ props.character.data?.description?.description || 'No description yet.' }}
            </p>
            <ULink :to="`/library/characters/${encodeURIComponent(props.character.id)}`" class="text-sm text-primary">
              Open character
            </ULink>
          </div>
        </template>
      </UPopover>
      <EntityAvatar v-else data-party-avatar src="" :name="props.name" class="size-10" />

      <div class="flex min-w-0 flex-1 flex-col">
        <button
          type="button"
          data-party-row-toggle
          class="flex min-w-0 cursor-pointer items-center gap-1 rounded-sm text-left hover:underline focus-visible:outline-2 focus-visible:outline-primary"
          :aria-expanded="open"
          :aria-controls="contentId"
          @click="setOpen(!open)"
        >
          <span data-party-member-label class="min-w-0 line-clamp-2 wrap-anywhere text-sm font-medium text-highlighted" :title="props.name">
            {{ props.name }}
          </span>
          <UIcon
            :name="icons.chevronRight"
            class="size-4 shrink-0 text-muted transition-transform"
            :class="open && 'rotate-90'"
            aria-hidden="true"
          />
          <UBadge v-if="error" label="Check this" color="error" variant="subtle" size="sm" class="shrink-0" />
        </button>
        <slot name="line" />
      </div>

      <div data-party-member-actions class="flex shrink-0 items-center gap-1">
        <slot name="actions" />
      </div>
    </div>
    <UCollapsible :open="open" :unmount-on-hide="false" @update:open="setOpen">
      <template #content>
        <div :id="contentId" class="flex min-w-0 flex-col gap-2 border-t border-default p-2">
          <slot />
        </div>
      </template>
    </UCollapsible>
  </UCard>
</template>
