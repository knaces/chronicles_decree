<script setup lang="ts">
// Contextual first-launch tour pointer: a non-modal vendor Popover anchored to
// the real control for the current step, plus a plain outline ring highlight.
// Reads route/tour/ui-state stores only; Esc is handled locally and by the
// shell's global Escape chain.
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { Button, Popover } from 'openvue';
import { useTourStore, useUiStateStore } from '@/stores';
import {
  nextTourStepId,
  prevTourStepId,
  resolveTourStep,
  resolveTourTarget,
  tourScopeOfRoute,
  tourStepsForRoute,
} from './tour-steps';

interface TourPopoverHandle {
  show(event: Event, target?: Element): void;
  hide(): void;
  alignOverlay(): void;
}

const route = useRoute();
const tour = useTourStore();
const ui = useUiStateStore();

const popoverRef = ref<TourPopoverHandle | null>(null);

let highlightTarget: Element | null = null;
let placementToken = 0;
let disposed = false;
let popoverVisible = false;
let suppressingHide = false;
let reshowing = false;

const routeName = computed(() => (typeof route.name === 'string' ? route.name : null));
const scope = computed(() => tourScopeOfRoute(routeName.value));
const steps = computed(() => (scope.value ? tourStepsForRoute(routeName.value) : []));
const currentStep = computed(() =>
  tour.active ? resolveTourStep(steps.value, tour.stepId) : null,
);
const stepIndex = computed(() =>
  currentStep.value ? steps.value.findIndex((step) => step.id === currentStep.value?.id) : -1,
);
const stepNumber = computed(() => stepIndex.value + 1);
const stepCount = computed(() => steps.value.length);
const nextStepId = computed(() =>
  nextTourStepId(steps.value, currentStep.value?.id ?? null),
);
const prevStepId = computed(() =>
  prevTourStepId(steps.value, currentStep.value?.id ?? null),
);
const canGoBack = computed(() => prevStepId.value !== null);
const isLastStep = computed(() => currentStep.value !== null && nextStepId.value === null);

function clearHighlight(): void {
  if (highlightTarget) {
    highlightTarget.classList.remove('tour-highlight');
    highlightTarget = null;
  }
}

function applyHighlight(target: Element): void {
  clearHighlight();
  target.classList.add('tour-highlight');
  highlightTarget = target;
}

function showPopover(anchor: Element): void {
  const handle = popoverRef.value;
  if (!handle || disposed) return;
  popoverVisible = true;
  handle.show(new Event('tour'), anchor);
  handle.alignOverlay();
}

function hidePopover(): void {
  if (!popoverVisible) return;
  popoverVisible = false;
  suppressingHide = true;
  try {
    popoverRef.value?.hide();
  } finally {
    suppressingHide = false;
  }
}

function onPopoverHide(): void {
  if (disposed || suppressingHide || reshowing) return;
  const step = currentStep.value;
  if (!tour.active || !step) return;
  reshowing = true;
  try {
    const target = resolveTourTarget(step.selectors);
    if (target && target.isConnected) {
      applyHighlight(target);
      showPopover(target);
      return;
    }
    clearHighlight();
    showPopover(document.querySelector('#app-main') ?? document.body);
  } finally {
    reshowing = false;
  }
}

async function placeOverlay(): Promise<void> {
  const token = ++placementToken;
  clearHighlight();
  const step = currentStep.value;
  if (disposed || !tour.active || !step) {
    hidePopover();
    return;
  }
  await nextTick();
  if (disposed || token !== placementToken) return;
  const resolvedStep = currentStep.value;
  if (!tour.active || !resolvedStep) {
    hidePopover();
    return;
  }
  const target = resolveTourTarget(resolvedStep.selectors);
  if (target) {
    applyHighlight(target);
    showPopover(target);
  } else {
    clearHighlight();
    showPopover(document.querySelector('#app-main') ?? document.body);
  }
}

// Positioning watcher is registered before the hydration watcher so an
// immediate auto-start during setup schedules a placement pass.
watch(
  [() => currentStep.value?.id ?? null, () => route.fullPath],
  () => {
    void placeOverlay();
  },
  { flush: 'post' },
);

watch(
  [() => ui.hydrated, () => ui.prefs.tourSeen],
  ([hydrated, tourSeen]) => {
    if (tourSeen) {
      if (tour.active) tour.reset();
      return;
    }
    if (hydrated) tour.maybeAutoStart();
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  disposed = true;
  placementToken++;
  clearHighlight();
  suppressingHide = true;
  try {
    popoverRef.value?.hide();
  } finally {
    suppressingHide = false;
  }
  tour.reset();
});

function onDismiss(): void {
  void tour.dismiss();
}

function onSkip(): void {
  void tour.skip();
}

function onBack(): void {
  if (prevStepId.value) tour.goTo(prevStepId.value);
}

function onNext(): void {
  if (!currentStep.value) return;
  if (isLastStep.value) {
    void tour.finish();
    return;
  }
  if (nextStepId.value) tour.goTo(nextStepId.value);
}
</script>

<template>
  <Popover
    ref="popoverRef"
    :dismissable="false"
    :close-on-escape="false"
    :pt="{
      root: { 'aria-label': 'Guided tour', 'aria-modal': 'false' },
    }"
    @hide="onPopoverHide"
  >
    <div
      v-if="currentStep"
      class="tour-card u-col u-gap-2"
      @keydown.esc.stop.prevent="onDismiss"
    >
      <div class="u-flex u-gap-2 tour-card__header">
        <h3 class="tour-card__title">{{ currentStep.title }}</h3>
        <span class="tour-card__count u-muted" aria-live="polite">
          Step {{ stepNumber }} of {{ stepCount }}
        </span>
      </div>
      <p class="tour-card__body">{{ currentStep.body }}</p>
      <div class="u-flex u-gap-2 tour-card__actions">
        <Button size="small" text label="Skip tour" @click="onSkip" />
        <span class="u-grow" />
        <Button
          size="small"
          text
          label="Back"
          :disabled="!canGoBack"
          @click="onBack"
        />
        <Button
          size="small"
          :label="isLastStep ? 'Done' : 'Next'"
          @click="onNext"
        />
      </div>
    </div>
  </Popover>
</template>

<style scoped>
.tour-card {
  width: min(21rem, calc(100vw - 2rem));
  max-width: 100%;
  color: var(--p-text-color, inherit);
}
.tour-card__header {
  align-items: baseline;
  justify-content: space-between;
}
.tour-card__title {
  margin: 0;
  font-size: 0.9375rem;
}
.tour-card__count {
  font-size: 0.75rem;
  white-space: nowrap;
}
.tour-card__body {
  margin: 0;
  font-size: 0.875rem;
  line-height: 1.4;
}
.tour-card__actions {
  align-items: center;
}
:global(.tour-highlight) {
  outline: 2px solid var(--p-primary-color, currentColor);
  outline-offset: 3px;
  border-radius: 6px;
}
</style>
