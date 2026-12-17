<script setup lang="ts">
import { computed } from 'vue';
import { Avatar, Badge, Skeleton } from 'openvue';
import type { LiveStageVM } from '@/stores';
import { useChatStore } from '@/stores';
import { renderMarkdown } from './markdown';
import {
  initials,
  splitBadges,
  stageBadges,
  stageDisplayName,
} from './chatHelpers';

const props = defineProps<{
  stage: LiveStageVM;
}>();

const chat = useChatStore();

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

const badges = computed(() => splitBadges(stageBadges(props.stage)));

const sections = computed(() => props.stage.sections ?? []);

const showSingleText = computed(
  () =>
    !(props.stage.kind === 'party_group' && sections.value.length > 0) &&
    props.stage.text.length > 0,
);

const showPlaceholder = computed(
  () => active.value && props.stage.text.length === 0 && !isError.value,
);

const html = computed(() => renderMarkdown(props.stage.text));

function sectionCaret(index: number, complete: boolean): boolean {
  if (!active.value) return false;
  if (!complete) return true;
  return index === sections.value.length - 1;
}
</script>

<template>
  <article
    class="live-row u-col u-gap-1"
    :data-stage-id="props.stage.id"
    :aria-busy="active ? 'true' : 'false'"
  >
    <div class="u-flex u-gap-2 live-row__header">
      <Avatar :label="initials(displayName)" shape="circle" class="live-row__avatar" />
      <div class="u-col u-gap-1 u-grow">
        <div class="u-flex u-gap-2 live-row__title">
          <span class="live-row__speaker">{{ displayName }}</span>
          <Badge
            v-for="badge in badges.visible"
            :key="badge.label"
            :value="badge.label"
            :severity="badge.severity"
            size="small"
          />
          <span class="u-muted live-row__provisional">streaming &middot; not saved yet</span>
        </div>
      </div>
    </div>

    <div v-if="props.stage.kind === 'party_group' && sections.length > 0" class="u-col u-gap-2">
      <div
        v-for="(section, index) in sections"
        :key="`${props.stage.id}:${index}`"
        class="live-row__section u-col u-gap-1"
      >
        <span class="live-row__section-speaker">{{ section.character || displayName }}</span>
        <div
          class="chat-md live-row__text"
          :class="{ 'stream-caret': sectionCaret(index, section.complete) }"
          v-html="renderMarkdown(section.text)"
        />
      </div>
    </div>

    <template v-else>
      <div v-if="showPlaceholder" class="live-row__pending u-col u-gap-2" aria-label="Waiting for text">
        <Skeleton width="92%" height="0.9rem" />
        <Skeleton width="70%" height="0.9rem" />
        <span class="u-muted live-row__pending-label">
          {{ props.stage.state === 'start' ? 'Waiting to start...' : 'Generating...' }}
        </span>
      </div>
      <div
        v-else-if="showSingleText"
        class="chat-md live-row__text"
        :class="{ 'stream-caret': active && props.stage.kind !== 'party_group' }"
        v-html="html"
      />
      <div v-else-if="active" class="live-row__pending u-col u-gap-2">
        <Skeleton width="92%" height="0.9rem" />
        <Skeleton width="70%" height="0.9rem" />
      </div>
    </template>

    <div v-if="isError" class="live-row__error" role="alert">
      {{ props.stage.error || 'This response stage failed.' }}
      <span v-if="props.stage.code" class="u-muted"> ({{ props.stage.code }})</span>
    </div>
  </article>
</template>

<style scoped>
.live-row {
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25));
  border-radius: 8px;
  background: var(--p-content-background, transparent);
}
.live-row__header {
  align-items: center;
}
.live-row__avatar {
  flex: none;
}
.live-row__title {
  align-items: center;
  flex-wrap: wrap;
}
.live-row__speaker {
  font-weight: 600;
}
.live-row__provisional {
  font-size: 0.72rem;
}
.live-row__pending {
  padding: 0.25rem 0;
}
.live-row__pending-label {
  font-size: 0.78rem;
}
.live-row__section {
  padding-left: 0.4rem;
  border-left: 2px solid var(--p-primary-color, rgba(59, 130, 246, 0.5));
}
.live-row__section-speaker {
  font-size: 0.8rem;
  font-weight: 600;
}
.live-row__error {
  padding: 0.4rem 0.5rem;
  border-radius: 4px;
  border: 1px solid var(--p-message-error-border-color, rgba(220, 38, 38, 0.4));
  background: var(--p-message-error-background, rgba(220, 38, 38, 0.08));
  color: var(--p-message-error-color, #991b1b);
  font-size: 0.85rem;
}
</style>
