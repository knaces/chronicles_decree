<script setup lang="ts">
// A link in the guide: a term explains itself in place, a topic opens here, a
// place in the app is gone to. The three look different, so a click is no surprise.
import { computed } from 'vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import UPopover from '@nuxt/ui/components/Popover.vue';
import { icons } from '@/design/icons';
import { parseGuideLink } from '@/guide/links';
import GuideText from './GuideText.vue';
import { useGuide } from './guide-context';

const props = defineProps<{ href?: string }>();

const { guide, open, jump } = useGuide();
const target = computed(() => parseGuideLink(props.href ?? ''));
const term = computed(() => {
  const to = target.value;
  return to?.kind === 'term' ? guide()?.terms.find((one) => one.id === to.id) : undefined;
});

const PLACE =
  'cursor-pointer rounded-sm bg-primary/10 px-1 font-medium text-primary hover:bg-primary/20 focus-visible:outline-2 focus-visible:outline-primary';
</script>

<template>
  <UPopover v-if="term" :content="{ side: 'top', align: 'start' }">
    <button
      type="button"
      data-guide-term
      class="cursor-help underline decoration-dotted decoration-primary underline-offset-3 hover:text-primary focus-visible:outline-2 focus-visible:outline-primary"
    ><slot /></button>
    <template #content>
      <div data-guide-term-text class="max-w-[min(24rem,calc(100vw-2rem))] p-3">
        <p class="m-0 mb-1 text-sm font-semibold text-highlighted">{{ term.title }}</p>
        <GuideText :text="term.text" />
      </div>
    </template>
  </UPopover>
  <button
    v-else-if="target?.kind === 'topic'"
    type="button"
    data-guide-topic-link
    class="cursor-pointer text-left text-primary underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-primary"
    @click="open(target.topic, target.part)"
  ><slot /></button>
  <button
    v-else-if="target?.kind === 'jump'"
    type="button"
    data-guide-jump
    :data-href="props.href"
    title="Go there"
    :class="PLACE"
    @click="jump(target.jump)"
  ><slot /><UIcon :name="icons.chevronRight" class="ms-0.5 inline size-3.5 align-[-0.15em]" aria-hidden="true" /></button>
  <a v-else-if="target?.kind === 'web'" :href="target.href" target="_blank" rel="noopener noreferrer"><slot /></a>
  <span v-else><slot /></span>
</template>
