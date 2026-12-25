<script setup lang="ts">
// chat.context panel body (Phase 3 sub-scope 3.8): host-agnostic, read-only
// context inspector (summary/budget/lore activation/blocks/party prompts with
// explicit Refresh), debug-gated payload preview (explicit Load per surface;
// `ui.prefs.debug.payloadPreview`), extension data viewer section, and
// diagnostics link to /settings/debug. No own header/footer chrome, no nested
// vertical scroll containers, and no Lore/Party editing controls.
import { computed, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UCollapsible from '@nuxt/ui/components/Collapsible.vue';
import ULink from '@nuxt/ui/components/Link.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import BlocksList from '@/components/context/BlocksList.vue';
import BudgetReport from '@/components/context/BudgetReport.vue';
import ExtensionViewer from '@/components/context/ExtensionViewer.vue';
import LoreActivationSummary from '@/components/context/LoreActivationSummary.vue';
import MetaList from '@/components/context/MetaList.vue';
import UsageSection from '@/components/context/UsageSection.vue';
import {
  PAYLOAD_SURFACE_OPTIONS,
  buildPayloadRequest,
  contextMetaRows,
  partyPromptSummaries,
  partyPromptTitle,
  payloadBadges,
  payloadMetaRows,
} from '@/components/context/context-helpers';
import type { PayloadSurface } from '@/components/context/context-helpers';
import { icons } from '@/design/icons';
import { useChatStore, useUiStateStore } from '@/stores';
import { formatUiErrorMeta } from '@/stores/helpers';
import type { SurfaceContext } from '@/surfaces/types';

const props = defineProps<{ context?: SurfaceContext }>();

const PAYLOAD_DEBUG_HINT =
  'Payload preview is a debug view. Enable it in Settings > Debug.';

const chat = useChatStore();
const uiState = useUiStateStore();

const chatId = computed<string | null>(
  () => props.context?.chatId ?? chat.activeChatId ?? null,
);

// --- Context inspector state ------------------------------------------------

const contextPreview = computed(() => chat.contextPreview ?? null);
const contextLoading = computed(() => Boolean(chat.contextLoading));
const contextError = computed(() => chat.contextError ?? null);

let contextRequestedFor: string | null = null;

function ensureContextLoaded(id: string | null): void {
  if (!id) {
    contextRequestedFor = null;
    return;
  }
  // Load once per chat; explicit Refresh always reloads.
  if (contextRequestedFor === id) return;
  contextRequestedFor = id;
  void chat.loadContextPreview(id);
}

watch(chatId, (id) => ensureContextLoaded(id), { immediate: true });

function refreshContext(): void {
  const id = chatId.value;
  if (!id) return;
  void chat.loadContextPreview(id);
}

const CONTEXT_RETRY_HINT = 'Use Refresh to retry.';

const contextErrorMeta = computed(() => formatUiErrorMeta(contextError.value));
const contextErrorDescription = computed(() => {
  const meta = contextErrorMeta.value?.meta;
  return meta ? `${meta} - ${CONTEXT_RETRY_HINT}` : CONTEXT_RETRY_HINT;
});
const contextRows = computed(() => contextMetaRows(contextPreview.value));
const contextWarnings = computed<string[]>(() => {
  const warnings = contextPreview.value?.warnings;
  return Array.isArray(warnings) ? warnings : [];
});
const contextBlockCount = computed(() => contextPreview.value?.blocks?.length ?? 0);
const contextMainCount = computed(() => contextPreview.value?.main?.length ?? 0);
const partyPrompts = computed(() => partyPromptSummaries(contextPreview.value?.party_prompts));

const partyOpen = ref<Record<string, boolean>>({});

function isPartyOpen(key: string): boolean {
  return partyOpen.value[key] === true;
}

function setPartyOpen(key: string, open: boolean): void {
  partyOpen.value = { ...partyOpen.value, [key]: open };
}

// --- Payload preview state (debug-gated; explicit load only) ----------------

const payloadPreview = computed(() => chat.payloadPreview ?? null);
const payloadLoading = computed(() => Boolean(chat.payloadLoading));
const payloadError = computed(() => chat.payloadError ?? null);
const payloadDebugEnabled = computed<boolean>(
  () => uiState.prefs?.debug?.payloadPreview === true,
);
const payloadSurface = ref<PayloadSurface>('user');
const payloadErrorMeta = computed(() => formatUiErrorMeta(payloadError.value));
const payloadRows = computed(() => payloadMetaRows(payloadPreview.value));
const payloadTagBadges = computed(() => payloadBadges(payloadPreview.value));
const payloadWarnings = computed<string[]>(() => {
  const warnings = payloadPreview.value?.warnings;
  return Array.isArray(warnings) ? warnings : [];
});

function loadPayload(): void {
  const id = chatId.value;
  if (!id) return;
  void chat.loadPayloadPreview(buildPayloadRequest(payloadSurface.value));
}
</script>

<template>
  <section
    data-context-panel
    class="flex min-w-0 flex-col gap-4 p-3"
    aria-label="Context panel"
  >
    <UAlert
      v-if="!chatId"
      color="info"
      variant="subtle"
      title="Open a chat to inspect its context, payload, and extension data."
      data-context-no-chat
    />

    <template v-else>
      <UsageSection :key="chatId" :chat-id="chatId" />

      <!-- 1. Context inspector (read-only; explicit Refresh) -->
      <section
        data-context-inspector
        class="flex min-w-0 flex-col gap-2"
        aria-label="Context inspector"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="m-0 text-compact font-semibold text-highlighted">Context inspector</h3>
          <UButton
            :icon="icons.refreshCw"
            label="Refresh"
            size="xs"
            color="neutral"
            variant="outline"
            :loading="contextLoading"
            :disabled="!chatId"
            data-context-refresh
            @click="refreshContext"
          />
        </div>

        <UAlert
          v-if="contextErrorMeta"
          color="error"
          variant="subtle"
          :title="contextErrorMeta.message"
          :description="contextErrorDescription"
          role="alert"
          data-context-error
        />

        <div
          v-else-if="contextLoading && !contextPreview"
          class="flex flex-col gap-2"
          aria-busy="true"
          aria-live="polite"
          data-context-loading
        >
          <USkeleton class="h-4 w-1/2" />
          <USkeleton class="h-16 w-full" />
          <USkeleton class="h-4 w-5/6" />
        </div>

        <div
          v-else-if="!contextPreview"
          class="flex flex-col items-start gap-2"
          data-context-empty
        >
          <p class="m-0 text-meta text-muted">
            No context preview data yet. Use Refresh to load it.
          </p>
        </div>

        <template v-else>
          <UAlert
            v-if="contextWarnings.length > 0"
            color="warning"
            variant="subtle"
            title="Warnings"
            data-context-warnings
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

          <div data-context-summary class="flex min-w-0 flex-col gap-2">
            <MetaList :rows="contextRows" />
          </div>

          <div data-context-budget class="flex min-w-0 flex-col gap-2">
            <h4 class="m-0 text-meta font-semibold uppercase tracking-wide text-muted">
              Budget report
            </h4>
            <BudgetReport :report="contextPreview.budget ?? null" />
          </div>

          <div data-context-lore-activation class="flex min-w-0 flex-col gap-2">
            <h4 class="m-0 text-meta font-semibold uppercase tracking-wide text-muted">
              Lore activation
            </h4>
            <LoreActivationSummary :activation="contextPreview.lore_activation ?? null" />
          </div>

          <div data-context-blocks class="flex min-w-0 flex-col gap-3">
            <div class="flex min-w-0 flex-col gap-2" data-context-effective-blocks>
              <h4 class="m-0 text-meta font-semibold uppercase tracking-wide text-muted">
                Effective blocks ({{ contextBlockCount }})
              </h4>
              <BlocksList
                :blocks="contextPreview.blocks ?? []"
                empty-text="No prompt blocks returned."
              />
            </div>
            <div class="flex min-w-0 flex-col gap-2" data-context-main-blocks>
              <h4 class="m-0 text-meta font-semibold uppercase tracking-wide text-muted">
                Main blocks ({{ contextMainCount }})
              </h4>
              <BlocksList
                :blocks="contextPreview.main ?? []"
                empty-text="No main blocks returned."
              />
            </div>

            <div
              v-if="partyPrompts.length > 0"
              class="flex min-w-0 flex-col gap-2"
              data-context-party-prompts
            >
              <h4 class="m-0 text-meta font-semibold uppercase tracking-wide text-muted">
                Party prompts ({{ partyPrompts.length }})
              </h4>
              <UCard
                v-for="entry in partyPrompts"
                :key="entry.key"
                :ui="{ body: 'flex min-w-0 flex-col gap-1 p-2 sm:p-2' }"
                class="min-w-0"
                :data-party-prompt="entry.key"
              >
                <div class="flex min-w-0 flex-wrap items-center gap-2">
                  <strong class="min-w-0 break-all text-meta font-semibold text-highlighted">
                    {{ partyPromptTitle(chat.party, entry.key) }}
                  </strong>
                  <span class="text-meta text-muted">{{ entry.summary }}</span>
                </div>
                <div class="flex min-w-0 flex-wrap items-center gap-1">
                  <UBadge
                    v-if="entry.prefixHash"
                    :label="`prefix ${entry.prefixHash.slice(0, 16)}`"
                    color="secondary"
                    variant="subtle"
                    size="sm"
                  />
                  <UBadge
                    v-for="(warning, index) in entry.warnings"
                    :key="index"
                    :label="warning"
                    color="warning"
                    variant="subtle"
                    size="sm"
                    class="max-w-full break-all"
                  />
                </div>
                <UCollapsible
                  :open="isPartyOpen(entry.key)"
                  @update:open="setPartyOpen(entry.key, $event)"
                >
                  <template v-slot:default="{ open }">
                    <UButton
                      :icon="open ? icons.chevronDown : icons.chevronRight"
                      label="Payload JSON"
                      :aria-expanded="open"
                      color="neutral"
                      variant="ghost"
                      size="xs"
                      class="self-start"
                      data-party-prompt-toggle
                    />
                  </template>
                  <template #content>
                    <pre
                      data-party-prompt-json
                      class="m-0 mt-1 min-w-0 whitespace-pre-wrap break-words rounded-md border border-default bg-muted p-2 font-mono text-meta text-toned"
                    >{{ entry.json }}</pre>
                  </template>
                </UCollapsible>
              </UCard>
            </div>
          </div>

          <p class="m-0 text-meta text-muted" data-context-readonly-note>
            Read-only preview from the server context route; no provider request is made.
          </p>
        </template>
      </section>

      <!-- 2. Payload preview (debug-gated; explicit surface + Load) -->
      <section
        data-payload-preview
        class="flex min-w-0 flex-col gap-2"
        aria-label="Payload preview"
      >
        <h3 class="m-0 text-compact font-semibold text-highlighted">Payload preview</h3>
        <div data-payload-gate class="flex min-w-0 flex-col gap-2">
          <p
            v-if="!payloadDebugEnabled"
            class="m-0 text-meta text-muted"
            data-payload-debug-hint
          >
            {{ PAYLOAD_DEBUG_HINT }}
          </p>
          <template v-else>
            <div class="flex flex-wrap items-end gap-2">
              <USelect
                v-model="payloadSurface"
                :items="PAYLOAD_SURFACE_OPTIONS"
                aria-label="Payload surface"
                size="sm"
                class="w-36"
                data-payload-surface
              />
              <UButton
                :icon="icons.play"
                label="Load payload preview"
                size="sm"
                color="primary"
                variant="outline"
                :loading="payloadLoading"
                :disabled="!chatId"
                data-payload-load
                @click="loadPayload"
              />
            </div>

            <UAlert
              v-if="payloadErrorMeta"
              color="error"
              variant="subtle"
              :title="payloadErrorMeta.message"
              :description="payloadErrorMeta.meta || undefined"
              role="alert"
              data-payload-error
            >
              <template #actions>
                <UButton
                  label="Retry"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  :loading="payloadLoading"
                  data-payload-retry
                  @click="loadPayload"
                />
              </template>
            </UAlert>

            <div
              v-else-if="payloadLoading && !payloadPreview"
              class="flex flex-col gap-2"
              aria-busy="true"
              aria-live="polite"
              data-payload-loading
            >
              <USkeleton class="h-4 w-1/2" />
              <USkeleton class="h-16 w-full" />
              <USkeleton class="h-4 w-5/6" />
            </div>

            <p
              v-else-if="!payloadPreview"
              class="m-0 text-meta text-muted"
              data-payload-empty
            >
              No payload preview loaded yet. Choose a surface and load the preview.
            </p>

            <div v-else data-payload-result class="flex min-w-0 flex-col gap-3">
              <div class="flex min-w-0 flex-wrap items-center gap-1">
                <UBadge
                  v-for="(badge, index) in payloadTagBadges"
                  :key="`${badge.label}:${index}`"
                  :label="badge.label"
                  :color="badge.color"
                  variant="subtle"
                  size="sm"
                  class="max-w-full break-all"
                />
              </div>

              <UAlert
                v-if="payloadWarnings.length > 0"
                color="warning"
                variant="subtle"
                title="Warnings"
                data-payload-warnings
              >
                <template #description>
                  <ul class="m-0 list-disc pl-4 text-meta">
                    <li
                      v-for="(warning, index) in payloadWarnings"
                      :key="index"
                      class="break-words"
                    >
                      {{ warning }}
                    </li>
                  </ul>
                </template>
              </UAlert>

              <MetaList :rows="payloadRows" />

              <div data-payload-budget class="flex min-w-0 flex-col gap-2">
                <h4 class="m-0 text-meta font-semibold uppercase tracking-wide text-muted">
                  Budget report
                </h4>
                <BudgetReport :report="payloadPreview.budget ?? null" />
              </div>

              <div data-payload-lore-activation class="flex min-w-0 flex-col gap-2">
                <h4 class="m-0 text-meta font-semibold uppercase tracking-wide text-muted">
                  Lore activation
                </h4>
                <LoreActivationSummary :activation="payloadPreview.lore_activation ?? null" />
              </div>

              <div data-payload-blocks class="flex min-w-0 flex-col gap-3">
                <div class="flex min-w-0 flex-col gap-2" data-payload-effective-blocks>
                  <h4 class="m-0 text-meta font-semibold uppercase tracking-wide text-muted">
                    Effective blocks ({{ payloadPreview.blocks?.length ?? 0 }})
                  </h4>
                  <BlocksList
                    :blocks="payloadPreview.blocks ?? []"
                    empty-text="No prompt blocks returned."
                  />
                </div>
                <div class="flex min-w-0 flex-col gap-2" data-payload-main-blocks>
                  <h4 class="m-0 text-meta font-semibold uppercase tracking-wide text-muted">
                    Main blocks ({{ payloadPreview.main?.length ?? 0 }})
                  </h4>
                  <BlocksList
                    :blocks="payloadPreview.main ?? []"
                    empty-text="No main blocks returned."
                  />
                </div>
              </div>
            </div>
          </template>
        </div>
      </section>

      <!-- 3. Extension data viewer -->
      <ExtensionViewer :chat-id="chatId" />
    </template>

    <!-- 4. Diagnostics links -->
    <section data-context-diagnostics class="flex min-w-0 flex-col gap-1" aria-label="Diagnostics">
      <h3 class="m-0 text-compact font-semibold text-highlighted">Diagnostics</h3>
      <ULink
        to="/settings/debug"
        class="self-start text-meta text-primary underline"
        data-context-diagnostics-link
      >
        Diagnostics &amp; debug settings
      </ULink>
    </section>
  </section>
</template>
