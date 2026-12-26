<script setup lang="ts">
// How often a chat's prompt was built again instead of only added to, what each
// kind of turn costs in time, and why it was rebuilt.
import { computed } from 'vue';
import type { PromptBuilds } from '@/contracts/wire.generated';
import { buildKinds, buildsLine, formatCount, rebuildReason } from './usage-helpers';

const props = defineProps<{ builds: PromptBuilds }>();

const kinds = computed(() => buildKinds(props.builds));
</script>

<template>
  <div data-prompt-builds class="flex min-w-0 flex-col gap-1">
    <h4 class="m-0 text-meta font-semibold uppercase tracking-wide text-muted">Prompt rebuilds</h4>
    <p v-if="props.builds.turns === 0" class="m-0 text-meta text-muted" data-prompt-builds-empty>
      Counting starts with your next message.
    </p>
    <template v-else>
      <p class="m-0 text-meta text-toned" data-prompt-builds-line>{{ buildsLine(props.builds) }}</p>
      <dl class="m-0 grid grid-cols-[repeat(auto-fit,minmax(8rem,1fr))] gap-2">
        <div
          v-for="kind in kinds"
          :key="kind.key"
          class="min-w-0 rounded-md border border-default p-2"
          :data-prompt-builds-kind="kind.key"
        >
          <dt class="text-meta text-muted">{{ kind.label }}</dt>
          <dd v-if="kind.firstWords" class="m-0 font-semibold text-highlighted">
            {{ kind.firstWords }} to first words
          </dd>
          <dd class="m-0 text-meta text-muted">prompt built in {{ kind.build }}</dd>
        </div>
      </dl>
      <p v-if="props.builds.reasons.length > 0" class="m-0 text-meta text-muted">Why it was rebuilt:</p>
      <p
        v-for="entry in props.builds.reasons"
        :key="entry.reason"
        class="m-0 break-words text-meta text-toned"
        data-prompt-builds-reason
      >
        <strong class="text-default">{{ rebuildReason(entry.reason) }}</strong>: {{ formatCount(entry.count) }}
      </p>
    </template>
  </div>
</template>
