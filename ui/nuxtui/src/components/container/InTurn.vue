<script lang="ts">
// Holds back a big item of a long list so the rest of the page shows first.
// Items not on screen yet (closed rows, pictures further down) are built one
// after another in the background, so the browser's page search, errors and
// scrolling still cover all of them a moment later. In a hidden tab they wait
// until it is opened again, so they never hold up the tab on show. `now` builds
// one at once, and a built item stays.
import { nextTick } from 'vue';

/** Half a frame at 60 Hz: the other half is left for typing, scrolling and drawing. */
const SLICE_MS = 8;
const waiting = new Set<() => void>();
let running = false;

async function buildSome(): Promise<void> {
  const until = performance.now() + SLICE_MS;
  for (const build of waiting) {
    waiting.delete(build);
    build();
    await nextTick();
    if (performance.now() >= until) break;
  }
  running = waiting.size > 0;
  if (running) later();
}

/** A timer, because a hidden window gets no animation frames. */
function later(): void {
  setTimeout(() => void buildSome());
}

function enqueue(build: () => void): void {
  waiting.add(build);
  if (running) return;
  running = true;
  later();
}
</script>

<script setup lang="ts">
import { onScopeDispose, ref, watch } from 'vue';
import { useShown } from './shown';

const props = defineProps<{ now?: boolean }>();
defineSlots<{ default?: () => unknown; placeholder?: () => unknown }>();

const shown = useShown();
const built = ref(false);
const build = (): void => {
  built.value = true;
};
watch(
  [() => props.now, shown],
  ([now, isShown]) => {
    if (built.value) return;
    if (!now && isShown) return enqueue(build);
    waiting.delete(build);
    if (now) build();
  },
  { immediate: true },
);
onScopeDispose(() => waiting.delete(build));
</script>

<template>
  <slot v-if="built" />
  <slot v-else name="placeholder" />
</template>
