<script setup lang="ts">
// Provisional live stage presentation built on the vendor UChatMessage shell
// with the same left-aligned row/header structure as committed rows (avatar,
// speaker, badges, status text, Info + overflow). Party-group sections render
// per speaker; the live-only reasoning lane uses UChatReasoning (always
// precollapsed, user toggle wins, plain text, no internal scroll via the theme
// override) and disappears with the stage.
import { computed, onBeforeUnmount } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UChatMessage from '@nuxt/ui/components/ChatMessage.vue';
import UChatReasoning from '@nuxt/ui/components/ChatReasoning.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue';
import UPopover from '@nuxt/ui/components/Popover.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import { useDisposed } from '@/composables/use-disposed';
import { copyToClipboard } from '@/components/context/context-helpers';
import { icons } from '@/design/icons';
import { useChatRowUiStore, useChatStore } from '@/stores';
import type { LiveStageVM } from '@/stores';
import {
  EMPTY_MESSAGE_PARTS,
  splitBadges,
  stageBadges,
  stageDisplayName,
} from './helpers';
import ChatProse from './ChatProse.vue';
import { injectViewAvatars } from '@/composables/view-avatars';
import { injectViewExpressions } from '@/composables/view-expressions';
import { injectViewMacros } from '@/composables/view-macros';
import EntityAvatar from '@/components/media/EntityAvatar.vue';
import ExpressionPortrait from './ExpressionPortrait.vue';
import { speakerIdOf } from '@/shared/expressions';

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

function memberIdOf(name: string | undefined): string {
  return Object.keys(memberNames.value).find((id) => memberNames.value[id] === name) ?? '';
}

const names = injectViewMacros();
const displayName = computed(() => stageDisplayName(props.stage, memberNames.value, names.value));

const expressions = injectViewExpressions();
/** Who writes this, as a committed row would say it; null for several at once. */
const speaking = computed(() =>
  props.stage.kind === 'party_group'
    ? null
    : {
        role: props.stage.role === 'user' ? 'user' : 'assistant',
        origin: props.stage.memberId ? 'party' : props.stage.origin,
        member_id: props.stage.memberId ?? '',
      },
);
// The speaker's last picture holds the place while the new reply streams.
const feeling = computed(() => {
  const member = speaking.value && speakerIdOf(speaking.value);
  return member === null ? null : (expressions.value?.speaker(member) ?? null);
});
const avatars = injectViewAvatars();
const avatar = computed(() => (feeling.value?.src || !speaking.value ? null : (avatars.value?.row(speaking.value) ?? null)));
const active = computed(
  () => props.stage.state === 'start' || props.stage.state === 'streaming',
);
const isError = computed(() => props.stage.state === 'error' || Boolean(props.stage.error));
const badges = computed(() => stageBadges(props.stage));
const badgeParts = computed(() => splitBadges(badges.value));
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
  const feedback = (await copyToClipboard(value)) ? `${label} copied` : 'Copy failed';
  if (guard.disposed) return;
  rowUi.setStageCopyFeedback(chatId.value, props.stage.id, props.turnKey, feedback);
}

// --- Header controls (same Info + overflow pattern as committed rows) --------

const POPOVER_MARKERS = ['stage-badges', 'stage-details', 'stage-actions'] as const;

function setStagePopover(marker: string, open: boolean): void {
  const key = props.turnKey;
  if (!key) return;
  rowUi.setTurnPopover(chatId.value, key, marker, open);
}

function onBadgesOpen(open: boolean): void {
  setStagePopover('stage-badges', open);
}

function onDetailsOpen(open: boolean): void {
  setStagePopover('stage-details', open);
}

function onActionsOpen(open: boolean): void {
  setStagePopover('stage-actions', open);
}

const overflowItems = computed<DropdownMenuItem[]>(() => {
  const items: DropdownMenuItem[] = [
    {
      label: 'Copy stage id',
      icon: icons.copy,
      onSelect: () => void copyValue(props.stage.id, 'Stage id'),
    },
  ];
  if (props.stage.code) {
    items.unshift({
      label: 'Copy code',
      icon: icons.copy,
      onSelect: () => void copyValue(props.stage.code ?? '', 'Code'),
    });
  }
  return items;
});

onBeforeUnmount(() => {
  for (const marker of POPOVER_MARKERS) setStagePopover(marker, false);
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
    class="live-row"
    :data-stage-id="props.stage.id"
    :aria-busy="active ? 'true' : 'false'"
    :aria-label="`Live stage from ${displayName}`"
    :ui="{ header: 'mb-0.5 items-start gap-2', container: 'gap-2 pb-0', body: 'min-w-0 flex-1', content: 'space-y-1' }"
  >
    <template #header>
      <EntityAvatar v-if="avatar !== null" :src="avatar" :name="displayName" openable class="size-10" />
      <div class="flex min-w-0 flex-1 flex-wrap items-center gap-x-2" :class="avatar === null ? 'min-h-7' : 'min-h-10'">
        <span class="text-control font-semibold text-highlighted">{{ displayName }}</span>
        <UBadge
          v-for="badge in badgeParts.visible"
          :key="badge.label"
          :label="badge.label"
          :color="badge.severity"
          variant="subtle"
          size="sm"
        />
        <UPopover v-if="badgeParts.hidden.length > 0" @update:open="onBadgesOpen">
          <UButton
            :label="`+${badgeParts.hidden.length}`"
            size="xs"
            color="neutral"
            variant="ghost"
            class="touch-target touch-square"
            data-focus-field="stage-badges"
            :aria-label="`Show ${badgeParts.hidden.length} more badges`"
          />
          <template #content>
            <div class="flex flex-col gap-2 p-2" aria-label="More badges">
              <UBadge
                v-for="badge in badgeParts.hidden"
                :key="badge.label"
                :label="badge.label"
                :color="badge.severity"
                variant="subtle"
                size="sm"
              />
            </div>
          </template>
        </UPopover>
        <span class="text-meta text-muted">
          <template v-if="isError">failed &middot; not saved</template>
          <template v-else-if="active">streaming &middot; not saved yet</template>
          <template v-else>not saved yet</template>
        </span>
      </div>
      <div class="ml-auto flex shrink-0 items-center gap-1 text-muted max-md:gap-3" :class="avatar === null ? '' : 'min-h-10'">
        <UPopover @update:open="onDetailsOpen">
          <UButton
            :icon="icons.info"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            class="hit-target size-7 justify-center"
            aria-label="Stage details"
            title="Stage details"
            data-focus-field="stage-details"
          />
          <template #content>
            <div class="flex max-w-xs flex-col gap-1 p-3 text-meta text-muted">
              <span>
                Stage id: <code class="font-mono text-highlighted">{{ props.stage.id }}</code>
              </span>
              <span>
                Job id: <code class="font-mono text-highlighted">{{ props.stage.jobId }}</code>
              </span>
              <span>
                State {{ props.stage.state }}<template v-if="props.stage.phase"> &middot; {{ props.stage.phase }}</template>
              </span>
              <span v-if="props.stage.origin">Origin {{ props.stage.origin }}</span>
            </div>
          </template>
        </UPopover>
        <UDropdownMenu :items="overflowItems" @update:open="onActionsOpen">
          <UButton
            :icon="icons.ellipsis"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            class="hit-target size-7 justify-center"
            aria-label="More stage actions"
            title="More stage actions"
            data-focus-field="stage-overflow"
          />
        </UDropdownMenu>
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
          <ChatProse
            :text="section.text"
            target="shown_party_reply"
            :member-id="memberIdOf(section.character)"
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
        <div v-else-if="showSingleText" class="flex min-w-0 gap-3">
          <ExpressionPortrait
            v-if="feeling?.src"
            :src="feeling.src"
            :name="feeling.name"
            :speaker="displayName"
          />
          <ChatProse
            class="flex-1"
            :text="props.stage.text"
            :target="props.stage.memberId ? 'shown_party_reply' : 'shown_reply'"
            :member-id="props.stage.memberId ?? ''"
            :streaming="active"
          />
        </div>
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
