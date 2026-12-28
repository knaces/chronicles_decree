<script setup lang="ts">
// A length of time or a size: a whole number beside its unit. The value is
// always one in force, in seconds or bytes; an emptied field keeps it. Another
// unit keeps the number, so 30 days becomes 30 hours.
import { computed, ref, useId, watch } from 'vue';
import USelect from '@nuxt/ui/components/Select.vue';
import ConfigNumberField from './ConfigNumberField.vue';
import { fittingUnit, unitsOf } from '@/shared/units';
import type { UnitKind } from '@/shared/units';

defineOptions({ inheritAttrs: false });
const props = withDefaults(
  defineProps<{
    modelValue: number | undefined;
    kind: UnitKind;
    label: string;
    min?: number | undefined;
    max?: number | undefined;
    disabled?: boolean;
    syncToken?: number;
  }>(),
  { min: undefined, max: undefined, disabled: false, syncToken: 0 },
);
const emit = defineEmits<{
  'update:modelValue': [value: number | null];
  'update:invalid': [message: string | null];
}>();

const unitId = useId();
const unit = ref(fittingUnit(props.kind, props.modelValue));
const resets = ref(0);
const count = computed(() =>
  props.modelValue === undefined ? undefined : props.modelValue / unit.value.factor,
);
const items = computed(() =>
  unitsOf(props.kind).map((entry) => ({
    label: count.value === 1 ? entry.one : entry.name,
    value: entry.name,
  })),
);

// A value from elsewhere picks its unit; one typed here keeps the chosen unit.
let sent: number | undefined;
watch(
  () => [props.modelValue, props.syncToken] as const,
  ([value, token], [, before]) => {
    if (token === before && value === sent) return;
    unit.value = fittingUnit(props.kind, value);
  },
);

function send(value: number | null): void {
  if (value !== null) sent = value;
  emit('update:modelValue', value);
}

function onUnit(name: unknown): void {
  const next = unitsOf(props.kind).find((entry) => entry.name === name);
  if (!next || next === unit.value) return;
  const number = count.value;
  unit.value = next;
  resets.value += 1;
  if (number !== undefined) send(number * next.factor);
}
</script>

<template>
  <div class="flex min-w-0 gap-1">
    <ConfigNumberField
      v-bind="$attrs"
      :model-value="count"
      :label="label"
      integer
      prefilled
      :min="min === undefined ? undefined : Math.ceil(min / unit.factor)"
      :max="max === undefined ? undefined : Math.floor(max / unit.factor)"
      :disabled="disabled"
      :sync-token="syncToken + resets"
      class="min-w-0 flex-1"
      @update:model-value="(value) => send(value === null ? null : value * unit.factor)"
      @update:invalid="(message) => emit('update:invalid', message)"
    />
    <USelect
      :id="unitId"
      data-unit
      :model-value="unit.name"
      :items="items"
      :aria-label="`Unit of ${label}`"
      :disabled="disabled"
      class="w-26 shrink-0"
      @update:model-value="onUnit"
    />
  </div>
</template>
