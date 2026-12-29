<script setup lang="ts">
// Single scroll wrapper for every Settings tab body: owns the tab's one
// vertical scroll region (flex-1 min-h-0 overflow-y-auto, gap-4) so tabs
// never copy-paste the wrapper or nest a second vertical scroller. The body
// wrapper in SettingsView is non-scrolling; sticky footers live outside this
// panel in the tab's own flex column. `padded=false` drops the standard
// p-3/sm:p-4 inset and the wrapping card row for tabs whose inner sections own their padding (Admin
// self-padded sections, Regex rows). Attrs (data-* hooks, classes) fall
// through to the root element. `rootEl` is exposed for consumers that need
// the scroll element itself (Regex virtualizer). `sections` names the tab's
// collapsible sections and puts Expand all / Collapse all into the tab row; a tab
// inside ConfigFormShell gets it there, and on a short screen the bars of that
// shell scroll with it (short-form.ts).
import { ref } from 'vue';
import SectionToggles from '@/components/container/SectionToggles.vue';
import TabActions from '@/components/container/TabActions.vue';
import { provideSectionGroup } from '@/components/container/sections';
import { useBarsPlace } from '@/components/container/short-form';

const props = withDefaults(
  defineProps<{
    padded?: boolean;
    sections?: string;
  }>(),
  { padded: true, sections: '' },
);

if (props.sections) provideSectionGroup(props.sections);

const rootEl = ref<HTMLElement | null>(null);
const barsPlace = useBarsPlace();

defineExpose({ rootEl });
</script>

<template>
  <div
    ref="rootEl"
    class="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto"
    :class="props.padded ? 'p-3 sm:p-4' : undefined"
  >
    <div ref="barsPlace" class="shrink-0 empty:hidden" :class="props.padded ? '-mx-3 -mt-3 -mb-1 sm:-mx-4 sm:-mt-4 sm:mb-0' : undefined" />
    <TabActions v-if="props.sections"><SectionToggles /></TabActions>
    <!-- Section cards share a line when they fit and wrap when they don't. -->
    <div v-if="props.padded" class="flex shrink-0 flex-wrap items-stretch gap-4 *:flex-[1_1_100%]">
      <slot />
    </div>
    <slot v-else />
  </div>
</template>
