<script setup lang="ts">
// A titled, bordered group of fields that belong together inside a section of
// a long form. It wraps as one unit, so its fields never mix with those of the
// group beside it. `fields` (how many it holds) sizes it in a wrapping row, and
// `wide` gives each more room, for long text.
import { computed } from 'vue';

const props = withDefaults(
  defineProps<{ title: string; hint?: string; fields?: number; wide?: boolean }>(),
  { hint: '', fields: 3 },
);

// Long text may take a row or two of its own, so it does not ask for one line.
const flexStyle = computed(() => {
  const cells = props.wide ? Math.min(props.fields, 3) : props.fields;
  return { flex: `${props.fields} 1 ${cells * (props.wide ? 15 : 11) + (cells - 1) + 1.5}rem` };
});
</script>

<template>
  <fieldset
    data-field-group
    class="m-0 min-w-0 max-w-full rounded-md border border-default px-3 pt-1 pb-3"
    :style="flexStyle"
  >
    <legend class="px-1 text-sm font-semibold text-toned">{{ props.title }}</legend>
    <div
      class="@container grid min-w-0 items-start gap-x-4 gap-y-3"
      :class="
        props.wide
          ? 'grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))]'
          : 'grid-cols-[repeat(auto-fill,minmax(min(100%,11rem),1fr))]'
      "
    >
      <slot />
    </div>
    <p v-if="props.hint" class="m-0 mt-2 text-xs text-muted">{{ props.hint }}</p>
  </fieldset>
</template>
