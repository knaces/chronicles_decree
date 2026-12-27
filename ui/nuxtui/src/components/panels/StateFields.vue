<script setup lang="ts">
// The fields of one stored record, with nested values grouped under their name.
import UProgress from '@nuxt/ui/components/Progress.vue';
import StateValue from '@/components/panels/StateValue.vue';
import type { StateField } from '@/components/context/state-view';

defineProps<{ fields: StateField[]; disabled?: boolean }>();
const emit = defineEmits<{ save: [field: StateField, value: unknown] }>();
</script>

<template>
  <dl class="m-0 flex min-w-0 flex-col gap-2">
    <div v-for="field in fields" :key="field.key" class="min-w-0" :data-state-field="field.key">
      <template v-if="field.cell.kind === 'group'">
        <dt class="text-meta font-medium text-default">{{ field.label }}</dt>
        <dd class="m-0 mt-1 min-w-0 border-l border-default pl-3">
          <StateFields
            :fields="field.cell.fields"
            :disabled="disabled"
            @save="(inner, value) => emit('save', inner, value)"
          />
        </dd>
      </template>
      <template v-else-if="field.cell.kind === 'pictures'">
        <dt :class="field.cell.many ? 'text-meta text-muted' : 'sr-only'">{{ field.label }}</dt>
        <dd class="m-0 min-w-0">
          <StateValue :field="field" :disabled="disabled" @save="emit('save', field, $event)" />
        </dd>
      </template>
      <template v-else>
        <div class="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3">
          <dt class="min-w-0 break-words text-meta text-muted">{{ field.label }}</dt>
          <dd class="m-0 min-w-0 text-compact text-default">
            <StateValue :field="field" :disabled="disabled" @save="emit('save', field, $event)" />
          </dd>
        </div>
        <UProgress
          v-if="field.cell.kind === 'meter'"
          :model-value="field.cell.value"
          :max="field.cell.max"
          size="sm"
          class="mt-1"
          :aria-label="field.label"
        />
      </template>
    </div>
  </dl>
</template>
