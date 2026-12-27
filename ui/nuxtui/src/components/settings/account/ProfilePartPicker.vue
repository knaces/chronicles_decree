<script setup lang="ts">
// The ticks of the profile export and import dialogs, and what the choice
// leaves out.
import { computed } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UCheckbox from '@nuxt/ui/components/Checkbox.vue';
import { PROFILE_PARTS, effectiveParts, missingNotes, partAvailable } from './profile-file';
import type { ProfilePart } from './profile-file';

const props = defineProps<{
  /** Offered parts; all when absent. */
  offered?: readonly ProfilePart[];
  /** How many entries a part has. */
  counts?: Partial<Record<ProfilePart, number>>;
  disabled?: boolean;
}>();
const chosen = defineModel<ProfilePart[]>({ required: true });

const rows = computed(() =>
  PROFILE_PARTS.filter((row) => !props.offered || props.offered.includes(row.value)),
);
const notes = computed(() => missingNotes(effectiveParts(chosen.value)));

function toggle(part: ProfilePart, on: boolean | 'indeterminate'): void {
  chosen.value =
    on === true ? [...chosen.value, part] : chosen.value.filter((value) => value !== part);
}
</script>

<template>
  <div class="flex min-w-0 flex-col gap-3">
    <ul class="m-0 grid list-none grid-cols-1 gap-x-6 gap-y-3 p-0 sm:grid-cols-2">
      <li v-for="row in rows" :key="row.value" :data-profile-part="row.value">
        <UCheckbox
          class="items-start"
          :model-value="chosen.includes(row.value) && partAvailable(row.value, chosen)"
          :label="counts?.[row.value] === undefined ? row.label : `${row.label} (${counts[row.value]})`"
          :description="row.description"
          :disabled="disabled || !partAvailable(row.value, chosen)"
          @update:model-value="(value) => toggle(row.value, value)"
        />
      </li>
    </ul>
    <UAlert v-if="notes.length > 0" data-profile-notes color="info" variant="subtle" title="What is left out">
      <template #description>
        <ul class="m-0 flex list-disc flex-col gap-1 pl-4">
          <li v-for="note in notes" :key="note">{{ note }}</li>
        </ul>
      </template>
    </UAlert>
  </div>
</template>
