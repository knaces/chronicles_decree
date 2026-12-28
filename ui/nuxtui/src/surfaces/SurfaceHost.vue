<script setup lang="ts">
// Lazy surface body host: resolves the registry definition, loads the body
// component through the module-scope surface-loader cache (reused across host
// remounts and deduped in flight; failed loads retry), and renders a skeleton
// while the first load is pending with an inline error + Retry fallback. The
// child instance is keyed by surface + context values so the same surface with
// a changed context never keeps stale state.
import { computed, inject, provide, ref, shallowRef, watch } from 'vue';
import type { Component } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import { EDITOR_POPOUT_KEY } from '@/components/container/editor-host';
import { WINDOW_CHROME_KEY } from '@/components/container/window-chrome';
import { providePanelSurfaceActive } from '@/composables/panel-surface-active';
import { useScrollFade } from '@/composables/use-scroll-fade';
import { errorMessage } from '@/shared/errors';
import { usePopOut } from './pop-out';
import { getSurface } from './registry';
import { getCachedSurfaceComponent, loadSurfaceComponent } from './surface-loader';
import type { SurfaceContext } from './types';

const props = withDefaults(
  defineProps<{
    surfaceId: string;
    context?: SurfaceContext;
    /**
     * `flow` hosts inside a scrolling panel body: the surface grows to its
     * natural content height (never clips a sticky footer); default hosts fill
     * their bounded container; one without a scroll area of its own scrolls here.
     */
    flow?: boolean;
    /** Panel-host active flag (visited bodies stay mounted hidden); defaults true. */
    active?: boolean;
  }>(),
  { flow: false, active: true },
);

providePanelSurfaceActive(() => props.active);

const component = shallowRef<Component | null>(null);
const loading = ref(false);
const error = ref<string | null>(null);
let loadSeq = 0;

// Panel-default surfaces are natural-flow panel bodies (no internal scroll):
// they grow to content in any scrolling host (panel body, popout container
// body, overlay dialog body) instead of clipping inside a fixed flex wrapper.
// A list pane is the exception: it fills the host and scrolls its own rows, so a
// long list draws only the rows in view.
const contentFlow = computed<boolean>(
  () => props.flow || getSurface(props.surfaceId)?.defaultHost === 'panel',
);

const root = ref<HTMLElement | null>(null);
useScrollFade(computed(() => (contentFlow.value ? null : root.value)));

const resolvedContext = computed<SurfaceContext>(() => ({
  ...(props.context ?? {}),
  surfaceId: props.surfaceId,
}));

// A record open on a page can move to its own window, unless it is already in
// one or is not saved yet.
const popOut = usePopOut();
const inWindow = inject(WINDOW_CHROME_KEY, null) !== null;
provide(
  EDITOR_POPOUT_KEY,
  computed(() => {
    const def = getSurface(props.surfaceId);
    const context = resolvedContext.value;
    if (inWindow || !context.entityId) return null;
    if (def?.defaultHost !== 'page' || !def.hosts.includes('window')) return null;
    return () => void popOut(def.id, context);
  }),
);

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
  const cached = getCachedSurfaceComponent(def.id);
  if (cached) {
    component.value = cached;
    loading.value = false;
    return;
  }
  loading.value = true;
  component.value = null;
  try {
    const resolved = await loadSurfaceComponent(def.id, def.load);
    if (seq !== loadSeq) return;
    component.value = resolved;
  } catch (err) {
    if (seq !== loadSeq) return;
    error.value = `Failed to load ${def.title(resolvedContext.value)}: ${errorMessage(err)}`;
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
  <div
    ref="root"
    data-surface-host
    :data-surface-flow="contentFlow ? 'content' : 'fill'"
    class="flex min-w-0 flex-col"
    :class="contentFlow ? 'flex-none has-[>[data-list-pane]]:min-h-96 has-[>[data-list-pane]]:flex-1 has-[>[data-list-pane]]:basis-0' : 'min-h-0 flex-1 overflow-x-hidden overflow-y-auto'"
  >
    <div
      v-if="loading"
      class="flex flex-col gap-2 p-3"
      aria-busy="true"
      aria-live="polite"
    >
      <USkeleton class="h-4 w-1/2" />
      <USkeleton class="h-14 w-full" />
      <USkeleton class="h-4 w-5/6" />
      <USkeleton class="h-4 w-2/3" />
    </div>
    <div v-else-if="error" class="p-3">
      <UAlert color="error" variant="subtle" :title="error">
        <template #actions>
          <UButton
            label="Retry"
            size="xs"
            color="neutral"
            variant="outline"
            @click="load"
          />
        </template>
      </UAlert>
    </div>
    <component
      :is="component"
      v-else-if="component"
      :key="instanceKey"
      :context="resolvedContext"
    />
  </div>
</template>
