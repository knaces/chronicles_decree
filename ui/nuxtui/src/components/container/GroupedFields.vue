<script setup lang="ts" generic="T extends { path: string; subgroup?: string }">
// The fields of one form section: first those on their own, then one titled
// FieldGroup per `subgroup`, side by side while they fit. Used in the body of a
// FormSection with `form`. `wide` tells which fields hold long text, `hint` what
// to say under a group.
import { computed } from 'vue';
import FieldGroup from './FieldGroup.vue';

const props = defineProps<{ fields: readonly T[]; wide?: (field: T) => boolean; hint?: (title: string) => string }>();
defineSlots<{ default(props: { field: T }): unknown }>();

const single = computed(() => props.fields.filter((field) => !field.subgroup));
const groups = computed(() => {
  const byTitle = new Map<string, T[]>();
  for (const field of props.fields) {
    if (!field.subgroup) continue;
    const members = byTitle.get(field.subgroup);
    if (members) members.push(field);
    else byTitle.set(field.subgroup, [field]);
  }
  return [...byTitle].map(([title, fields]) => ({
    title,
    fields,
    wide: fields.some((field) => props.wide?.(field)),
  }));
});
</script>

<template>
  <template v-for="field in single" :key="field.path"><slot :field="field" /></template>
  <div v-if="groups.length > 0" class="col-span-full flex min-w-0 flex-wrap items-stretch gap-3">
    <FieldGroup
      v-for="group in groups"
      :key="group.title"
      :title="group.title"
      :hint="props.hint?.(group.title)"
      :fields="group.fields.length"
      :cell="group.wide ? 'text' : 'short'"
    >
      <template v-for="field in group.fields" :key="field.path"><slot :field="field" /></template>
    </FieldGroup>
  </div>
</template>
