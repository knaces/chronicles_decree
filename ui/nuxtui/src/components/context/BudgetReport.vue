<script setup lang="ts">
// Read-only budget breakdown shared by the context inspector and payload
// preview: MCW/mode/preset summary, hard limits, used, targets, optional
// scale/compression/summary/at fields, hard error, dropped lore and warnings.
import { computed } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import MetaList from './MetaList.vue';
import { budgetView } from './context-helpers';
import type { BudgetReport as BudgetReportData } from '@/contracts/wire.generated';

const props = defineProps<{ report?: BudgetReportData | null }>();

const view = computed(() => budgetView(props.report ?? null));
</script>

<template>
  <div data-budget-report class="flex min-w-0 flex-col gap-2">
    <p v-if="!view" class="m-0 text-meta text-muted" data-budget-empty>No budget data.</p>
    <template v-else>
      <div v-if="view.hardError" class="flex flex-wrap items-center gap-2">
        <UBadge label="Hard limit error" color="error" variant="subtle" size="sm" />
      </div>
      <MetaList :rows="view.summary" />
      <div
        v-for="section in view.sections"
        :key="section.key"
        class="flex min-w-0 flex-col gap-1"
        :data-budget-section="section.key"
      >
        <h4 class="m-0 text-meta font-semibold uppercase tracking-wide text-muted">
          {{ section.label }}
        </h4>
        <MetaList :rows="section.rows" />
      </div>
      <UAlert
        v-if="view.hardError"
        color="warning"
        variant="subtle"
        :title="view.hardError"
        role="alert"
        data-budget-hard-error
      />
      <UAlert
        v-if="view.loreDropped.length > 0"
        color="warning"
        variant="subtle"
        title="Lore entries dropped"
        data-budget-lore-dropped
      >
        <template #description>
          <ul class="m-0 list-disc pl-4 text-meta">
            <li
              v-for="(item, index) in view.loreDropped"
              :key="`${index}:${item}`"
              class="break-words"
            >
              {{ item }}
            </li>
          </ul>
        </template>
      </UAlert>
      <UAlert
        v-if="view.warnings.length > 0"
        color="warning"
        variant="subtle"
        title="Budget warnings"
        data-budget-warnings
      >
        <template #description>
          <ul class="m-0 list-disc pl-4 text-meta">
            <li
              v-for="(warning, index) in view.warnings"
              :key="index"
              class="break-words"
            >
              {{ warning }}
            </li>
          </ul>
        </template>
      </UAlert>
    </template>
  </div>
</template>
