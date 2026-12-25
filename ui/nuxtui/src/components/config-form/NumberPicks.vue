<script setup lang="ts">
// Quick picks under a number field: one press sets a common value, any other
// number is still typed into the field itself.
import UButton from '@nuxt/ui/components/Button.vue';
import type { NumberPick } from '@/shared/number-picks';

const props = withDefaults(
  defineProps<{
    modelValue: number | null | undefined;
    picks: readonly NumberPick[];
    /** Name of the field, for the group. */
    label: string;
    disabled?: boolean;
  }>(),
  { disabled: false },
);

const emit = defineEmits<{ 'update:modelValue': [value: number | null] }>();

function active(pick: NumberPick): boolean {
  return (props.modelValue ?? null) === pick.value;
}
</script>

<template>
  <div
    data-number-picks
    role="group"
    :aria-label="`Common values: ${props.label}`"
    class="flex min-w-0 flex-wrap items-center gap-1"
  >
    <!-- A value that is worked out rather than fixed, such as Auto. -->
    <slot />
    <UButton
      v-for="pick in props.picks"
      :key="pick.label"
      type="button"
      :data-number-pick="pick.value ?? ''"
      :label="pick.label"
      :title="pick.value === null ? undefined : pick.value.toLocaleString('en-US')"
      :aria-pressed="active(pick) ? 'true' : 'false'"
      size="xs"
      :color="active(pick) ? 'primary' : 'neutral'"
      :variant="active(pick) ? 'soft' : 'outline'"
      class="touch-target touch-square justify-center px-1.5"
      :disabled="props.disabled"
      @click="emit('update:modelValue', pick.value)"
    />
  </div>
</template>
