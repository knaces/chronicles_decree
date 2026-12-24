<script setup lang="ts">
// Shared section card for Settings tabs: UCard with the standardized header
// (h2 title at text-base/semibold/highlighted) plus an optional actions slot
// rendered beside the title, and the default content slot. Tabs pass their
// data-* hooks/class through to the card root via attr fallthrough.
import UCard from '@nuxt/ui/components/Card.vue';

const props = withDefaults(
  defineProps<{
    title: string;
    headingId?: string;
    form?: boolean;
  }>(),
  { headingId: undefined, form: false },
);
</script>

<template>
  <UCard
    class="min-w-0 shrink-0"
    :ui="{
      header: 'px-3 py-2 sm:px-4',
      body: props.form ? 'flex min-w-0 flex-col gap-3 p-3 sm:p-4' : 'min-w-0 p-3 sm:p-4',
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
