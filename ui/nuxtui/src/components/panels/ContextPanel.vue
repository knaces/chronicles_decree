<script setup lang="ts">
// `chat.context` panel body: how full the next prompt is and what fills it,
// then the model usage of this chat. What only helps while troubleshooting (keys,
// the raw payload, extension records) is folded under "Technical details". The
// chat store reloads the preview whenever something in the chat changes.
import { computed, ref, watch } from 'vue';
import PanelEmpty from '@/components/panels/PanelEmpty.vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UCollapsible from '@nuxt/ui/components/Collapsible.vue';
import ULink from '@nuxt/ui/components/Link.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import NoticeList from '@/components/container/NoticeList.vue';
import BlocksList from '@/components/context/BlocksList.vue';
import FormSection from '@/components/container/FormSection.vue';
import ContextMeter from '@/components/context/ContextMeter.vue';
import BudgetReport from '@/components/context/BudgetReport.vue';
import ExtensionViewer from '@/components/context/ExtensionViewer.vue';
import LoreActivationSummary from '@/components/context/LoreActivationSummary.vue';
import MetaList from '@/components/context/MetaList.vue';
import UsageSection from '@/components/context/UsageSection.vue';
import {
  PAYLOAD_SURFACE_OPTIONS,
  buildPayloadRequest,
  contextMetaRows,
  contextUsage,
  partyPromptSummaries,
  partyPromptTitle,
  rebuildHint,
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

watch(chatId, () => loadContext(), { immediate: true });

function loadContext(): void {
  const id = chatId.value;
  if (!id) return;
  void chat.loadContextPreview(id);
}

const contextErrorMeta = computed(() => formatUiErrorMeta(contextError.value));
const usage = computed(() => contextUsage(contextPreview.value));
const rebuildNote = computed(() =>
  uiState.prefs.rebuildHint ? rebuildHint(contextPreview.value) : null,
);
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
      <section
        data-context-inspector
        class="flex min-w-0 flex-col gap-2"
        aria-label="Context"
      >
        <div class="flex flex-wrap items-baseline justify-between gap-2">
          <h3 class="m-0 text-compact font-semibold text-highlighted">Context</h3>
          <span v-if="usage" data-context-used class="text-meta tabular-nums text-muted">
            {{ usage.used.toLocaleString('en-US') }} of {{ usage.size.toLocaleString('en-US') }} tokens
          </span>
        </div>

        <UAlert
          v-if="contextErrorMeta"
          color="error"
          variant="subtle"
          :title="contextErrorMeta.message"
          :description="contextErrorMeta.meta || undefined"
          role="alert"
          data-context-error
        >
          <template #actions>
            <UButton
              label="Retry"
              size="xs"
              color="neutral"
              variant="outline"
              :loading="contextLoading"
              data-context-retry
              @click="loadContext"
            />
          </template>
        </UAlert>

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

        <PanelEmpty
          v-else-if="!contextPreview"
          data-context-empty
          :icon="icons.list"
          title="Context"
          text="Here you see what the next prompt is made of and how full it is."
        />

        <template v-else>
          <ContextMeter v-if="usage" :usage="usage" detailed />
          <div v-if="rebuildNote" data-context-rebuild-hint class="flex min-w-0 flex-col items-start gap-1">
            <p class="m-0 text-meta text-muted">{{ rebuildNote }}</p>
            <UButton
              label="Don't show again"
              title="Hides this hint in every chat. Settings > Debug turns it back on."
              size="xs"
              color="neutral"
              variant="outline"
              data-context-rebuild-hint-hide
              @click="uiState.setPref('rebuildHint', false)"
            />
          </div>
          <NoticeList title="Warnings" :items="contextWarnings" data-context-warnings />


          <FormSection data-context-budget title="Budget" closed>
            <BudgetReport :report="contextPreview.budget ?? null" />
          </FormSection>

          <FormSection data-context-lore-activation title="Lore in this prompt" closed>
            <LoreActivationSummary :activation="contextPreview.lore_activation ?? null" />
          </FormSection>

          <FormSection data-context-blocks title="Prompt parts" closed body-class="flex min-w-0 flex-col gap-3" :summary="`${contextBlockCount} parts`">
            <div class="flex min-w-0 flex-col gap-2" data-context-effective-blocks>
              <h4 class="m-0 text-meta font-semibold uppercase tracking-wide text-muted">
                Everything, in order ({{ contextBlockCount }})
              </h4>
              <BlocksList
                :blocks="contextPreview.blocks ?? []"
                empty-text="No prompt blocks returned."
              />
            </div>
            <div class="flex min-w-0 flex-col gap-2" data-context-main-blocks>
              <h4 class="m-0 text-meta font-semibold uppercase tracking-wide text-muted">
                Shared by everyone ({{ contextMainCount }})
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
          </FormSection>
        </template>
      </section>

      <UsageSection :key="chatId" :chat-id="chatId" />

      <FormSection data-context-technical title="Technical details" closed body-class="flex min-w-0 flex-col gap-4">
        <MetaList v-if="contextPreview" data-context-summary :rows="contextRows" />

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
                title="Whose prompt to show"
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
              Pick who the prompt is for and load it to see the full text.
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

              <NoticeList title="Warnings" :items="payloadWarnings" data-payload-warnings />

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
                    Everything, in order ({{ payloadPreview.blocks?.length ?? 0 }})
                  </h4>
                  <BlocksList
                    :blocks="payloadPreview.blocks ?? []"
                    empty-text="No prompt blocks returned."
                  />
                </div>
                <div class="flex min-w-0 flex-col gap-2" data-payload-main-blocks>
                  <h4 class="m-0 text-meta font-semibold uppercase tracking-wide text-muted">
                    Shared by everyone ({{ payloadPreview.main?.length ?? 0 }})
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

      <ExtensionViewer :chat-id="chatId" />

        <ULink
          to="/settings/debug"
          class="self-start text-meta text-primary underline"
          data-context-diagnostics-link
        >
          Debug settings
        </ULink>
      </FormSection>
    </template>
  </section>
</template>
