<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { Button, Message, Skeleton, Tag, useToast } from 'openvue';
import { useChatStore, useSettingsStore } from '@/stores';
import type { Block, PromptContextResponse, PromptLoreActivation } from '@/contracts/wire.generated';
import type { SurfaceContext } from '@/surfaces';
import { copyText, prettyJson, truncateText } from './surface-utils';
import { contextChatId } from './useSurfaceChat';

// Context inspector surface: read-only prompt/context overview from the
// settings store's preview action (no provider call): effective blocks/main in
// order, token/budget report, lore activation, prefix/cache keys, warnings,
// and per-scope party prompts.

const props = defineProps<{ context?: SurfaceContext }>();

const chat = useChatStore();
const settings = useSettingsStore();
const toast = useToast();

const chatId = computed<string | null>(() => contextChatId(props.context) ?? chat.activeChatId);
const result = ref<PromptContextResponse | null>(null);
const loading = ref(false);
const error = ref<{ message: string; code: string; requestId?: string } | null>(null);

async function runPreview(): Promise<void> {
  const id = chatId.value;
  error.value = null;
  if (!id) {
    result.value = null;
    return;
  }
  loading.value = true;
  try {
    const res = await settings.previewContext(id);
    if (!res) {
      result.value = null;
      error.value = settings.errorFor('contextPreview') ?? {
        message: 'Context preview is not available',
        code: 'context_preview',
      };
      return;
    }
    result.value = res;
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void runPreview();
});

watch(chatId, (next, prev) => {
  if (next !== prev) void runPreview();
});

const tokens = computed(() => result.value?.token_estimate ?? null);
const blocks = computed<Block[]>(() => result.value?.blocks ?? []);
const mainBlocks = computed<Block[]>(() => result.value?.main ?? []);
const warnings = computed<string[]>(() => result.value?.warnings ?? []);
const budget = computed(() => result.value?.budget ?? null);

interface BudgetSection {
  label: string;
  entries: Array<{ label: string; value: string }>;
}

const budgetSections = computed<BudgetSection[]>(() => {
  const report = budget.value;
  if (!report) return [];
  const sections: BudgetSection[] = [
    {
      label: 'Hard limits',
      entries: [
        { label: 'Current turn', value: String(report.hard.current_turn) },
        { label: 'Instructions', value: String(report.hard.instructions) },
        { label: 'Lore', value: String(report.hard.lore) },
        { label: 'Recent rounds', value: String(report.hard.recent_rounds) },
      ],
    },
    {
      label: 'Targets',
      entries: [
        { label: 'Compression', value: String(report.targets.compression) },
        { label: 'Reserved', value: String(report.targets.reserved) },
        { label: 'Summary', value: String(report.targets.summary) },
        { label: 'Verbatim', value: String(report.targets.verbatim) },
      ],
    },
    {
      label: 'Used',
      entries: [
        { label: 'Compression', value: String(report.used.compression) },
        { label: 'Lore', value: String(report.used.lore) },
        { label: 'Summary', value: String(report.used.summary) },
        { label: 'Verbatim', value: String(report.used.verbatim) },
      ],
    },
  ];
  return sections;
});

const budgetSummary = computed<Array<{ label: string; value: string }>>(() => {
  const report = budget.value;
  if (!report) return [];
  const items: Array<{ label: string; value: string }> = [
    { label: 'MCW', value: String(report.mcw) },
    { label: 'Available', value: String(report.available) },
    { label: 'Mode', value: report.mode },
    { label: 'Preset', value: report.preset },
  ];
  if (typeof report.scale === 'number') items.push({ label: 'Scale', value: String(report.scale) });
  if (typeof report.lore_ceiling === 'number') {
    items.push({ label: 'Lore ceiling', value: String(report.lore_ceiling) });
  }
  if (report.compression) items.push({ label: 'Compression', value: report.compression });
  if (report.summary_on !== undefined) {
    items.push({ label: 'Summary', value: report.summary_on ? 'on' : 'off' });
  }
  return items;
});

const budgetWarnings = computed<string[]>(() => budget.value?.warnings ?? []);
const loreActivation = computed<PromptLoreActivation | null>(
  () => result.value?.lore_activation ?? null,
);

const loreGroups = computed<Array<{ key: string; label: string; items: string[] }>>(() => {
  const activation = loreActivation.value;
  if (!activation) return [];
  return [
    { key: 'baked', label: 'Baked', items: activation.baked },
    { key: 'transient', label: 'Transient', items: activation.transient },
    { key: 'appends', label: 'Appends', items: activation.appends },
    { key: 'deferred', label: 'Deferred', items: activation.deferred },
    { key: 'dropped', label: 'Dropped', items: activation.dropped },
  ];
});

const partyPrompts = computed(() =>
  Object.entries(result.value?.party_prompts ?? {}).map(([key, payload]) => ({
    key,
    blockCount: payload.blocks?.length ?? 0,
    mainCount: payload.main?.length ?? 0,
    tokenEstimate: payload.token_estimate,
    totalTokens: payload.total_tokens,
    prefixHash: payload.prefix_hash,
    warnings: payload.warnings ?? [],
    json: prettyJson(payload),
  })),
);

const hasCacheIdentity = computed(() => {
  const res = result.value;
  if (!res) return false;
  return (
    res.prefix_hash.length > 0 ||
    res.prompt_cache_key.length > 0 ||
    res.previous_response_id.length > 0
  );
});

async function copyValue(value: string, label: string): Promise<void> {
  if (!value) return;
  const ok = await copyText(value);
  toast.add({
    severity: ok ? 'success' : 'error',
    summary: ok ? `${label} copied` : 'Copy failed',
    detail: value.length > 80 ? `${value.slice(0, 77)}...` : value,
    life: 1800,
    group: 'context',
  });
}

function blockTitle(index: number, block: Block): string {
  const label = block.name && block.name.trim().length > 0 ? block.name : block.source;
  return `${index + 1}. ${label || 'Block'}`;
}

function blockPreview(text: string): string {
  return truncateText(text, 220);
}
</script>

<template>
  <section class="context-inspector u-col u-gap-3 u-grow u-scroll-y" style="padding: 0.55rem" aria-label="Context inspector">
    <header class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap; justify-content: space-between">
      <div class="u-flex u-gap-2" style="align-items: center; min-width: 0">
        <strong class="u-truncate">Context inspector</strong>
        <span v-if="chatId" class="u-muted" style="font-size: 0.78rem">chat {{ chatId }}</span>
      </div>
      <Button
        label="Refresh"
        size="small"
        text
        :loading="loading"
        :disabled="!chatId"
        @click="runPreview"
      />
    </header>

    <Message v-if="!chatId" severity="info" :closable="false">
      Open a chat to inspect its effective context and prompt blocks.
    </Message>

    <template v-else>
      <div v-if="loading && !result" class="u-col u-gap-2">
        <Skeleton width="55%" height="1.1rem" />
        <Skeleton width="100%" height="2.5rem" />
        <Skeleton width="100%" height="5rem" />
      </div>

      <Message v-if="error" severity="error" :closable="false">
        <div class="u-col u-gap-1">
          <span>Context preview is not available: {{ error.message }}</span>
          <span v-if="error.code" class="u-muted" style="font-size: 0.75rem">
            Code: {{ error.code }}
          </span>
          <div>
            <Button label="Retry" size="small" text @click="runPreview" />
          </div>
        </div>
      </Message>

      <div
        v-else-if="!loading && !result"
        class="u-muted context-empty"
      >
        No preview data returned.
      </div>

      <template v-else-if="result">
        <Message v-if="warnings.length > 0" severity="warn" :closable="false">
          <div class="u-col u-gap-1">
            <strong style="font-size: 0.8rem">Warnings</strong>
            <ul class="context-list">
              <li v-for="(warning, index) in warnings" :key="index">{{ warning }}</li>
            </ul>
          </div>
        </Message>

        <div class="context-summary u-flex u-gap-2" style="flex-wrap: wrap; align-items: center">
          <Tag v-if="tokens !== null" :value="`~${tokens} tokens`" severity="info" />
          <Tag :value="`${blocks.length} blocks`" severity="secondary" />
          <Tag :value="`${mainBlocks.length} main blocks`" severity="secondary" />
          <span v-if="result.prefix_hash" class="u-muted" style="font-size: 0.76rem">
            Prefix hash: <code>{{ result.prefix_hash.slice(0, 16) }}</code>
          </span>
          <Button
            v-if="result.prefix_hash"
            label="Copy hash"
            size="small"
            text
            @click="copyValue(result.prefix_hash, 'Prefix hash')"
          />
        </div>

        <dl v-if="hasCacheIdentity" class="context-keys">
          <template v-if="result.prefix_hash">
            <dt>Prefix hash</dt>
            <dd><code>{{ result.prefix_hash }}</code></dd>
          </template>
          <template v-if="result.prompt_cache_key">
            <dt>Prompt cache key</dt>
            <dd><code>{{ result.prompt_cache_key }}</code></dd>
          </template>
          <template v-if="result.previous_response_id">
            <dt>Previous response id</dt>
            <dd><code>{{ result.previous_response_id }}</code></dd>
          </template>
        </dl>

        <section class="u-col u-gap-1" aria-label="Budget report">
          <h3 class="context-heading">Budget report</h3>
          <div v-if="!budget" class="u-muted context-sub">
            No budget report returned.
          </div>
          <template v-else>
            <div class="u-flex u-gap-2" style="flex-wrap: wrap; align-items: center">
              <Tag :value="budget.mode" severity="secondary" />
              <Tag :value="budget.preset" severity="secondary" />
              <Tag v-if="budget.hard_error" value="Hard limit error" severity="danger" />
            </div>
            <dl v-if="budgetSummary.length > 0" class="context-budget">
              <template v-for="entry in budgetSummary" :key="entry.label">
                <dt>{{ entry.label }}</dt>
                <dd>{{ entry.value }}</dd>
              </template>
            </dl>
            <div v-for="section in budgetSections" :key="section.label" class="u-col u-gap-0">
              <span class="context-sublabel">{{ section.label }}</span>
              <dl class="context-budget">
                <template v-for="entry in section.entries" :key="entry.label">
                  <dt>{{ entry.label }}</dt>
                  <dd>{{ entry.value }}</dd>
                </template>
              </dl>
            </div>
            <Message v-if="budget.hard_error" severity="warn" :closable="false">
              {{ budget.hard_error }}
            </Message>
            <Message v-if="budgetWarnings.length > 0" severity="warn" :closable="false">
              <ul class="context-list">
                <li v-for="(warning, index) in budgetWarnings" :key="index">{{ warning }}</li>
              </ul>
            </Message>
          </template>
        </section>

        <section class="u-col u-gap-2" aria-label="Prompt blocks">
          <h3 class="context-heading">Effective blocks ({{ blocks.length }})</h3>
          <div v-if="blocks.length === 0" class="u-muted context-sub">
            No prompt blocks returned.
          </div>
          <ol v-else class="context-blocks">
            <li v-for="(block, index) in blocks" :key="index" class="context-block u-col u-gap-1">
              <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                <strong class="u-truncate" style="font-size: 0.8rem">
                  {{ blockTitle(index, block) }}
                </strong>
                <Tag :value="block.section" severity="secondary" />
                <Tag v-if="block.source" :value="block.source" severity="info" />
                <Tag v-if="block.role" :value="block.role" severity="secondary" />
                <Tag
                  v-for="scope in block.scope ?? []"
                  :key="scope"
                  :value="scope"
                  severity="secondary"
                />
                <Tag v-if="block.member" :value="`member ${block.member}`" severity="secondary" />
                <Tag v-if="block.turn_id" :value="`turn ${block.turn_id}`" severity="secondary" />
                <Tag :value="`${block.tokens} tokens`" severity="info" />
                <Tag v-if="block.compressed" value="Compressed" severity="warn" />
              </div>
              <span v-if="block.text" class="context-block-preview">{{ blockPreview(block.text) }}</span>
            </li>
          </ol>
        </section>

        <section
          v-if="mainBlocks.length > 0"
          class="u-col u-gap-2"
          aria-label="Main blocks"
        >
          <h3 class="context-heading">Main blocks ({{ mainBlocks.length }})</h3>
          <ol class="context-blocks">
            <li v-for="(block, index) in mainBlocks" :key="index" class="context-block u-col u-gap-1">
              <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                <strong class="u-truncate" style="font-size: 0.8rem">
                  {{ blockTitle(index, block) }}
                </strong>
                <Tag :value="block.section" severity="secondary" />
                <Tag v-if="block.source" :value="block.source" severity="info" />
                <Tag v-if="block.role" :value="block.role" severity="secondary" />
                <Tag
                  v-for="scope in block.scope ?? []"
                  :key="scope"
                  :value="scope"
                  severity="secondary"
                />
                <Tag v-if="block.member" :value="`member ${block.member}`" severity="secondary" />
                <Tag v-if="block.turn_id" :value="`turn ${block.turn_id}`" severity="secondary" />
                <Tag :value="`${block.tokens} tokens`" severity="info" />
                <Tag v-if="block.compressed" value="Compressed" severity="warn" />
              </div>
              <span v-if="block.text" class="context-block-preview">{{ blockPreview(block.text) }}</span>
            </li>
          </ol>
        </section>

        <section class="u-col u-gap-2" aria-label="Lore activation">
          <h3 class="context-heading">Lore activation</h3>
          <div v-if="!loreActivation" class="u-muted context-sub">
            No lore activation report returned.
          </div>
          <template v-else>
            <div class="u-flex u-gap-2" style="flex-wrap: wrap; align-items: center">
              <Tag
                :value="`${loreActivation.used} / ${loreActivation.budget} tokens`"
                severity="info"
              />
            </div>
            <Message v-if="loreActivation.warnings.length > 0" severity="warn" :closable="false">
              <ul class="context-list">
                <li v-for="(warning, index) in loreActivation.warnings" :key="index">
                  {{ warning }}
                </li>
              </ul>
            </Message>
            <div
              v-for="group in loreGroups"
              :key="group.key"
              class="context-lore-group u-col u-gap-1"
            >
              <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                <span class="context-sublabel">{{ group.label }}</span>
                <Tag :value="String(group.items.length)" severity="secondary" />
              </div>
              <div
                v-if="group.items.length > 0"
                class="u-flex u-gap-1"
                style="flex-wrap: wrap; align-items: center"
              >
                <Tag
                  v-for="(item, index) in group.items"
                  :key="`${group.key}:${index}:${item}`"
                  :value="item"
                  severity="secondary"
                />
              </div>
            </div>
          </template>
        </section>

        <section v-if="partyPrompts.length > 0" class="u-col u-gap-2" aria-label="Party prompts">
          <h3 class="context-heading">Party prompts ({{ partyPrompts.length }})</h3>
          <details
            v-for="entry in partyPrompts"
            :key="entry.key"
            class="context-details"
          >
            <summary>
              {{ entry.key }} - {{ entry.blockCount }} blocks
              <template v-if="entry.tokenEstimate !== undefined">
                - ~{{ entry.tokenEstimate }} tokens
              </template>
            </summary>
            <div class="u-col u-gap-1" style="margin-top: 0.3rem">
              <span
                v-if="entry.prefixHash"
                class="u-muted"
                style="font-size: 0.74rem"
              >
                prefix <code>{{ entry.prefixHash.slice(0, 16) }}</code>
              </span>
              <ul v-if="entry.warnings.length > 0" class="context-list">
                <li v-for="(warning, index) in entry.warnings" :key="index">{{ warning }}</li>
              </ul>
              <pre>{{ entry.json }}</pre>
            </div>
          </details>
        </section>

        <p class="u-muted context-note">
          Read-only preview from the server context route; no provider request is made.
        </p>
      </template>
    </template>
  </section>
</template>

<style scoped>
.context-inspector {
  min-width: 0;
  min-height: 0;
}
.context-empty,
.context-sub {
  font-size: 0.82rem;
}
.context-heading {
  margin: 0;
  font-size: 0.76rem;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.context-sublabel {
  font-size: 0.72rem;
  font-weight: 600;
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.context-keys {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 0.1rem 0.75rem;
  margin: 0;
  font-size: 0.74rem;
}
.context-keys dt {
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.context-keys dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.context-budget {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(6rem, auto));
  gap: 0.15rem 0.75rem;
  margin: 0;
  font-size: 0.78rem;
}
.context-budget dt {
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.context-budget dd {
  margin: 0;
  font-variant-numeric: tabular-nums;
}
.context-blocks {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}
.context-block {
  padding: 0.4rem 0.5rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  border-radius: 7px;
  min-width: 0;
}
.context-block-preview {
  font-size: 0.76rem;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.95));
}
.context-lore-group {
  padding: 0.3rem 0.45rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.16));
  border-radius: 6px;
  min-width: 0;
}
.context-list {
  margin: 0;
  padding-left: 1.1rem;
  font-size: 0.78rem;
  overflow-wrap: anywhere;
}
.context-details {
  font-size: 0.76rem;
}
.context-details summary {
  cursor: pointer;
}
.context-details pre {
  margin: 0.3rem 0 0;
  padding: 0.4rem;
  border-radius: 5px;
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.08));
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.context-note {
  margin: 0;
  font-size: 0.72rem;
}
</style>
