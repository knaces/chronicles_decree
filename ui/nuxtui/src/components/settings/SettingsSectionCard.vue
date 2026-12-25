<script setup lang="ts">
// Shared section card for Settings tabs: UCard with the standardized header
// (h2 title at text-base/semibold/highlighted), optional actions slot, and the
// default content slot. `form` lays the body out as a grid, so as many
// settings sit on one row as fit. `fields` (the group's field count) sizes the
// card in the panel's wrapping row: small groups share a line, a card without
// it takes the full width. Tabs pass data-* hooks through to the card root.
import { computed } from 'vue';
import UCard from '@nuxt/ui/components/Card.vue';

const props = withDefaults(
  defineProps<{
    title: string;
    headingId?: string;
    form?: boolean;
    fields?: number;
  }>(),
  { headingId: undefined, form: false, fields: undefined },
);

// Room for up to three 14rem cells (plus gaps and padding) before wrapping.
const flexStyle = computed(() => {
  if (props.fields === undefined) return { flex: '1 1 100%' };
  const cells = Math.max(1, Math.min(props.fields, 3));
  return { flex: `${cells} 1 ${cells * 14 + (cells - 1) * 1.5 + 2}rem` };
});
</script>

<template>
  <UCard
    class="min-w-0 max-w-full"
    :style="flexStyle"
    :ui="{
      header: 'px-3 py-2 sm:px-4',
      body: props.form
        ? '@container grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,14rem),1fr))] items-start gap-x-6 gap-y-3 p-3 sm:p-4 [&>:not([data-profile-field],[data-browser-voice],[data-role-default],[data-role-universe-reaction],.contents)]:col-span-full'
        : 'min-w-0 p-3 sm:p-4',
    }"
  >
    <template #header>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h2 :id="props.headingId" class="m-0 text-base font-semibold text-highlighted">
          {{ props.title }}
        </h2>
        <slot name="actions" />
      </div>
    </template>
    <slot />
  </UCard>
</template>
