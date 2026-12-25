<script setup lang="ts">
// Read-only lore activation summary shared by the context inspector and
// payload preview: used/budget badge, warnings, and the five activation groups
// (baked/transient/appends/deferred/dropped) with empty -> "None.".
import { computed } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UProgress from '@nuxt/ui/components/Progress.vue';
import { loreActivationView } from './context-helpers';
import type { PromptLoreActivation } from '@/contracts/wire.generated';

const props = defineProps<{ activation?: PromptLoreActivation | null }>();

const view = computed(() => loreActivationView(props.activation ?? null));
</script>

<template>
  <div data-lore-activation class="flex min-w-0 flex-col gap-2">
    <p v-if="!view" class="m-0 text-meta text-muted" data-lore-empty>
      No lore activation data.
    </p>
    <template v-else>
      <div class="flex flex-wrap items-center gap-2">
        <UBadge :label="view.usage" color="info" variant="subtle" size="sm" data-lore-usage />
      </div>
      <UProgress
        v-if="view.budget > 0 && view.used >= 0"
        data-lore-budget-progress
        :model-value="Math.min(view.used, view.budget)"
        :max="view.budget"
        :color="view.used > view.budget ? 'warning' : 'info'"
        :get-value-text="() => view?.usage ?? ''"
        size="sm"
      />
      <UAlert
        v-if="view.warnings.length > 0"
        color="warning"
        variant="subtle"
        title="Lore warnings"
        data-lore-warnings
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
      <div class="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,14rem),1fr))] items-start gap-2">
        <div
          v-for="group in view.groups"
          :key="group.key"
          class="flex min-w-0 flex-col gap-1 rounded-md border border-default p-2"
          :data-lore-group="group.key"
        >
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-meta font-semibold text-muted">{{ group.label }}</span>
            <UBadge :label="String(group.items.length)" color="secondary" variant="subtle" size="sm" />
          </div>
          <div v-if="group.items.length > 0" class="flex min-w-0 flex-wrap items-center gap-1">
            <UBadge
              v-for="(item, index) in group.items"
              :key="`${group.key}:${index}:${item}`"
              :label="item"
              color="secondary"
              variant="subtle"
              size="sm"
              class="max-w-full break-all"
            />
          </div>
          <p
            v-else
            class="m-0 text-meta text-muted"
            :data-lore-group-empty="group.key"
          >
            None.
          </p>
        </div>
      </div>
    </template>
  </div>
</template>
