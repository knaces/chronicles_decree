<script setup lang="ts">
// A titled, bordered group of fields that belong together inside a section of
// a long form. It wraps as one unit, so its fields never mix with those of the
// group beside it. `fields` (how many it holds) sizes it in a wrapping row.
import { computed } from 'vue';

const props = withDefaults(
  defineProps<{ title: string; hint?: string; fields?: number }>(),
  { hint: '', fields: 3 },
);

const flexStyle = computed(() => ({
  flex: `${props.fields} 1 ${props.fields * 11 + (props.fields - 1) + 1.5}rem`,
}));
</script>

<template>
  <fieldset
    data-field-group
    class="m-0 min-w-0 max-w-full rounded-md border border-default px-3 pt-1 pb-3"
    :style="flexStyle"
  >
    <legend class="px-1 text-sm font-semibold text-toned">{{ props.title }}</legend>
    <div class="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,11rem),1fr))] items-start gap-x-4 gap-y-3">
      <slot />
    </div>
    <p v-if="props.hint" class="m-0 mt-2 text-xs text-muted">{{ props.hint }}</p>
  </fieldset>
</template>
