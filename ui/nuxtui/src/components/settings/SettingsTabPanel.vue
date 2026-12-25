<script setup lang="ts">
// Single scroll wrapper for every Settings tab body: owns the tab's one
// vertical scroll region (flex-1 min-h-0 overflow-y-auto, gap-4) so tabs
// never copy-paste the wrapper or nest a second vertical scroller. The body
// wrapper in SettingsView is non-scrolling; sticky footers live outside this
// panel in the tab's own flex column. `padded=false` drops the standard
// p-3/sm:p-4 inset and the wrapping card row for tabs whose inner sections own their padding (Admin
// self-padded sections, Regex rows). Attrs (data-* hooks, classes) fall
// through to the root element. `rootEl` is exposed for consumers that need
// the scroll element itself (Regex virtualizer).
import { ref } from 'vue';

const props = withDefaults(
  defineProps<{
    padded?: boolean;
  }>(),
  { padded: true },
);

const rootEl = ref<HTMLElement | null>(null);

defineExpose({ rootEl });
</script>

<template>
  <div
    ref="rootEl"
    class="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto"
    :class="props.padded ? 'p-3 sm:p-4' : undefined"
  >
    <!-- Section cards share a line when they fit and wrap when they don't. -->
    <div v-if="props.padded" class="flex shrink-0 flex-wrap items-stretch gap-4 *:flex-[1_1_100%]">
      <slot />
    </div>
    <slot v-else />
  </div>
</template>
