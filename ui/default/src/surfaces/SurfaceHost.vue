<script setup lang="ts">
// Lazy surface body host: resolves the registry definition, loads the body
// component once (module-level component cache; the earlier per-host map did
// not share), and renders Skeleton while loading with an inline error + Retry
// fallback. The child instance is keyed by surface + context values so the
// same surface with a changed context never keeps stale state.
import { computed, ref, shallowRef, watch } from 'vue';
import type { Component } from 'vue';
import { Button, Message, Skeleton } from 'openvue';
import { getSurface } from './registry';
import type { SurfaceContext } from './types';

const props = defineProps<{
  surfaceId: string;
  context?: SurfaceContext;
}>();

const componentCache = new Map<string, Component>();

function extractComponent(mod: unknown): Component | null {
  if (!mod) return null;
  if (typeof mod === 'function' || typeof mod === 'object') {
    const record = mod as { default?: unknown };
    if (record.default && (typeof record.default === 'object' || typeof record.default === 'function')) {
      return record.default as Component;
    }
    return mod as Component;
  }
  return null;
}

const component = shallowRef<Component | null>(null);
const loading = ref(false);
const error = ref<string | null>(null);
let loadSeq = 0;

const resolvedContext = computed<SurfaceContext>(() => ({
  ...(props.context ?? {}),
  surfaceId: props.surfaceId,
}));

const instanceKey = computed<string>(() => {
  const ctx = props.context;
  if (!ctx) return props.surfaceId;
  const extras = ctx.extra
    ? JSON.stringify(Object.entries(ctx.extra).sort(([a], [b]) => a.localeCompare(b)))
    : '';
  return [
    props.surfaceId,
    ctx.chatId ?? '',
    ctx.entityKind ?? '',
    ctx.entityId ?? '',
    ctx.tab ?? '',
    ctx.turn ?? '',
    extras,
  ].join('|');
});

async function load(): Promise<void> {
  const seq = ++loadSeq;
  error.value = null;
  const def = getSurface(props.surfaceId);
  if (!def) {
    component.value = null;
    loading.value = false;
    error.value = `Unknown surface "${props.surfaceId}"`;
    return;
  }
  const cached = componentCache.get(def.id);
  if (cached) {
    component.value = cached;
    loading.value = false;
    return;
  }
  loading.value = true;
  component.value = null;
  try {
    const mod = await def.load();
    const resolved = extractComponent(mod);
    if (!resolved) throw new Error(`Surface "${def.id}" did not export a component`);
    componentCache.set(def.id, resolved);
    if (seq !== loadSeq) return;
    component.value = resolved;
  } catch (err) {
    if (seq !== loadSeq) return;
    error.value = `Failed to load ${def.title(resolvedContext.value)}: ${
      err instanceof Error ? err.message : String(err)
    }`;
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

watch(
  () => props.surfaceId,
  () => {
    void load();
  },
  { immediate: true },
);
</script>

<template>
  <div class="u-col u-grow" style="min-height: 0; overflow: hidden">
    <div
      v-if="loading"
      class="u-col u-gap-2"
      style="padding: 0.75rem"
      aria-busy="true"
      aria-live="polite"
    >
      <Skeleton width="55%" height="1rem" />
      <Skeleton width="100%" height="3.5rem" />
      <Skeleton width="85%" height="1rem" />
      <Skeleton width="70%" height="1rem" />
    </div>
    <div v-else-if="error" style="padding: 0.75rem">
      <Message severity="error" :closable="false">
        <div class="u-col u-gap-2">
          <span>{{ error }}</span>
          <div>
            <Button label="Retry" size="small" @click="load" />
          </div>
        </div>
      </Message>
    </div>
    <component
      :is="component"
      v-else-if="component"
      :key="instanceKey"
      :context="resolvedContext"
    />
  </div>
</template>
