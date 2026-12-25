<script setup lang="ts">
// Context panel usage section: this chat's totals, breakdowns and calls, or a
// comparison across chats. Provider-reported numbers are labelled apart from
// local estimates.
import { computed, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import { downloadBlob } from '@/components/library/editors/download';
import { icons } from '@/design/icons';
import { useChatStore } from '@/stores';
import { useUsageStore } from '@/stores/usage';
import UsageCallList from './UsageCallList.vue';
import { cacheHitRate, callsCsv, formatCount, formatUsd, mediaParts, purposeLabel, totalsStats } from './usage-helpers';
import type { UsageTotals } from '@/contracts/wire.generated';

const props = defineProps<{ chatId: string }>();

const chat = useChatStore();
const usage = useUsageStore();
const comparing = ref(false);
const shown = ref(20);
const showOther = ref(false);
const otherShown = ref(20);

const overview = computed(() => usage.overviews[props.chatId] ?? null);
const stats = computed(() => (overview.value ? totalsStats(overview.value.totals) : []));
const groups = computed(() => [
  { title: 'By purpose', rows: overview.value?.by_purpose ?? [], label: purposeLabel },
  { title: 'By model', rows: overview.value?.by_model ?? [], label: (key: string) => key },
]);

function line(totals: UsageTotals): string {
  const cost =
    totals.cost_calls > 0
      ? formatUsd(totals.cost_usd)
      : totals.priced_calls > 0
        ? `~${formatUsd(totals.est_cost_usd)}`
        : 'no price';
  const media = mediaParts(totals);
  // Totals of picture and speech calls only have no token figures to show.
  const tokens =
    media.length === 0 || totals.prompt_tokens > 0 || totals.completion_tokens > 0
      ? [
          `${formatCount(totals.prompt_tokens)} in`,
          `${formatCount(totals.completion_tokens)} out`,
          `${cacheHitRate(totals.cache_read_tokens, totals.cache_prompt_tokens)} cached`,
        ]
      : [];
  return [`${formatCount(totals.calls)} calls`, ...media, ...tokens, cost].join(' · ');
}

function refresh(): void {
  void usage.loadChat(props.chatId);
  if (comparing.value) void usage.loadSummary();
  if (comparing.value && showOther.value) void usage.loadOther();
}

watch(showOther, (on) => {
  if (on) void usage.loadOther();
});

function exportCsv(): void {
  const blob = new Blob([callsCsv(overview.value?.calls ?? [])], { type: 'text/csv' });
  downloadBlob(blob, `usage-${props.chatId}.csv`);
}

// The chat store reloads its context preview whenever committed chat data
// changes, which is when new calls have usually been recorded.
watch([() => props.chatId, () => chat.contextPreview], () => void usage.loadChat(props.chatId), {
  immediate: true,
});
watch(comparing, (on) => {
  if (on) void usage.loadSummary();
});
</script>

<template>
  <section data-usage class="flex min-w-0 flex-col gap-2" aria-label="Model usage">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h3 class="m-0 text-compact font-semibold text-highlighted">Model usage</h3>
      <div class="flex flex-wrap gap-1">
        <UButton
          :label="comparing ? 'This chat' : 'Compare chats'"
          size="xs"
          color="neutral"
          variant="ghost"
          data-usage-compare
          @click="comparing = !comparing"
        />
        <UButton
          :icon="icons.refreshCw"
          label="Refresh"
          size="xs"
          color="neutral"
          variant="outline"
          :loading="usage.loading"
          data-usage-refresh
          @click="refresh"
        />
      </div>
    </div>

    <UAlert v-if="usage.error" color="error" variant="subtle" :title="usage.error.message" role="alert" />

    <template v-if="comparing">
      <template v-if="usage.summary">
        <p class="m-0 text-meta text-toned">All chats: {{ line(usage.summary.totals) }}</p>
        <ul class="m-0 flex list-none flex-col gap-1 p-0">
          <li v-for="entry in usage.summary.chats" :key="entry.chat_id" class="min-w-0 rounded-md border border-default p-2 text-meta">
            <strong class="block break-words text-highlighted">{{ entry.name }}</strong>
            <span class="text-toned">{{ line(entry.totals) }}</span>
          </li>
        </ul>
        <div v-if="usage.summary.other.calls > 0" class="flex min-w-0 flex-col gap-1" data-usage-other>
          <div class="flex flex-wrap items-center gap-2">
            <p class="m-0 min-w-0 text-meta text-toned">
              <strong class="text-highlighted">Outside chats</strong> (library cards, manual compression):
              {{ line(usage.summary.other) }}
            </p>
            <UButton
              :label="showOther ? 'Hide calls' : 'Show calls'"
              size="xs"
              color="neutral"
              variant="ghost"
              data-usage-other-toggle
              @click="showOther = !showOther"
            />
          </div>
          <template v-if="showOther && usage.other">
            <UsageCallList :chat-id="null" :calls="usage.other.calls.slice(0, otherShown)" />
            <UButton
              v-if="usage.other.calls.length > otherShown"
              label="Show more"
              size="xs"
              color="neutral"
              variant="ghost"
              class="self-start"
              @click="otherShown += 20"
            />
          </template>
        </div>
      </template>
    </template>

    <p v-else-if="overview && overview.totals.calls === 0" class="m-0 text-meta text-muted" data-usage-empty>
      No model calls recorded for this chat yet.
    </p>

    <template v-else-if="overview">
      <dl class="m-0 grid grid-cols-[repeat(auto-fit,minmax(8rem,1fr))] gap-2" data-usage-totals>
        <div v-for="stat in stats" :key="stat.key" class="min-w-0 rounded-md border border-default p-2" :data-usage-stat="stat.key">
          <dt class="text-meta text-muted">{{ stat.label }}</dt>
          <dd class="m-0 break-words font-semibold text-highlighted">{{ stat.value }}</dd>
          <dd v-if="stat.hint" class="m-0 break-words text-meta text-muted">{{ stat.hint }}</dd>
        </div>
      </dl>

      <template v-for="group in groups" :key="group.title">
        <div v-if="group.rows.length > 1" class="flex min-w-0 flex-col gap-0.5">
          <h4 class="m-0 text-meta font-semibold uppercase tracking-wide text-muted">{{ group.title }}</h4>
          <p v-for="row in group.rows" :key="row.key" class="m-0 break-words text-meta text-toned">
            <strong class="text-default">{{ group.label(row.key) }}</strong>: {{ line(row.totals) }}
          </p>
        </div>
      </template>

      <div class="flex flex-wrap items-center justify-between gap-2">
        <h4 class="m-0 text-meta font-semibold uppercase tracking-wide text-muted">Calls</h4>
        <UButton label="Export CSV" size="xs" color="neutral" variant="outline" data-usage-export @click="exportCsv" />
      </div>
      <UsageCallList :chat-id="chatId" :calls="overview.calls.slice(0, shown)" />
      <UButton
        v-if="overview.calls.length > shown"
        label="Show more"
        size="xs"
        color="neutral"
        variant="ghost"
        class="self-start"
        @click="shown += 20"
      />
    </template>
  </section>
</template>
