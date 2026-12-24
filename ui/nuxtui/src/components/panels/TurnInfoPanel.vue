<script setup lang="ts">
// `chat.turn-info` surface body (F4a): host-agnostic, read-only per-turn
// inspector over data already available client-side (projected TurnVM rows and
// chat.contextPreview). Sections: turn overview (ordinal/key/grouping/boundary/
// counts), row metadata (speaker/badges/origin/timestamps/revision/meta/
// variants), variant groups, and context contribution (turn prompt blocks,
// budget, main blocks, warnings, derived compression state). Calls the existing
// loadContextPreview when the chat preview is not loaded; explicit Refresh
// always reloads. Compression is server-owned and contextual (editing a turn
// clears its compressed state); no manual compression control.
import { computed, nextTick, watch } from 'vue';
import type { ComponentPublicInstance } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import BlocksList from '@/components/context/BlocksList.vue';
import BudgetReport from '@/components/context/BudgetReport.vue';
import MetaList from '@/components/context/MetaList.vue';
import { contextMetaRows } from '@/components/context/context-helpers';
import { icons } from '@/design/icons';
import { useChatStore } from '@/stores';
import type { TurnVM } from '@/stores';
import { formatUiErrorMeta } from '@/stores/helpers';
import type { PromptContextResponse } from '@/contracts/wire.generated';
import type { SurfaceContext } from '@/surfaces/types';
import {
  turnBlockSummary,
  turnContextBlocks,
  turnMainBlocks,
  turnOverviewRows,
  turnRowViewModels,
  turnVariantGroupViews,
} from './turn-info-helpers';

const props = defineProps<{ context?: SurfaceContext }>();

const chat = useChatStore();

const chatId = computed<string | null>(() => props.context?.chatId ?? chat.activeChatId ?? null);
const turnOrdinal = computed<number | null>(() => {
  const value = props.context?.turn;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
});
const anchorRowId = computed<string>(() => {
  const value = props.context?.extra?.row;
  return typeof value === 'string' ? value.trim() : '';
});

const turns = computed<TurnVM[]>(() => chat.turns ?? []);
// Anchor row wins when it resolves (the row identifies its turn); otherwise
// the pinned turn ordinal from the surface context selects the turn.
const turn = computed<TurnVM | null>(() => {
  const anchor = anchorRowId.value;
  if (anchor) {
    const byAnchor = turns.value.find((entry) =>
      entry.rows.some((row) => row.id === anchor),
    );
    if (byAnchor) return byAnchor;
  }
  const ordinal = turnOrdinal.value;
  if (ordinal === null) return null;
  return turns.value.find((entry) => entry.turnOrdinal === ordinal) ?? null;
});
const anchoredRow = computed<string>(() => {
  const anchor = anchorRowId.value;
  if (!anchor || !turn.value) return '';
  return turn.value.rows.some((row) => row.id === anchor) ? anchor : '';
});

const rowViews = computed(() =>
  turn.value ? turnRowViewModels(turn.value, anchoredRow.value) : [],
);
const overviewRows = computed(() =>
  turn.value ? turnOverviewRows(turn.value, chatId.value, anchoredRow.value) : [],
);
const variantGroups = computed(() =>
  turn.value ? turnVariantGroupViews(turn.value) : [],
);
const turnMissingTitle = computed(() =>
  turnOrdinal.value !== null ? `Turn ${turnOrdinal.value} is not available` : 'Turn is not available',
);

// --- Context preview (existing store action; no new server data) ------------

const preview = computed<PromptContextResponse | null>(() => {
  const current = chat.contextPreview ?? null;
  if (!current) return null;
  if (chatId.value && current.chat_id !== chatId.value) return null;
  return current;
});
const contextLoading = computed(() => Boolean(chat.contextLoading));
const contextError = computed(() => chat.contextError ?? null);
const contextErrorMeta = computed(() => formatUiErrorMeta(contextError.value));
const CONTEXT_RETRY_HINT = 'Use Refresh to retry.';
const contextErrorDescription = computed(() => {
  const meta = contextErrorMeta.value?.meta;
  return meta ? `${meta} - ${CONTEXT_RETRY_HINT}` : CONTEXT_RETRY_HINT;
});
const contextWarnings = computed<string[]>(() => {
  const warnings = preview.value?.warnings;
  return Array.isArray(warnings) ? warnings : [];
});
const contextRows = computed(() => contextMetaRows(preview.value));
const turnBlocks = computed(() => turnContextBlocks(preview.value, turn.value));
const mainBlocks = computed(() => turnMainBlocks(preview.value, turn.value));
const blockSummary = computed(() => turnBlockSummary(turnBlocks.value));

let contextRequestedFor: string | null = null;

function ensureContextLoaded(id: string | null): void {
  if (!id) {
    contextRequestedFor = null;
    return;
  }
  if (contextRequestedFor === id) return;
  if (chat.contextPreview?.chat_id === id) {
    contextRequestedFor = id;
    return;
  }
  // openChat/resync may already load the active chat preview; while that load
  // is in flight, wait WITHOUT claiming this chat as requested so a load that
  // belongs to a different chat does not starve this one. The settle watcher
  // below re-invokes once loading finishes.
  if (chat.contextLoading === true) return;
  contextRequestedFor = id;
  void chat.loadContextPreview(id);
}

watch(chatId, (id) => ensureContextLoaded(id), { immediate: true });
watch(
  () => chat.contextLoading,
  (loading) => {
    if (!loading) ensureContextLoaded(chatId.value);
  },
);

function refreshContext(): void {
  const id = chatId.value;
  if (!id) return;
  void chat.loadContextPreview(id);
}

// --- Anchored row reveal -----------------------------------------------------

const rowElements = new Map<string, HTMLElement>();

function setRowElement(id: string, element: Element | ComponentPublicInstance | null): void {
  if (element instanceof HTMLElement) {
    rowElements.set(id, element);
    return;
  }
  rowElements.delete(id);
}

async function revealAnchoredRow(): Promise<void> {
  const id = anchoredRow.value;
  if (!id) return;
  await nextTick();
  const element = rowElements.get(id);
  if (element && element.isConnected && typeof element.scrollIntoView === 'function') {
    element.scrollIntoView({ block: 'nearest' });
  }
}

watch(
  [() => turn.value?.key ?? '', anchoredRow],
  () => {
    void revealAnchoredRow();
  },
  { immediate: true },
);
</script>

<template>
  <section
    data-turn-info-panel
    class="flex min-w-0 flex-col gap-4 p-3"
    aria-label="Turn info"
  >
    <UAlert
      v-if="!chatId"
      color="info"
      variant="subtle"
      title="Open a chat to inspect turn details."
      data-turn-info-no-chat
    />

    <template v-else>
      <div class="flex flex-wrap items-center justify-end gap-2" data-turn-info-toolbar>
        <UButton
          :icon="icons.refreshCw"
          label="Refresh"
          size="xs"
          color="neutral"
          variant="outline"
          :loading="contextLoading"
          data-turn-info-refresh
          @click="refreshContext"
        />
      </div>

      <UAlert
        v-if="!turn"
        color="info"
        variant="subtle"
        :title="turnMissingTitle"
        description="This turn is not in the loaded chat history."
        data-turn-info-turn-missing
      />

      <template v-else>
        <section
          data-turn-info-overview
          class="flex min-w-0 flex-col gap-2"
          aria-label="Turn overview"
        >
          <h3 class="m-0 text-compact font-semibold text-highlighted">Overview</h3>
          <MetaList :rows="overviewRows" />
        </section>

        <section
          data-turn-info-rows
          class="flex min-w-0 flex-col gap-2"
          aria-label="Rows in this turn"
        >
          <h3 class="m-0 text-compact font-semibold text-highlighted">
            Rows ({{ rowViews.length }})
          </h3>
          <p v-if="rowViews.length === 0" class="m-0 text-meta text-muted" data-turn-info-rows-empty>
            This turn has no committed rows.
          </p>
          <ol v-else class="m-0 flex list-none flex-col gap-2 p-0">
            <li
              v-for="view in rowViews"
              :key="view.row.id"
              :ref="(element) => setRowElement(view.row.id, element)"
              :data-turn-info-row="view.row.id"
              :data-anchored="view.anchored ? 'true' : undefined"
              class="min-w-0"
              :class="view.anchored ? 'ring-2 ring-primary' : undefined"
            >
              <UCard :ui="{ body: 'flex min-w-0 flex-col gap-2 p-2 sm:p-2' }" class="min-w-0">
              <div class="flex min-w-0 flex-wrap items-center gap-1">
                <strong class="min-w-0 break-words text-meta font-semibold text-highlighted">
                  {{ view.speaker }}
                </strong>
                <UBadge
                  v-if="view.boundary"
                  label="Boundary"
                  color="secondary"
                  variant="subtle"
                  size="sm"
                />
                <UBadge
                  v-if="view.anchored"
                  label="Anchored row"
                  color="primary"
                  variant="subtle"
                  size="sm"
                />
                <UBadge
                  v-for="badge in view.badges"
                  :key="badge.label"
                  :label="badge.label"
                  :color="badge.severity"
                  variant="subtle"
                  size="sm"
                />
                <UBadge
                  v-if="view.variant"
                  :label="`Variant ${view.variant.selected} of ${view.variant.total}`"
                  color="info"
                  variant="subtle"
                  size="sm"
                />
              </div>
              <MetaList :rows="view.metaRows" />
              </UCard>
            </li>
          </ol>
        </section>

        <section
          data-turn-info-variants
          class="flex min-w-0 flex-col gap-2"
          aria-label="Variant groups"
        >
          <h3 class="m-0 text-compact font-semibold text-highlighted">
            Variant groups ({{ variantGroups.length }})
          </h3>
          <p
            v-if="variantGroups.length === 0"
            class="m-0 text-meta text-muted"
            data-turn-info-variants-empty
          >
            No variant groups on this turn.
          </p>
          <ul v-else class="m-0 flex list-none flex-col gap-2 p-0">
            <li
              v-for="group in variantGroups"
              :key="group.key"
              :data-variant-group="group.stage"
              class="min-w-0"
            >
              <UCard :ui="{ body: 'flex min-w-0 flex-col gap-2 p-2 sm:p-2' }" class="min-w-0">
              <div class="flex min-w-0 flex-wrap items-center gap-1">
                <strong class="min-w-0 break-words text-meta font-semibold text-highlighted">
                  {{ group.stage }}
                </strong>
                <UBadge
                  v-for="badge in group.badges"
                  :key="badge.label"
                  :label="badge.label"
                  :color="badge.severity"
                  variant="subtle"
                  size="sm"
                />
              </div>
              <MetaList :rows="group.rows" />
              </UCard>
            </li>
          </ul>
        </section>

        <section
          data-turn-info-context
          class="flex min-w-0 flex-col gap-3"
          aria-label="Context contribution"
        >
          <h3 class="m-0 text-compact font-semibold text-highlighted">Context contribution</h3>

          <UAlert
            v-if="contextErrorMeta"
            color="error"
            variant="subtle"
            :title="contextErrorMeta.message"
            :description="contextErrorDescription"
            role="alert"
            data-turn-info-context-error
          />

          <div
            v-else-if="contextLoading && !preview"
            class="flex flex-col gap-2"
            aria-busy="true"
            aria-live="polite"
            data-turn-info-context-loading
          >
            <USkeleton class="h-4 w-1/2" />
            <USkeleton class="h-16 w-full" />
            <USkeleton class="h-4 w-5/6" />
          </div>

          <p
            v-else-if="!preview"
            class="m-0 text-meta text-muted"
            data-turn-info-context-empty
          >
            No context preview loaded yet. Use Refresh to load it.
          </p>

          <template v-else>
            <UAlert
              v-if="contextWarnings.length > 0"
              color="warning"
              variant="subtle"
              title="Context warnings"
              data-turn-info-context-warnings
            >
              <template #description>
                <ul class="m-0 list-disc pl-4 text-meta">
                  <li
                    v-for="(warning, index) in contextWarnings"
                    :key="index"
                    class="break-words"
                  >
                    {{ warning }}
                  </li>
                </ul>
              </template>
            </UAlert>

            <div data-turn-info-context-summary class="flex min-w-0 flex-col gap-2">
              <MetaList :rows="contextRows" />
            </div>

            <section
              data-turn-info-blocks
              class="flex min-w-0 flex-col gap-2"
              aria-label="Turn prompt blocks"
            >
              <div class="flex min-w-0 flex-wrap items-center gap-2">
                <h4 class="m-0 text-meta font-semibold uppercase tracking-wide text-muted">
                  Turn prompt blocks ({{ blockSummary.blockCount }})
                </h4>
                <UBadge
                  :label="`${blockSummary.tokenCount} tokens`"
                  color="info"
                  variant="subtle"
                  size="sm"
                  data-turn-info-block-tokens
                />
              </div>
              <BlocksList
                :blocks="turnBlocks"
                empty-text="No prompt blocks for this turn."
              />
            </section>

            <section
              data-turn-info-compression
              class="flex min-w-0 flex-col gap-2"
              aria-label="Compression"
            >
              <h4 class="m-0 text-meta font-semibold uppercase tracking-wide text-muted">
                Compression
              </h4>
              <p
                class="m-0 text-meta text-highlighted"
                data-turn-info-compression-status
              >
                {{ blockSummary.status }}
              </p>
              <p
                class="m-0 text-meta text-muted"
                data-turn-info-compression-note
              >
                Turn compression state is derived from prompt block flags; budget compression usage
                and targets are shown in the budget report below. Compression is server-owned and
                contextual: editing a turn clears its compressed state, and eligible older turns
                are recompressed by the server scan policy.
              </p>
            </section>

            <section
              data-turn-info-budget
              class="flex min-w-0 flex-col gap-2"
              aria-label="Budget report"
            >
              <h4 class="m-0 text-meta font-semibold uppercase tracking-wide text-muted">
                Budget report
              </h4>
              <BudgetReport :report="preview.budget ?? null" />
            </section>

            <section
              data-turn-info-main-blocks
              class="flex min-w-0 flex-col gap-2"
              aria-label="Main blocks"
            >
              <h4 class="m-0 text-meta font-semibold uppercase tracking-wide text-muted">
                Main blocks ({{ mainBlocks.length }})
              </h4>
              <BlocksList
                :blocks="mainBlocks"
                empty-text="No main blocks for this turn."
              />
            </section>

            <p
              class="m-0 text-meta text-muted"
              data-turn-info-readonly-note
            >
              Read-only preview from the server context route; no provider request is made.
            </p>
          </template>
        </section>
      </template>
    </template>
  </section>
</template>
