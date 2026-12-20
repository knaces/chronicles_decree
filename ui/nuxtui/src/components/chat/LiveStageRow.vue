<script setup lang="ts">
// Provisional live stage presentation built on the vendor UChatMessage shell.
// Party-group sections render per speaker; the live-only reasoning lane uses
// UChatReasoning (always precollapsed, user toggle wins, plain text, no
// internal scroll via the theme override) and disappears with the stage.
import { computed, onBeforeUnmount } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UAvatar from '@nuxt/ui/components/Avatar.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UChatMessage from '@nuxt/ui/components/ChatMessage.vue';
import UChatReasoning from '@nuxt/ui/components/ChatReasoning.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import { useDisposed } from '@/composables/use-disposed';
import { icons } from '@/design/icons';
import { useChatRowUiStore, useChatStore } from '@/stores';
import type { LiveStageVM } from '@/stores';
import { EMPTY_MESSAGE_PARTS, initials, stageBadges, stageDisplayName } from './helpers';
import MarkdownProse from './MarkdownProse.vue';

const props = withDefaults(
  defineProps<{
    stage: LiveStageVM;
    turnKey?: string | null;
  }>(),
  { turnKey: null },
);

const chat = useChatStore();
const rowUi = useChatRowUiStore();
const guard = useDisposed();

const chatId = computed(() => chat.activeChatId ?? '');

const memberNames = computed<Record<string, string>>(() => {
  const out: Record<string, string> = {};
  for (const member of chat.party?.members ?? []) out[member.id] = member.name;
  return out;
});

const displayName = computed(() => stageDisplayName(props.stage, memberNames.value));
const active = computed(
  () => props.stage.state === 'start' || props.stage.state === 'streaming',
);
const isError = computed(() => props.stage.state === 'error' || Boolean(props.stage.error));
const badges = computed(() => stageBadges(props.stage));
// Explicit role mapping: only user stages use user presentation; party/
// universe/system/greeting stages map to assistant presentation. The vendor
// `:role` prop is presentation-only (`data-role`), never an ARIA role/anchor.
const stageRole = computed(() => (props.stage.role === 'user' ? 'user' : 'assistant'));
const sections = computed(() => props.stage.sections ?? []);
const showSingleText = computed(
  () =>
    !(props.stage.kind === 'party_group' && sections.value.length > 0) &&
    props.stage.text.length > 0,
);
const showPlaceholder = computed(
  () => active.value && props.stage.text.length === 0 && !isError.value,
);
const hasReasoning = computed(() => props.stage.reasoning.length > 0);

function sectionCaret(index: number, complete: boolean): boolean {
  if (!active.value) return false;
  if (!complete) return true;
  return index === sections.value.length - 1;
}

// --- Clipboard feedback for error code/id (store-owned timer) ----------------

const copyFeedback = computed(() => rowUi.stageCopyFeedback(chatId.value, props.stage.id));

async function copyValue(value: string, label: string): Promise<void> {
  let feedback: string;
  try {
    if (
      typeof navigator === 'undefined' ||
      !navigator.clipboard ||
      typeof navigator.clipboard.writeText !== 'function'
    ) {
      throw new Error('Clipboard unavailable');
    }
    await navigator.clipboard.writeText(value);
    feedback = `${label} copied`;
  } catch {
    feedback = 'Copy failed';
  }
  if (guard.disposed) return;
  rowUi.setStageCopyFeedback(chatId.value, props.stage.id, props.turnKey, feedback);
}

onBeforeUnmount(() => {
  rowUi.clearStageCopyFeedback(chatId.value, props.stage.id);
});
</script>

<template>
  <UChatMessage
    as="article"
    :id="props.stage.id"
    :role="stageRole"
    :parts="EMPTY_MESSAGE_PARTS"
    variant="naked"
    color="neutral"
    side="left"
    compact
    class="live-row border-b border-default py-2 last:border-b-0"
    :data-stage-id="props.stage.id"
    :aria-busy="active ? 'true' : 'false'"
    :aria-label="`Live stage from ${displayName}`"
    :ui="{ body: 'min-w-0 flex-1', content: 'space-y-1' }"
  >
    <template #leading>
      <UAvatar :text="initials(displayName)" :alt="displayName" size="sm" />
    </template>

    <template #header>
      <div class="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <span class="text-control font-semibold text-highlighted">{{ displayName }}</span>
        <UBadge
          v-for="badge in badges"
          :key="badge.label"
          :label="badge.label"
          :color="badge.severity"
          variant="subtle"
          size="sm"
        />
        <span class="text-meta text-muted">
          <template v-if="isError">failed &middot; not saved</template>
          <template v-else-if="active">streaming &middot; not saved yet</template>
          <template v-else>not saved yet</template>
        </span>
      </div>
    </template>

    <template #content>
      <!-- Reasoning lane: live-only, always precollapsed, plain text. -->
      <div
        v-if="hasReasoning"
        class="live-row__reasoning flex flex-col gap-1"
        :data-reasoning-state="active ? 'streaming' : 'idle'"
      >
        <UChatReasoning
          :text="props.stage.reasoning"
          :streaming="active"
          :auto-open="false"
          :default-open="false"
        />
      </div>

      <div
        v-if="props.stage.kind === 'party_group' && sections.length > 0"
        class="flex flex-col gap-2"
      >
        <div
          v-for="(section, index) in sections"
          :key="`${props.stage.id}:${index}`"
          class="flex flex-col gap-1 border-l border-default pl-2"
        >
          <span class="text-meta font-semibold text-highlighted">
            {{ section.character || displayName }}
          </span>
          <MarkdownProse
            :text="section.text"
            :streaming="sectionCaret(index, section.complete)"
          />
        </div>
      </div>

      <template v-else>
        <div
          v-if="showPlaceholder"
          class="flex flex-col gap-2 rounded-md border border-default p-2"
          aria-label="Waiting for text"
        >
          <USkeleton class="h-3.5 w-[92%]" />
          <USkeleton class="h-3.5 w-[70%]" />
          <span class="text-meta text-muted">
            {{ props.stage.state === 'start' ? 'Waiting to start...' : 'Generating...' }}
          </span>
        </div>
        <MarkdownProse v-else-if="showSingleText" :text="props.stage.text" :streaming="active" />
        <div
          v-else-if="active"
          class="flex flex-col gap-2 rounded-md border border-default p-2"
          aria-label="Waiting for text"
        >
          <USkeleton class="h-3.5 w-[92%]" />
          <USkeleton class="h-3.5 w-[70%]" />
        </div>
      </template>

      <UAlert
        v-if="isError"
        color="error"
        variant="subtle"
        :title="props.stage.error || 'This response stage failed.'"
        role="alert"
      >
        <template #description>
          <span v-if="props.stage.code">Code: {{ props.stage.code }}</span>
          <span v-if="props.stage.code" class="sr-only"> </span>
          <span class="sr-only">Stage {{ props.stage.id }}</span>
        </template>
        <template #actions>
          <UButton
            v-if="props.stage.code"
            :icon="icons.copy"
            label="Copy code"
            size="xs"
            color="neutral"
            variant="ghost"
            data-focus-field="copy-code"
            @click="copyValue(props.stage.code ?? '', 'Code')"
          />
          <UButton
            :icon="icons.copy"
            label="Copy stage id"
            size="xs"
            color="neutral"
            variant="ghost"
            data-focus-field="copy-stage-id"
            @click="copyValue(props.stage.id, 'Stage id')"
          />
          <span v-if="copyFeedback" role="status" aria-live="polite" class="text-meta text-muted">
            {{ copyFeedback }}
          </span>
        </template>
      </UAlert>
    </template>
  </UChatMessage>
</template>
