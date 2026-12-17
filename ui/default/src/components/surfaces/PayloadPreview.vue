<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Button, Message, Skeleton, Tag, useToast } from 'openvue';
import { useChatStore, useSettingsStore } from '@/stores';
import type { PromptPayloadResponse, ShareDraftResponse } from '@/contracts/wire.generated';
import type { SurfaceContext } from '@/surfaces';
import { closeOverlay } from '@/surfaces';
import { copyText, prettyJson } from './surface-utils';
import { contextChatId } from './useSurfaceChat';

// Read-only payload preview panel (settings.previewPayload result / last
// preview JSON) with refresh, copy, budget share draft preview, and close.
// Rendered inside the shell overlay host or a popout route (where close returns
// to the app root).

const props = defineProps<{ context?: SurfaceContext }>();
const emit = defineEmits<{ (e: 'close'): void }>();

const route = useRoute();
const router = useRouter();
const chat = useChatStore();
const settings = useSettingsStore();
const toast = useToast();

const chatId = computed<string | null>(() => contextChatId(props.context) ?? chat.activeChatId);
const result = ref<PromptPayloadResponse | null>(null);
const loading = ref(false);
const error = ref<{ message: string; code: string; requestId?: string } | null>(null);

const shareResult = ref<ShareDraftResponse | null>(null);
const shareLoading = ref(false);
const shareError = ref<{ message: string; code?: string } | null>(null);

async function load(): Promise<void> {
  error.value = null;
  shareResult.value = null;
  shareError.value = null;
  const id = chatId.value;
  if (!id) {
    result.value = settings.payloadPreviewResult;
    return;
  }
  loading.value = true;
  try {
    const res = await settings.previewPayload(id, {});
    if (!res) {
      result.value = null;
      error.value = settings.errorFor('payloadPreview') ?? {
        message: 'Payload preview is not available',
        code: 'payload_preview',
      };
      return;
    }
    result.value = res;
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void load();
});

const jsonText = computed(() => (result.value ? prettyJson(result.value) : ''));
const tokens = computed(() => result.value?.token_estimate ?? null);
const budget = computed(() => result.value?.budget ?? null);
const warnings = computed<string[]>(() => result.value?.warnings ?? []);
const mainCount = computed(() => result.value?.main?.length ?? 0);
const blockCount = computed(() => result.value?.blocks?.length ?? 0);
const shareTargets = computed(() => {
  const targets = shareResult.value?.targets;
  if (!targets) return [];
  return [
    { label: 'Verbatim', value: targets.verbatim },
    { label: 'Compression', value: targets.compression },
    { label: 'Reserved', value: targets.reserved },
    { label: 'Summary', value: targets.summary },
  ];
});
const isPopout = computed(() => route.path.startsWith('/popout/'));

async function loadShares(): Promise<void> {
  const report = budget.value;
  if (!report || shareLoading.value) return;
  shareLoading.value = true;
  shareError.value = null;
  try {
    const res = await settings.previewShares({
      mcw: report.mcw,
      mode: report.mode,
      preset: report.preset,
    });
    if (!res) {
      shareResult.value = null;
      shareError.value = settings.errorFor('scrollShares') ?? {
        message: 'Share draft preview is not available',
        code: 'scroll_shares',
      };
      return;
    }
    shareResult.value = res;
  } finally {
    shareLoading.value = false;
  }
}

function onClose(): void {
  emit('close');
  if (isPopout.value) {
    void router.push('/');
    return;
  }
  closeOverlay();
}

async function copyJson(): Promise<void> {
  if (!jsonText.value) return;
  const ok = await copyText(jsonText.value);
  toast.add({
    severity: ok ? 'success' : 'error',
    summary: ok ? 'Payload JSON copied' : 'Copy failed',
    detail: chatId.value ?? '',
    life: 1800,
    group: 'payload-preview',
  });
}

async function copyValue(value: string, label: string): Promise<void> {
  if (!value) return;
  const ok = await copyText(value);
  toast.add({
    severity: ok ? 'success' : 'error',
    summary: ok ? `${label} copied` : 'Copy failed',
    detail: value.length > 80 ? `${value.slice(0, 77)}...` : value,
    life: 1800,
    group: 'payload-preview',
  });
}
</script>

<template>
  <section class="payload-preview u-col u-gap-3 u-grow u-scroll-y" style="padding: 0.55rem" aria-label="Payload preview">
    <header class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap; justify-content: space-between">
      <div class="u-flex u-gap-2" style="align-items: center; min-width: 0">
        <strong class="u-truncate">Payload preview</strong>
        <span v-if="chatId" class="u-muted" style="font-size: 0.78rem">chat {{ chatId }}</span>
        <Tag v-if="tokens !== null" :value="`~${tokens} tokens`" severity="info" />
      </div>
      <div class="u-flex u-gap-1" style="align-items: center">
        <Button
          label="Refresh"
          size="small"
          text
          :loading="loading"
          :disabled="!chatId"
          @click="load"
        />
        <Button label="Copy JSON" size="small" text :disabled="!jsonText" @click="copyJson" />
        <Button label="Close" size="small" text aria-label="Close payload preview" @click="onClose" />
      </div>
    </header>

    <Message v-if="!chatId && !result" severity="info" :closable="false">
      No active chat and no previous payload preview is available.
    </Message>

    <div v-if="loading && !result" class="u-col u-gap-2">
      <Skeleton width="100%" height="2rem" />
      <Skeleton width="100%" height="8rem" />
    </div>

    <Message v-if="error" severity="error" :closable="false">
      <div class="u-col u-gap-1">
        <span>{{ error.message }}</span>
        <span v-if="error.code" class="u-muted" style="font-size: 0.75rem">Code: {{ error.code }}</span>
        <div>
          <Button label="Retry" size="small" text @click="load" />
        </div>
      </div>
    </Message>

    <Message v-else-if="!loading && !result" severity="info" :closable="false">
      No payload preview yet. Refresh to build the preview for the active chat.
    </Message>

    <template v-else-if="result">
      <div class="u-flex u-gap-2" style="flex-wrap: wrap; align-items: center">
        <Tag :value="result.profile" severity="secondary" />
        <Tag :value="result.surface" severity="secondary" />
        <Tag :value="result.grouping" severity="secondary" />
        <Tag v-if="result.scope_id" :value="`scope ${result.scope_id}`" severity="secondary" />
        <Tag :value="`${blockCount} blocks`" severity="secondary" />
        <Tag :value="`${mainCount} main blocks`" severity="secondary" />
        <Tag v-if="result.cached" value="Cached" severity="success" />
        <Tag v-if="result.rebuilt" value="Rebuilt" severity="info" />
      </div>

      <dl class="payload-meta">
        <template v-if="result.prefix_hash">
          <dt>Prefix hash</dt>
          <dd><code>{{ result.prefix_hash }}</code></dd>
        </template>
        <template v-if="result.prompt_cache_key">
          <dt>Cache key</dt>
          <dd><code>{{ result.prompt_cache_key }}</code></dd>
        </template>
        <dt>Tokens</dt>
        <dd>
          estimate {{ result.token_estimate }} - total {{ result.total_tokens }} - max window
          {{ result.max_window }}
        </dd>
      </dl>
      <div v-if="result.prefix_hash || result.prompt_cache_key" class="u-flex u-gap-1" style="flex-wrap: wrap">
        <Button
          v-if="result.prefix_hash"
          label="Copy prefix hash"
          size="small"
          text
          @click="copyValue(result.prefix_hash, 'Prefix hash')"
        />
        <Button
          v-if="result.prompt_cache_key"
          label="Copy cache key"
          size="small"
          text
          @click="copyValue(result.prompt_cache_key, 'Cache key')"
        />
      </div>

      <Message v-if="warnings.length > 0" severity="warn" :closable="false">
        <ul class="payload-list">
          <li v-for="(warning, index) in warnings" :key="index">{{ warning }}</li>
        </ul>
      </Message>

      <section v-if="budget" class="u-col u-gap-2" aria-label="Budget summary">
        <h3 class="payload-heading">Budget</h3>
        <div class="u-flex u-gap-2" style="flex-wrap: wrap; align-items: center">
          <Tag :value="`MCW ${budget.mcw}`" severity="info" />
          <Tag :value="`Available ${budget.available}`" severity="secondary" />
          <Tag :value="budget.mode" severity="secondary" />
          <Tag :value="budget.preset" severity="secondary" />
          <Tag v-if="budget.hard_error" value="Hard limit error" severity="danger" />
        </div>
        <Message v-if="budget.hard_error" severity="warn" :closable="false">
          {{ budget.hard_error }}
        </Message>
        <div class="u-flex u-gap-2" style="flex-wrap: wrap; align-items: center">
          <Button
            label="Preview shares"
            size="small"
            text
            :loading="shareLoading"
            @click="loadShares"
          />
          <span class="u-muted" style="font-size: 0.72rem">
            Stateless share calculation for this context window.
          </span>
        </div>
        <Message v-if="shareError" severity="error" :closable="false">
          {{ shareError.message }}
        </Message>
        <div v-else-if="shareResult" class="u-col u-gap-1">
          <div class="u-flex u-gap-2" style="flex-wrap: wrap; align-items: center">
            <Tag :value="shareResult.mode" severity="secondary" />
            <Tag :value="shareResult.preset" severity="secondary" />
            <Tag :value="`MCW ${shareResult.mcw}`" severity="info" />
          </div>
          <dl class="payload-budget">
            <template v-for="target in shareTargets" :key="target.label">
              <dt>{{ target.label }}</dt>
              <dd>{{ target.value }}</dd>
            </template>
          </dl>
          <Message v-if="shareResult.warnings && shareResult.warnings.length > 0" severity="warn" :closable="false">
            <ul class="payload-list">
              <li v-for="(warning, index) in shareResult.warnings" :key="index">{{ warning }}</li>
            </ul>
          </Message>
        </div>
      </section>

      <pre class="payload-json">{{ jsonText }}</pre>
      <p class="u-muted payload-note">
        Read-only preview payload JSON from the server payload route; no provider request is made
        and nothing is sent by this panel.
      </p>
    </template>
  </section>
</template>

<style scoped>
.payload-preview {
  min-width: 0;
  min-height: 0;
}
.payload-heading {
  margin: 0;
  font-size: 0.76rem;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.payload-meta,
.payload-budget {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 0.15rem 0.75rem;
  margin: 0;
  font-size: 0.76rem;
}
.payload-meta dt,
.payload-budget dt {
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.payload-meta dd,
.payload-budget dd {
  margin: 0;
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
}
.payload-list {
  margin: 0;
  padding-left: 1.1rem;
  font-size: 0.78rem;
  overflow-wrap: anywhere;
}
.payload-json {
  margin: 0;
  padding: 0.6rem;
  border-radius: 7px;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.05));
  font-size: 0.74rem;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 60vh;
  overflow-y: auto;
  min-width: 0;
}
.payload-note {
  margin: 0;
  font-size: 0.72rem;
}
</style>
