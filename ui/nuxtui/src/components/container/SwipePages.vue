<script setup lang="ts">
// Versions of one thing side by side, a swipe apart: replies, greetings,
// pictures. Nuxt UI's Carousel brings the gesture, the arrows and the dots. The
// owner keeps the page that counts: a swipe, arrow or dot asks it through `show`,
// and the carousel slides back when it says no. A swipe or dot only reaches pages
// that exist; a new one is only made by the arrow after the last, with `more`.
// Only the page shown and its neighbours are built, and in a text the page shown
// alone gives the height. A mouse drags only with `mouse`; on text it selects.
import { computed, ref, watch } from 'vue';
import type { ComponentPublicInstance } from 'vue';
import { usePreferredReducedMotion } from '@vueuse/core';
import UButton from '@nuxt/ui/components/Button.vue';
import UCarousel from '@nuxt/ui/components/Carousel.vue';
import { icons } from '@/design/icons';

const props = defineProps<{
  index: number;
  total: number;
  /** What the pages are: "Versions of this reply". */
  label: string;
  /** Asked after a swipe; false slides back. */
  show: (index: number) => unknown;
  /** One page, for the arrows: "Next version". */
  noun: string;
  /** One page, for its dot: "Reply 3 of 7"; the noun without it. */
  dot?: string;
  /**
   * `row`: arrows and dots in a line below. `sides`: an arrow left and right; those
   * of a text hang in the margin beside its last lines, with the count under the
   * right one, so the text is as wide with them as without.
   */
  controls?: 'row' | 'sides';
  /** The arrows go round at the ends. */
  wrap?: boolean;
  /** Next on the last page asks for a new one, and says so with these words. */
  more?: string;
  /** No page can be picked now. */
  busy?: boolean;
  /** Not to be dragged now; the arrows still work. */
  locked?: boolean;
  mouse?: boolean;
  /** Pages fill the height they are given instead of bringing their own. */
  fill?: boolean;
}>();
const emit = defineEmits<{ more: [] }>();
defineSlots<{
  default?: (scope: { index: number; active: boolean }) => unknown;
  /** After the row of arrows and dots. */
  extra?: () => unknown;
}>();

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
const startIndex = ref(props.index);
const motion = usePreferredReducedMotion();

const pages = computed(() => Array.from({ length: props.total }, (_, index) => ({ index })));

watch(() => props.index, (index) => (shown.value = index));
// The carousel comes with the second page.
watch(() => props.total > 1, () => (startIndex.value = props.index));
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
  if ((await props.show(index)) !== false || shown.value !== index) return;
  shown.value = props.index;
  // An answer within the same moment changes nothing to watch.
  api.value?.scrollTo(shown.value);
}

const blocked = computed(() => props.busy || shown.value !== props.index);
const atEnd = computed(() => shown.value >= props.total - 1);

function step(delta: -1 | 1): void {
  if (blocked.value) return;
  const index = shown.value + delta;
  if (props.wrap) void ask((index + props.total) % props.total);
  else if (index >= 0 && index < props.total) void ask(index);
}

/** The second click of a double click was meant for the arrow that was here. */
function writeNew(event: MouseEvent): void {
  if (props.more && !blocked.value && event.detail < 2) emit('more');
}

const ARROW = {
  size: 'xs',
  color: 'neutral',
  variant: 'ghost',
  square: true,
} as const;

const prev = computed(() => ({
  ...ARROW,
  icon: icons.chevronLeft,
  'aria-label': `Previous ${props.noun}`,
  title: `Previous ${props.noun}`,
  'data-focus-field': 'variant-prev',
  disabled: blocked.value || (!props.wrap && shown.value <= 0),
  onClick: () => step(-1),
}));
const next = computed(() => {
  const writes = atEnd.value && props.more;
  const label = writes || `Next ${props.noun}`;
  return {
    ...ARROW,
    icon: icons.chevronRight,
    'aria-label': label,
    title: label,
    'data-focus-field': 'variant-next',
    disabled: blocked.value || (!props.wrap && !writes && atEnd.value),
    onClick: writes ? writeNew : () => step(1),
  };
});

// The carousel's dots take no names, cannot be switched off and scroll without
// asking, so their buttons are named here and their clicks are taken first.
function dots(): HTMLElement[] {
  const root = carousel.value?.$el as HTMLElement | undefined;
  return root ? [...root.querySelectorAll<HTMLElement>(':scope > [data-slot="controls"] [data-slot="dot"]')] : [];
}

function pageName(index: number): string {
  const noun = props.dot ?? props.noun.charAt(0).toUpperCase() + props.noun.slice(1);
  return `${noun} ${index + 1} of ${props.total}`;
}

function nameDots(): void {
  dots().forEach((dot, index) => {
    const name = pageName(index);
    dot.setAttribute('aria-label', name);
    dot.title = name;
    dot.setAttribute('aria-disabled', String(blocked.value));
  });
}
watch([blocked, () => props.total, () => props.noun, () => props.dot], nameDots, { flush: 'post' });

function pickDot(event: MouseEvent): void {
  const dot = (event.target as Element).closest<HTMLElement>('[data-slot="dot"]');
  const index = dot ? dots().indexOf(dot) : -1;
  if (index < 0) return;
  event.stopPropagation();
  if (!blocked.value) void ask(index);
}

/** Wide code and tables scroll sideways themselves. */
function scrollsSideways(target: EventTarget | null, root: Element): boolean {
  for (let node = target as Element | null; node && node !== root; node = node.parentElement) {
    if (node.scrollWidth > node.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(node).overflowX)) return true;
  }
  return false;
}

function mayDrag(embla: CarouselApi, event: MouseEvent | TouchEvent): boolean {
  if (props.locked || blocked.value) return false;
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

// The carousel's own box steps aside (`contents`), so that pages, arrows and dots
// are laid out by the one around it.
const ARROW_PLACE = 'hit-target relative inset-auto sm:start-auto sm:end-auto translate-y-0 shrink-0 justify-center size-7';
/** In the arrow's place in the gutter of the chat (design/theme.css), and pressed from the text's side too. */
const MARGIN = {
  frame: 'grid grid-rows-[1fr_auto_auto] -mx-(--chat-arrow) grid-cols-[var(--chat-arrow)_minmax(0,1fr)_var(--chat-arrow)]',
  page: 'col-start-2 row-start-1 row-end-3 md:row-end-4',
  arrow: 'relative inset-auto sm:start-auto sm:end-auto translate-y-0 row-start-2 h-6 w-full min-w-0 rounded-sm px-0',
  prev: 'hit-target hit-target-start col-start-1 justify-start [&>span]:-translate-x-1 md:[&>span]:-translate-x-0.5',
  next: 'hit-target hit-target-end col-start-3 justify-end',
  count: 'row-start-3 text-[0.625rem] leading-4 tabular-nums whitespace-nowrap text-muted max-md:col-span-2 max-md:col-start-2 max-md:justify-self-end max-md:pr-1 md:col-start-3',
};
const LARGE = 'md:size-10 md:[&>svg]:size-6 md:[&>span]:size-6';
const margin = computed(() => props.controls === 'sides' && !props.fill);
const ui = computed(() => {
  const height = props.fill ? 'h-full' : '';
  const sides = props.controls === 'sides';
  if (margin.value) {
    return {
      viewport: ['min-w-0', MARGIN.page],
      controls: 'contents',
      arrows: 'contents',
      prev: [MARGIN.arrow, MARGIN.prev, !props.wrap && shown.value <= 0 && 'invisible'],
      next: [MARGIN.arrow, MARGIN.next],
    };
  }
  const large = sides && props.fill && LARGE;
  return {
    viewport: ['min-w-0', height, sides ? 'order-2 flex-1' : 'basis-full'],
    container: height,
    item: height,
    controls: sides ? 'contents' : 'flex min-w-0 items-center gap-1 max-md:gap-3',
    arrows: 'contents',
    prev: [ARROW_PLACE, large, 'order-1'],
    dots: 'swipe-dots relative inset-auto order-2 min-w-0 justify-start px-1.5',
    dot: ['bg-transparent text-muted ring-1 ring-inset ring-current', blocked.value && 'cursor-default opacity-60'],
    next: [ARROW_PLACE, large, 'order-3'],
  };
});
const frame = computed(() => margin.value ? MARGIN.frame : [
  props.fill && 'h-full',
  props.controls === 'row' && 'flex flex-wrap items-center gap-x-1 gap-y-2 max-md:gap-x-3',
  props.controls === 'sides' && props.total > 1 && 'flex items-center gap-1',
]);
/** A page without others needs no box of its own: it is the first child. */
const alone = computed(() => [
  '*:first:min-w-0',
  margin.value && '*:first:col-start-2 *:first:row-start-1 *:first:row-end-3 md:*:first:row-end-4',
  props.fill && '*:first:h-full',
  props.controls === 'row' && '*:first:basis-full',
]);
</script>

<template>
  <div data-swipe-pages class="min-w-0" :class="[frame, props.total <= 1 && alone]">
    <template v-if="props.total <= 1">
      <slot :index="props.index" :active="true" />
      <UButton v-if="margin" v-bind="next" :class="[MARGIN.arrow, MARGIN.next]" />
      <div v-else-if="props.controls === 'row' && props.more" class="flex items-center gap-1 max-md:gap-3">
        <span class="size-7" />
        <span class="mx-1.5 size-3 rounded-full bg-inverted" aria-hidden="true" />
        <UButton v-bind="next" :class="ARROW_PLACE" />
      </div>
    </template>
    <UCarousel
      v-else
      ref="carousel"
      v-slot="{ index }"
      :items="pages"
      :start-index="startIndex"
      :watch-drag="mayDrag"
      :arrows="props.controls !== undefined"
      :dots="props.controls === 'row'"
      :prev="prev"
      :next="next"
      :ui="ui"
      class="contents"
      :aria-label="props.label"
      :tabindex="undefined"
      @keydown.capture="passKeys"
      @click.capture="pickDot"
      @vue:mounted="nameDots"
      @vue:updated="nameDots"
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
    <span v-if="margin" data-swipe-count :class="MARGIN.count">
      <span class="sr-only">{{ pageName(shown) }}</span>
      <span aria-hidden="true">{{ shown + 1 }}/{{ props.total }}</span>
    </span>
    <slot name="extra" />
  </div>
</template>
