<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { Button, Message, Skeleton, Tag, useToast } from 'openvue';
import { useChatStore } from '@/stores';
import type { Row, TurnVM } from '@/stores';
import type { SurfaceContext } from '@/surfaces';
import ImageCard from '../media/ImageCard.vue';
import { imagesForTurnIds, variantGroupFor } from '../media/media-helpers';
import { copyText, formatTimestamp, truncateText } from './surface-utils';
import { useSurfaceChat } from './useSurfaceChat';

// Turn/row metadata detail surface: rows in the turn with ids, positions,
// parents, roles, origins, phases, timestamps, badges, compression/summary/
// job ids, anchored images, live stages, and open-in-chat link.

const props = defineProps<{ context?: SurfaceContext }>();

const router = useRouter();
const chat = useChatStore();
const toast = useToast();
const { resolvedChatId, activeMatches, ensureChat } = useSurfaceChat(props.context);

onMounted(() => {
  void ensureChat();
});

const rawTurn = computed<unknown>(() => props.context?.turn);
const requestedLabel = computed(() => {
  const value = rawTurn.value;
  if (value === undefined || value === null || value === '') return null;
  return String(value);
});

const turn = computed<TurnVM | null>(() => {
  const requested = rawTurn.value;
  if (requested === undefined || requested === null || requested === '') return chat.currentTurn;
  if (typeof requested === 'number' && Number.isFinite(requested)) {
    return chat.turns.find((entry) => entry.turnOrdinal === requested) ?? null;
  }
  const text = String(requested);
  if (/^\d+$/.test(text)) {
    const ordinal = Number(text);
    const byOrdinal = chat.turns.find((entry) => entry.turnOrdinal === ordinal);
    if (byOrdinal) return byOrdinal;
  }
  return (
    chat.turns.find(
      (entry) =>
        entry.key === text ||
        entry.boundary?.id === text ||
        entry.rows.some((row) => row.id === text),
    ) ?? null
  );
});

const turnRows = computed<Row[]>(() => {
  const current = turn.value;
  if (!current) return [];
  const list = [...current.rows];
  if (current.boundary && !list.some((row) => row.id === current.boundary?.id)) {
    list.push(current.boundary);
  }
  return list.sort((a, b) => a.position - b.position);
});

const rowIds = computed(() => new Set(turnRows.value.map((row) => row.id)));
const anchoredImages = computed(() => imagesForTurnIds(chat.images, rowIds.value));

const missingRequested = computed(
  () =>
    requestedLabel.value !== null &&
    turn.value === null &&
    !chat.loading &&
    activeMatches.value,
);

async function copyValue(value: string, label: string): Promise<void> {
  if (!value) return;
  const ok = await copyText(value);
  toast.add({
    severity: ok ? 'success' : 'error',
    summary: ok ? `${label} copied` : 'Copy failed',
    detail: value,
    life: 1800,
    group: 'turn',
  });
}

function openInChat(): void {
  const current = turn.value;
  const chatId = resolvedChatId.value;
  if (!current || !chatId) return;
  const query: Record<string, string> = { turn: String(current.turnOrdinal) };
  if (current.boundary) query.row = current.boundary.id;
  void router.push({ path: `/chat/${encodeURIComponent(chatId)}`, query });
}

function rowPhase(row: Row): string | null {
  const phase = row.meta?.phase;
  return typeof phase === 'string' && phase.length > 0 ? phase : null;
}

function rowJobId(row: Row): string | null {
  const jobId = row.meta?.job_id;
  return typeof jobId === 'string' && jobId.length > 0 ? jobId : null;
}

function livePreview(text: string): string {
  return truncateText(text, 160);
}

function turnBoundaryId(current: TurnVM | null): string {
  return current?.boundary?.id ?? '';
}

function stageTextLength(text: string): number {
  return text.length;
}
</script>

<template>
  <section class="turn-detail u-col u-gap-3 u-grow u-scroll-y" style="padding: 0.55rem" aria-label="Turn detail">
    <header class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap; justify-content: space-between">
      <div class="u-flex u-gap-2" style="align-items: center; min-width: 0">
        <strong class="u-truncate">Turn detail</strong>
        <span v-if="resolvedChatId" class="u-muted" style="font-size: 0.78rem">
          chat {{ resolvedChatId }}
        </span>
        <span v-if="requestedLabel !== null" class="u-muted" style="font-size: 0.78rem">
          ref {{ requestedLabel }}
        </span>
      </div>
      <Button
        label="Open in chat"
        size="small"
        text
        :disabled="!turn || !resolvedChatId"
        @click="openInChat"
      />
    </header>

    <Message v-if="!resolvedChatId" severity="info" :closable="false">
      Open a chat to inspect turn metadata.
    </Message>

    <template v-else>
      <Message v-if="!activeMatches" severity="info" :closable="false">
        This view is pinned to chat {{ resolvedChatId }}, which is not the active chat in this
        window. Open that chat to load its rows.
      </Message>

      <div v-if="(chat.loading || !turn) && !missingRequested && chat.loading" class="u-col u-gap-2">
        <Skeleton width="100%" height="2rem" />
        <Skeleton width="100%" height="4rem" />
        <Skeleton width="100%" height="4rem" />
      </div>

      <Message v-else-if="missingRequested" severity="warn" :closable="false">
        Requested turn {{ requestedLabel }} is not in the loaded history window.
        <div style="margin-top: 0.35rem">
          <Button label="Open chat" size="small" text @click="openInChat" />
        </div>
      </Message>

      <Message v-else-if="!turn" severity="info" :closable="false">
        No turn selected. Pass a turn reference in the surface context or open a chat with turns.
      </Message>

      <template v-else>
        <div class="turn-meta u-col u-gap-1">
          <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
            <strong style="font-size: 0.88rem">Turn {{ turn.turnOrdinal }}</strong>
            <Tag
              :value="turn.isTail ? 'Tail turn' : 'Sealed turn'"
              :severity="turn.isTail ? 'info' : 'secondary'"
            />
            <Tag v-if="turn.orphan" value="Ungrouped" severity="warn" />
            <Tag
              :value="`${turnRows.length} rows`"
              severity="secondary"
            />
            <Tag v-if="turn.hasLive" value="Live" severity="info" />
          </div>
          <span class="u-muted" style="font-size: 0.74rem">
            key {{ turn.key }} - boundary {{ turn.boundary?.id ?? 'none' }}
          </span>
          <div class="u-flex u-gap-1" style="flex-wrap: wrap">
            <Button
              label="Copy turn key"
              size="small"
              text
              :aria-label="`Copy turn key ${turn.key}`"
              @click="copyValue(turn.key, 'Turn key')"
            />
            <Button
              v-if="turn.boundary"
              label="Copy boundary id"
              size="small"
              text
              :aria-label="`Copy boundary id ${turnBoundaryId(turn)}`"
              @click="copyValue(turnBoundaryId(turn), 'Boundary id')"
            />
          </div>
        </div>

        <section class="u-col u-gap-2" aria-label="Rows in turn">
          <h3 class="turn-heading">Rows ({{ turnRows.length }})</h3>
          <article v-for="row in turnRows" :key="row.id" class="turn-row u-col u-gap-1">
            <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
              <strong class="u-truncate" style="font-size: 0.82rem">{{ row.author }}</strong>
              <Tag :value="row.role" severity="secondary" />
              <Tag v-if="row.origin" :value="row.origin" severity="info" />
              <Tag v-if="rowPhase(row)" :value="rowPhase(row) ?? ''" severity="secondary" />
              <Button
                label="Copy id"
                size="small"
                text
                :aria-label="`Copy row id ${row.id}`"
                @click="copyValue(row.id, 'Row id')"
              />
            </div>
            <dl class="turn-row-meta">
              <dt>Row id</dt>
              <dd>{{ row.id }}</dd>
              <dt>Position</dt>
              <dd>{{ row.position }}</dd>
              <dt>Parent</dt>
              <dd>{{ row.parent || 'none' }}</dd>
              <dt>Turn ordinal</dt>
              <dd>{{ row.turn_ordinal }}</dd>
              <dt v-if="row.member_id">Member</dt>
              <dd v-if="row.member_id">{{ row.member_id }}</dd>
              <dt v-if="rowPhase(row)">Phase</dt>
              <dd v-if="rowPhase(row)">{{ rowPhase(row) }}</dd>
              <dt v-if="rowJobId(row)">Job id</dt>
              <dd v-if="rowJobId(row)">{{ rowJobId(row) }}</dd>
              <dt>Revision</dt>
              <dd>{{ row.revision }}</dd>
              <dt>Created</dt>
              <dd>{{ formatTimestamp(row.created_at) }}</dd>
              <dt>Updated</dt>
              <dd>{{ formatTimestamp(row.updated_at) }}</dd>
            </dl>
            <div class="u-col" style="gap: 0.1rem">
              <span class="turn-sublabel">Text ({{ stageTextLength(row.text) }} chars)</span>
              <pre class="turn-pre">{{ row.text }}</pre>
            </div>
          </article>
        </section>

        <section v-if="turn.liveStages.length > 0" class="u-col u-gap-2" aria-label="Live stages">
          <h3 class="turn-heading">Live stages ({{ turn.liveStages.length }})</h3>
          <article
            v-for="stage in turn.liveStages"
            :key="stage.id"
            class="turn-row u-col u-gap-1"
          >
            <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
              <strong style="font-size: 0.82rem">{{ stage.id }}</strong>
              <Tag :value="stage.kind ?? 'stage'" severity="secondary" />
              <Tag :value="stage.state" severity="info" />
              <Tag v-if="stage.memberId" :value="stage.memberId" severity="secondary" />
            </div>
            <span class="u-muted" style="font-size: 0.74rem">
              job {{ stage.jobId }} - position {{ stage.position ?? 'unset' }} -
              {{ stageTextLength(stage.text) }} chars
            </span>
            <div v-if="stage.error" class="turn-row-error" role="alert">
              {{ stage.error }}<template v-if="stage.code"> ({{ stage.code }})</template>
            </div>
            <pre v-if="stage.text" class="turn-pre">{{ livePreview(stage.text) }}</pre>
          </article>
        </section>

        <section v-if="anchoredImages.length > 0" class="u-col u-gap-2" aria-label="Anchored images">
          <h3 class="turn-heading">Anchored images ({{ anchoredImages.length }})</h3>
          <div class="turn-images">
            <ImageCard
              v-for="image in anchoredImages"
              :key="image.id"
              :image="image"
              :chat-id="resolvedChatId"
              :group="variantGroupFor(image, anchoredImages)"
            />
          </div>
        </section>
        <p v-else class="u-muted" style="font-size: 0.76rem; margin: 0">
          No images are anchored to this turn.
        </p>
      </template>
    </template>
  </section>
</template>

<style scoped>
.turn-detail {
  min-width: 0;
  min-height: 0;
}
.turn-heading {
  margin: 0;
  font-size: 0.76rem;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.turn-row {
  padding: 0.45rem 0.55rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  border-radius: 7px;
  min-width: 0;
}
.turn-row-meta {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 0.1rem 0.5rem;
  margin: 0;
  font-size: 0.74rem;
}
.turn-row-meta dt {
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.turn-row-meta dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.turn-row-error {
  padding: 0.3rem 0.45rem;
  border-radius: 5px;
  font-size: 0.76rem;
  background: var(--p-message-error-background, rgba(220, 38, 38, 0.08));
  overflow-wrap: anywhere;
}
.turn-sublabel {
  font-size: 0.72rem;
  font-weight: 600;
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.turn-pre {
  margin: 0;
  padding: 0.4rem;
  border-radius: 5px;
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.08));
  font-size: 0.74rem;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 10rem;
  overflow-y: auto;
}
.turn-images {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(9rem, 1fr));
  gap: 0.5rem;
  min-width: 0;
}
</style>
