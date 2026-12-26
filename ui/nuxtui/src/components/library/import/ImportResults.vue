<script setup lang="ts">
// Shared import result summary (bundle/archive import, templates import,
// SillyTavern import): per-action tally counts, per-item results with inline
// errors, unresolved item strings, and warnings. Nothing is dropped silently.
import { computed } from 'vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import NoticeList from '@/components/container/NoticeList.vue';
import type { CatalogResult, Tally } from '@/contracts/wire.generated';
import {
  catalogActionColor,
  catalogActionLabel,
  catalogResultHasError,
  tallyEntries,
} from './import-helpers';

const props = withDefaults(
  defineProps<{
    /** Hook namespace: `data-<prefix>-*` (`import`, `templates`, `st`). */
    prefix?: string;
    tally: Tally;
    results?: CatalogResult[];
    unresolved?: string[];
    warnings?: string[];
  }>(),
  {
    prefix: 'import',
    results: () => [],
    unresolved: () => [],
    warnings: () => [],
  },
);

const tallyList = computed(() => tallyEntries(props.tally));

function hook(name: string): Record<string, string> {
  return { [`data-${props.prefix}-${name}`]: '' };
}

function hookValue(name: string, value: string | number): Record<string, string> {
  return { [`data-${props.prefix}-${name}`]: String(value) };
}

function resultAttrs(result: CatalogResult): Record<string, string> {
  const prefix = props.prefix;
  const attrs: Record<string, string> = {
    [`data-${prefix}-result`]: String(result.index),
    [`data-${prefix}-result-index`]: String(result.index),
    [`data-${prefix}-result-action`]: result.action,
    [`data-${prefix}-result-name`]: result.name,
  };
  if (result.id) attrs[`data-${prefix}-result-id`] = result.id;
  if (catalogResultHasError(result)) {
    attrs[`data-${prefix}-result-error`] = result.error ?? '';
  }
  return attrs;
}
</script>

<template>
  <section class="flex min-w-0 flex-col gap-3">
    <div v-bind="hook('tally')" class="flex flex-wrap items-center gap-2" aria-label="Import tally">
      <span class="text-sm font-semibold text-highlighted">Tally</span>
      <UBadge
        v-for="entry in tallyList"
        :key="entry.key"
        v-bind="hookValue(`tally-${entry.key}`, entry.count)"
        :label="`${entry.label}: ${entry.count}`"
        color="neutral"
        variant="subtle"
        size="sm"
      >
      </UBadge>
    </div>

    <div v-if="results.length > 0" v-bind="hook('results')" class="flex min-w-0 flex-col gap-1">
      <h3 class="text-sm font-semibold text-highlighted">Results</h3>
      <ul class="flex min-w-0 flex-col gap-1">
        <UCard
          as="li"
          v-for="result in results"
          :key="`${result.index}-${result.name}`"
          v-bind="resultAttrs(result)"
          class="min-w-0 text-xs"
          :ui="{ body: 'flex min-w-0 flex-wrap items-center gap-2 p-2 sm:p-2' }"
        >
          <span class="font-mono text-muted">#{{ result.index }}</span>
          <UBadge
            :label="catalogActionLabel(result.action)"
            :color="catalogActionColor(result.action)"
            variant="subtle"
            size="sm"
          />
          <span class="min-w-0 line-clamp-2 wrap-anywhere font-medium text-highlighted">{{ result.name }}</span>
          <span v-if="result.id" class="min-w-0 line-clamp-2 wrap-anywhere font-mono text-muted">{{ result.id }}</span>
          <span v-if="catalogResultHasError(result)" class="min-w-0 text-error" role="alert">
            {{ result.error }}
          </span>
        </UCard>
      </ul>
    </div>

    <NoticeList
      v-bind="hook('unresolved')"
      title="Not found in this profile"
      :items="unresolved"
      :item-hook="`data-${prefix}-unresolved-item`"
    />

    <NoticeList
      v-bind="hook('warnings')"
      title="Warnings"
      :items="warnings"
      :item-hook="`data-${prefix}-warning`"
    />
  </section>
</template>
