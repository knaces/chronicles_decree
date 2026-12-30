<script setup lang="ts">
// A titled, bordered group of fields that belong together inside a section of
// a long form. It wraps as one unit, so its fields never mix with those of the
// group beside it. The title says what the group is about; its fields leave that
// word out (`groupLabel`). `fields` (how many it holds) sizes the box, which is
// never wider than they need. `cell` is the room of one: `short` values, a
// `line` of text, or long `text`, which alone may fill any width. `help` explains
// the group beside its title; `hint` is a short fact that stays visible.
import { computed } from 'vue';
import FieldHelp from './FieldHelp.vue';
import type { FieldCell } from './types';

const props = withDefaults(
  defineProps<{ title: string; help?: string; hint?: string; fields?: number; cell?: FieldCell }>(),
  { help: '', hint: '', fields: 3, cell: 'short' },
);

// Narrowest and widest cell in rem; text has no widest.
const CELLS: Record<FieldCell, [number, number?]> = { short: [11, 16], line: [15, 22], text: [15] };
const GAP = 1;
const PADDING = 1.625; // px-3 on both sides and the border

const row = (cells: number, cell: number): number => cells * cell + (cells - 1) * GAP + PADDING;
const boxStyle = computed(() => {
  const [min, max] = CELLS[props.cell];
  // Long text may take a row or two of its own, so it does not ask for one line.
  const cells = props.cell === 'text' ? Math.min(props.fields, 3) : props.fields;
  return {
    flex: `${props.fields} 1 ${row(cells, min)}rem`,
    ...(max && { maxWidth: `min(100%, ${row(props.fields, max)}rem)` }),
  };
});
// As many columns as fit, but none without a field.
const gridStyle = computed(() => {
  const share = `(100% - ${(props.fields - 1) * GAP}rem) / ${props.fields} - 0.5px`;
  return {
    gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, max(${CELLS[props.cell][0]}rem, ${share})), 1fr))`,
  };
});
</script>

<template>
  <fieldset
    data-field-group
    class="m-0 min-w-0 rounded-md border border-default px-3 pt-1 pb-3"
    :style="boxStyle"
  >
    <legend class="px-1 text-sm font-semibold text-toned"><span class="inline-flex items-center gap-1">{{ props.title }}<FieldHelp v-if="props.help" :text="props.help" :label="props.title" /></span></legend>
    <div class="@container grid min-w-0 items-start gap-x-4 gap-y-3" :style="gridStyle">
      <slot />
    </div>
    <p v-if="props.hint" class="m-0 mt-2 text-xs text-muted">{{ props.hint }}</p>
  </fieldset>
</template>
