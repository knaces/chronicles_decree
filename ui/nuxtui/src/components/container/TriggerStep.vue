<script setup lang="ts">
// One trigger or timing rule as a compact row: a switch, its name and what it
// is set to. Switched on, it opens to its own settings; switched off, it has
// none to show. `order` numbers the rows that are checked one after another.
// Shared by everything with triggers, so they look the same everywhere.
import { computed, useId } from 'vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import { icons } from '@/design/icons';
import type { IconRef } from '@/design/icons';
import FieldHelp from './FieldHelp.vue';
import { useSection } from './sections';

const props = defineProps<{
  title: string;
  on: boolean;
  summary: string;
  help: string;
  order?: number;
  /** The sign this trigger has in lists. */
  icon?: IconRef;
  disabled?: boolean;
}>();
const emit = defineEmits<{ 'update:on': [boolean] }>();

const contentId = useId();
const { open, error, setOpen } = useSection({
  key: () => props.title,
  defaultOpen: true,
  forget: true,
});
const shown = computed(() => props.on && open.value);

function toggle(next: boolean): void {
  if (next) setOpen(true);
  emit('update:on', next);
}
</script>

<template>
  <section class="min-w-0 rounded-md border border-default" :data-on="props.on">
    <div class="flex min-w-0 items-center gap-2 px-3 py-1.5">
      <span
        v-if="props.order !== undefined"
        class="flex size-5 shrink-0 items-center justify-center rounded-full text-xs font-semibold"
        :class="props.on ? 'bg-primary text-inverted' : 'bg-elevated text-muted'"
      >{{ props.order }}</span>
      <USwitch
        :model-value="props.on"
        :aria-label="props.title"
        :disabled="props.disabled"
        class="touch-target shrink-0 items-center"
        data-step-switch
        @update:model-value="toggle"
      />
      <UIcon v-if="props.icon" :name="props.icon" class="size-4 shrink-0" :class="props.on ? 'text-toned' : 'text-dimmed'" aria-hidden="true" />
      <h4 class="m-0 shrink-0 text-sm font-semibold text-highlighted">{{ props.title }}</h4>
      <FieldHelp :text="props.help" :label="props.title" />
      <UBadge v-if="error" label="Check this" color="error" variant="subtle" size="sm" class="shrink-0" />
      <button
        v-if="props.on"
        type="button"
        class="touch-target flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-left hover:bg-accented/75 focus-visible:outline-2 focus-visible:outline-primary"
        :aria-label="`${props.title} settings: ${props.summary}`"
        :aria-expanded="open"
        :aria-controls="contentId"
        data-step-toggle
        @click="setOpen(!open)"
      >
        <span class="min-w-0 text-meta text-muted wrap-anywhere" data-step-summary>{{ props.summary }}</span>
        <UIcon
          :name="icons.chevronRight"
          class="size-4 shrink-0 text-muted transition-transform"
          :class="open && 'rotate-90'"
          aria-hidden="true"
        />
      </button>
      <span v-else class="min-w-0 flex-1 px-2 text-meta text-muted wrap-anywhere" data-step-summary>{{ props.summary }}</span>
    </div>
    <div
      v-if="props.on"
      v-show="shown"
      :id="contentId"
      class="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,11rem),1fr))] items-start gap-x-4 gap-y-3 border-t border-default p-3"
    >
      <slot />
    </div>
  </section>
</template>
