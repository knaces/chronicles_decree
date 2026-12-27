<script setup lang="ts">
// Recorded model calls, newest first: a one-line summary each; opening a call
// shows every recorded field, the provider's usage object as received, and the
// request that was actually sent.
import { ref } from 'vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCollapsible from '@nuxt/ui/components/Collapsible.vue';
import ReportButton from '@/components/overlays/ReportButton.vue';
import { formatTimestamp } from '@/components/chat/helpers';
import { icons } from '@/design/icons';
import { useUsageStore } from '@/stores/usage';
import type { UsageCall } from '@/contracts/wire.generated';
import { copyToClipboard, prettyJson } from './context-helpers';
import { callRows, callSummary, purposeLabel, sentMessages } from './usage-helpers';

const props = defineProps<{ chatId: string | null; calls: readonly UsageCall[] }>();

const usage = useUsageStore();
const open = ref<Record<string, boolean>>({});
const copied = ref<string | null>(null);

function toggle(id: string, value: boolean): void {
  open.value = { ...open.value, [id]: value };
  if (value && !usage.details[id]) void usage.loadCall(props.chatId, id);
}

async function copyRequest(id: string): Promise<void> {
  const ok = await copyToClipboard(prettyJson(usage.details[id]?.request));
  copied.value = ok ? id : null;
}
</script>

<template>
  <ul class="m-0 list-none p-0 grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] items-start gap-1" data-usage-calls>
    <li
      v-for="call in calls"
      :key="call.id"
      class="min-w-0 rounded-md border border-default p-2"
      :data-usage-call="call.id"
    >
      <UCollapsible :open="open[call.id] === true" @update:open="toggle(call.id, $event)">
        <button
          type="button"
          class="flex w-full min-w-0 cursor-pointer flex-col items-start gap-0.5 bg-transparent p-0 text-left"
          :aria-expanded="open[call.id] === true"
          data-usage-call-toggle
        >
          <span class="flex min-w-0 flex-wrap items-center gap-1 text-meta">
            <strong class="text-highlighted">{{ purposeLabel(call.purpose) }}</strong>
            <span class="text-muted">{{ formatTimestamp(call.created_at) }}</span>
            <UBadge v-if="call.status === 'error'" label="Failed" color="error" variant="subtle" size="sm" />
            <UBadge v-if="call.status === 'canceled'" label="Stopped" color="warning" variant="subtle" size="sm" />
          </span>
          <span class="min-w-0 break-words text-meta text-toned">{{ callSummary(call) }}</span>
        </button>
        <template #content>
          <div class="mt-2 flex min-w-0 flex-col gap-2">
            <dl class="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-meta">
              <template v-for="row in callRows(call)" :key="row.label">
                <dt class="text-muted">{{ row.label }}</dt>
                <dd class="m-0 break-all text-default">{{ row.value }}</dd>
              </template>
            </dl>
            <template v-if="usage.details[call.id]">
              <div v-if="usage.details[call.id]?.call.raw_usage" class="min-w-0">
                <h5 class="m-0 text-meta font-semibold text-muted">Provider usage as received</h5>
                <pre class="m-0 mt-1 whitespace-pre-wrap break-words rounded-md bg-muted p-2 font-mono text-meta text-toned" data-usage-raw>{{ prettyJson(usage.details[call.id]?.call.raw_usage) }}</pre>
              </div>
              <template v-if="usage.details[call.id]?.request">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <h5 class="m-0 text-meta font-semibold text-muted">
                    Sent messages ({{ sentMessages(usage.details[call.id]?.request).length }})
                  </h5>
                  <UButton
                    :icon="copied === call.id ? icons.check : icons.copy"
                    label="Copy request JSON"
                    size="xs"
                    color="neutral"
                    variant="outline"
                    @click="copyRequest(call.id)"
                  />
                </div>
                <div
                  v-for="(message, index) in sentMessages(usage.details[call.id]?.request)"
                  :key="index"
                  class="min-w-0 rounded-md border border-default p-2"
                  data-usage-message
                >
                  <div class="flex flex-wrap items-center gap-1">
                    <UBadge :label="message.role" color="secondary" variant="subtle" size="sm" />
                    <UBadge v-if="message.cached" label="cache breakpoint" color="info" variant="subtle" size="sm" />
                  </div>
                  <pre class="m-0 mt-1 whitespace-pre-wrap break-words font-mono text-meta text-toned">{{ message.text }}</pre>
                </div>
              </template>
              <p v-else class="m-0 text-meta text-muted">
                {{
                  usage.details[call.id]?.call.details_expired
                    ? 'The request and the error text are old and were deleted. Settings > Debug says how long they are kept.'
                    : 'The request is kept for recent calls only.'
                }}
              </p>
            </template>
            <ReportButton :target="{ chat_id: chatId ?? undefined, call_id: call.id }" variant="outline" class="self-start" />
          </div>
        </template>
      </UCollapsible>
    </li>
  </ul>
</template>
