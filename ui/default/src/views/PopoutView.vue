<script setup lang="ts">
import {
  defineAsyncComponent,
  onErrorCaptured,
  ref,
  shallowRef,
} from 'vue';
import type { Component } from 'vue';
import { RouterLink, useRoute } from 'vue-router';
import { Button, Message, Skeleton } from 'openvue';
import { getSurface } from '@/surfaces';
import type { SurfaceContext } from '@/surfaces';

// Minimal popout host for /popout/:surface. Resolves the surface definition
// once (context pinned from the initial route query; navigating never
// retargets the surface) and lazy-loads the body with Suspense + Skeleton and
// an error fallback with Retry.

const route = useRoute();

function firstQueryValue(
  query: typeof route.query,
  key: string,
): string | undefined {
  const value = query[key];
  if (Array.isArray(value)) {
    const first = value[0];
    return typeof first === 'string' && first.length > 0 ? first : undefined;
  }
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function buildSurfaceContext(surfaceId: string): SurfaceContext {
  const query = route.query;
  const ctx: SurfaceContext = { surfaceId };
  const chatId = firstQueryValue(query, 'chat');
  if (chatId) ctx.chatId = chatId;
  const tab = firstQueryValue(query, 'tab');
  if (tab) ctx.tab = tab;
  const turnRaw = firstQueryValue(query, 'turn');
  if (turnRaw !== undefined) {
    const turn = Number(turnRaw);
    if (Number.isFinite(turn)) ctx.turn = turn;
  }
  const entityKind = firstQueryValue(query, 'entity_kind');
  if (entityKind) ctx.entityKind = entityKind;
  const entityId = firstQueryValue(query, 'entity_id');
  if (entityId) ctx.entityId = entityId;

  const known = new Set(['chat', 'tab', 'turn', 'entity_kind', 'entity_id']);
  const extra: Record<string, string> = {};
  for (const [key, value] of Object.entries(query)) {
    if (known.has(key) || key.length === 0) continue;
    const first = Array.isArray(value) ? value[0] : value;
    if (typeof first === 'string' && first.length > 0) extra[key] = first;
  }
  if (Object.keys(extra).length > 0) ctx.extra = extra;
  return ctx;
}

function extractComponent(mod: unknown): Component {
  if (mod && typeof mod === 'object') {
    const record = mod as { default?: unknown };
    if (
      record.default &&
      (typeof record.default === 'object' || typeof record.default === 'function')
    ) {
      return record.default as Component;
    }
  }
  if (typeof mod === 'function' || (mod && typeof mod === 'object')) {
    return mod as Component;
  }
  throw new Error('surface module did not export a component');
}

// Pinned surface + context from the initial route (never retargeted).
const rawSurface = route.params.surface;
const surfaceId = Array.isArray(rawSurface)
  ? rawSurface[0] ?? ''
  : String(rawSurface ?? '');
const resolvedDefinition = getSurface(surfaceId);
const definition =
  resolvedDefinition && resolvedDefinition.hosts.includes('window')
    ? resolvedDefinition
    : undefined;
const ctx: SurfaceContext = buildSurfaceContext(surfaceId);

function surfaceTitle(): string {
  if (!definition) return 'Unknown surface';
  try {
    return definition.title(ctx);
  } catch {
    return definition.id;
  }
}

const title = surfaceTitle();
const loadKey = ref(0);
const loadError = ref<string | null>(null);
const asyncComponent = shallowRef<Component | null>(null);

function messageOf(err: unknown): string {
  if (err instanceof Error && err.message.length > 0) return err.message;
  return typeof err === 'string' && err.length > 0 ? err : 'Failed to load surface';
}

function buildAsync(): void {
  loadError.value = null;
  asyncComponent.value = null;
  if (!definition) return;
  const loader = definition.load;
  asyncComponent.value = defineAsyncComponent({
    loader: () =>
      loader()
        .then(extractComponent)
        .catch((err: unknown) => {
          loadError.value = messageOf(err);
          throw err;
        }),
    delay: 0,
    suspensible: true,
    onError: (error, _retry, fail) => {
      if (!loadError.value) loadError.value = messageOf(error);
      fail();
    },
  });
}

buildAsync();

function retry(): void {
  loadKey.value += 1;
  buildAsync();
}

onErrorCaptured((err) => {
  loadError.value = messageOf(err);
  return false;
});
</script>

<template>
  <div class="popout-view u-col u-grow">
    <header class="popout-chrome u-flex u-gap-2">
      <strong class="u-truncate">{{ title }}</strong>
      <span class="u-grow"></span>
      <RouterLink to="/" class="popout-back" aria-label="Back to app">Back to app</RouterLink>
    </header>

    <div class="popout-body u-col u-grow u-scroll-y">
      <div
        v-if="!definition"
        class="u-col u-gap-2"
        style="padding: 0.75rem"
      >
        <Message severity="error" :closable="false">
          Unknown surface "{{ surfaceId }}". It is not present in the surface registry or cannot
          open in its own window.
        </Message>
        <div>
          <RouterLink to="/" class="popout-back">Back to app</RouterLink>
        </div>
      </div>

      <div v-else-if="loadError" class="u-col u-gap-2" style="padding: 0.75rem">
        <Message severity="error" :closable="false">
          Failed to load {{ title }}: {{ loadError }}
        </Message>
        <div>
          <Button label="Retry" size="small" @click="retry" />
        </div>
      </div>

      <Suspense v-else-if="asyncComponent" :key="loadKey">
        <component :is="asyncComponent" :context="ctx" />
        <template #fallback>
          <div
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
        </template>
      </Suspense>
    </div>
  </div>
</template>

<style scoped>
.popout-view {
  height: 100%;
  min-height: 0;
  min-width: 0;
  background: var(--p-content-background, transparent);
  color: var(--p-text-color, inherit);
}
.popout-chrome {
  flex: none;
  align-items: center;
  min-height: 2.5rem;
  padding: 0.35rem 0.75rem;
  border-bottom: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25));
  background: var(--p-content-hover-background, transparent);
  font-size: 0.88rem;
}
.popout-back {
  color: var(--p-primary-color, inherit);
  text-decoration: none;
  font-size: 0.8rem;
  padding: 0.25rem 0.4rem;
  border-radius: 5px;
  white-space: nowrap;
}
.popout-back:hover {
  text-decoration: underline;
}
.popout-back:focus-visible {
  outline: 2px solid var(--p-primary-color, currentColor);
  outline-offset: 2px;
}
.popout-body {
  min-height: 0;
  min-width: 0;
}
</style>
