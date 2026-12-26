<script setup lang="ts">
// Versions of one thing side by side, a swipe apart: replies, greetings,
// pictures. Nuxt UI's Carousel does the gesture. The owner keeps the page that
// counts: a finished swipe asks it through `show`, and slides back when it says
// no. A swipe only reaches pages that exist, so it can never make a new one.
// Only the page shown and its neighbours are built, and in a text the page shown
// alone gives the height. A mouse drags only with `mouse`; on text it selects.
import { computed, ref, watch } from 'vue';
import type { ComponentPublicInstance } from 'vue';
import { usePreferredReducedMotion } from '@vueuse/core';
import UCarousel from '@nuxt/ui/components/Carousel.vue';

const props = defineProps<{
  index: number;
  total: number;
  /** What the pages are: "Versions of this reply". */
  label: string;
  /** Asked after a swipe; false slides back. */
  show: (index: number) => unknown;
  /** Not to be swiped now. */
  locked?: boolean;
  mouse?: boolean;
  /** Pages fill the height they are given instead of bringing their own. */
  fill?: boolean;
}>();
defineSlots<{ default?: (scope: { index: number; active: boolean }) => unknown }>();

/** Pulled this far, a page turns however slowly. */
const TURN_PX = 160;

/** What is used of the Embla instance the Carousel exposes. */
interface CarouselApi {
  selectedScrollSnap: () => number;
  scrollTo: (index: number, jump?: boolean) => void;
  scrollProgress: () => number;
  scrollSnapList: () => number[];
  rootNode: () => HTMLElement;
  on: (event: 'reInit' | 'pointerUp', run: () => void) => unknown;
  off: (event: 'reInit' | 'pointerUp', run: () => void) => unknown;
}

const carousel = ref<ComponentPublicInstance<{ emblaApi?: CarouselApi }> | null>(null);
const api = computed(() => carousel.value?.emblaApi);
/** Ahead of `index` while the owner is still switching. */
const shown = ref(props.index);
const startIndex = props.index;
const motion = usePreferredReducedMotion();

const pages = computed(() => Array.from({ length: props.total }, (_, index) => ({ index })));

watch(() => props.index, (index) => (shown.value = index));
watch(shown, (index, before) =>
  api.value?.scrollTo(index, motion.value === 'reduce' || Math.abs(index - before) > 1),
);

watch(api, (embla, _, onCleanup) => {
  if (!embla) return;
  // Measuring again starts from the first position it was given.
  const settle = (): void => {
    if (embla.selectedScrollSnap() !== shown.value) embla.scrollTo(shown.value, true);
  };
  const release = (): void => {
    const picked = embla.selectedScrollSnap();
    void ask(picked === shown.value ? shown.value + pulled(embla) : picked);
  };
  embla.on('reInit', settle);
  embla.on('pointerUp', release);
  onCleanup(() => {
    embla.off('reInit', settle);
    embla.off('pointerUp', release);
  });
});

/** The carousel turns a page on a flick or past its middle, which is far on a wide screen. */
function pulled(embla: CarouselApi): -1 | 0 | 1 {
  const pages = (embla.scrollProgress() - (embla.scrollSnapList()[shown.value] ?? 0)) * (props.total - 1);
  const width = embla.rootNode().clientWidth;
  if (Math.abs(pages) * width < Math.min(TURN_PX, width / 3)) return 0;
  const next = shown.value + Math.sign(pages);
  return next < 0 || next >= props.total ? 0 : pages < 0 ? -1 : 1;
}

async function ask(index: number): Promise<void> {
  if (index === shown.value) return;
  shown.value = index;
  if ((await props.show(index)) === false && shown.value === index) shown.value = props.index;
}

/** Wide code and tables scroll sideways themselves. */
function scrollsSideways(target: EventTarget | null, root: Element): boolean {
  for (let node = target as Element | null; node && node !== root; node = node.parentElement) {
    if (node.scrollWidth > node.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(node).overflowX)) return true;
  }
  return false;
}

function mayDrag(embla: CarouselApi, event: MouseEvent | TouchEvent): boolean {
  if (props.locked || shown.value !== props.index) return false;
  if (event.type === 'mousedown' ? !props.mouse : (event as TouchEvent).touches.length > 1) return false;
  return !scrollsSideways(event.target, embla.rootNode());
}

/** The carousel would flip pages on these without asking; the rest of the app still gets them. */
function passKeys(event: KeyboardEvent): void {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  event.stopImmediatePropagation();
  const above = (event.currentTarget as HTMLElement).parentElement;
  if (above?.dispatchEvent(new KeyboardEvent('keydown', event)) === false) event.preventDefault();
}

const ui = computed(() =>
  props.fill
    ? { viewport: 'h-full', container: 'h-full', item: 'h-full' }
    : {},
);
</script>

<template>
  <div v-if="props.total <= 1" class="min-w-0" :class="props.fill && 'h-full'">
    <slot :index="props.index" :active="true" />
  </div>
  <UCarousel
    v-else
    ref="carousel"
    v-slot="{ index }"
    data-swipe-pages
    :items="pages"
    :start-index="startIndex"
    :watch-drag="mayDrag"
    :ui="ui"
    class="min-w-0"
    :class="props.fill && 'h-full'"
    :aria-label="props.label"
    :tabindex="undefined"
    @keydown.capture="passKeys"
  >
    <div
      :inert="index !== shown"
      :data-swipe-page="index === shown ? 'shown' : 'near'"
      class="min-w-0"
      :class="props.fill ? 'h-full' : index !== shown && 'h-0'"
    >
      <slot v-if="Math.abs(index - shown) <= 1" :index="index" :active="index === shown" />
    </div>
  </UCarousel>
</template>
