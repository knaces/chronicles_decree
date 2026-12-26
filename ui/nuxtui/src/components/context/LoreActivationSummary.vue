<script setup lang="ts">
// Read-only lore activation summary shared by the context inspector and
// payload preview: used/budget badge, warnings, and the activation groups
// (baked/transient/appends/deferred/dropped) that hold entries.
import { computed } from 'vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UProgress from '@nuxt/ui/components/Progress.vue';
import NoticeList from '@/components/container/NoticeList.vue';
import { loreActivationView } from './context-helpers';
import type { PromptLoreActivation } from '@/contracts/wire.generated';

const props = defineProps<{ activation?: PromptLoreActivation | null }>();

const view = computed(() => loreActivationView(props.activation ?? null));
const groups = computed(() => view.value?.groups.filter((group) => group.items.length > 0) ?? []);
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
      <NoticeList title="Lore warnings" :items="view.warnings" data-lore-warnings />
      <p v-if="!view.hasItems" class="m-0 text-meta text-muted" data-lore-none>No lore entry is in this prompt.</p>
      <div v-else class="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,14rem),1fr))] items-start gap-2">
        <div
          v-for="group in groups"
          :key="group.key"
          class="flex min-w-0 flex-col gap-1 rounded-md border border-default p-2"
          :data-lore-group="group.key"
        >
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-meta font-semibold text-muted">{{ group.label }}</span>
            <UBadge :label="String(group.items.length)" color="secondary" variant="subtle" size="sm" />
          </div>
          <div class="flex min-w-0 flex-wrap items-center gap-1">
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
        </div>
      </div>
    </template>
  </div>
</template>
