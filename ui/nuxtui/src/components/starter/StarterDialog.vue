<script setup lang="ts">
// The guided start: who you play, what writes the replies, what the library
// starts with. It comes by itself on a new profile and can be opened again.
// Steps save when they are finished, so closing loses only what is typed, and
// the next start goes on at the first step that is neither done nor skipped.
// The library comes last, because its answer is what ends the asking; steps
// that belong before these three go to the front of STEPS.
import { computed, onMounted, ref, shallowReactive, watch } from 'vue';
import type { Component } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UStepper from '@nuxt/ui/components/Stepper.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import { icons } from '@/design/icons';
import { useCollectionsStore, useLibraryStore, useSettingsStore, useStarterStore, useUiStateStore } from '@/stores';
import StarterConnection from './StarterConnection.vue';
import StarterLibrary from './StarterLibrary.vue';
import StarterPersona from './StarterPersona.vue';
import type { StarterStep } from './step';

const library = useLibraryStore();
const settings = useSettingsStore();
const collections = useCollectionsStore();
const uiState = useUiStateStore();
const starter = useStarterStore();

interface Step {
  id: string;
  title: string;
  icon: string;
  body: Component;
  done: () => boolean;
}
const STEPS: readonly Step[] = [
  {
    id: 'persona',
    title: 'You',
    icon: icons.user,
    body: StarterPersona,
    done: () => collections.characters.some((sheet) => sheet.persona === true),
  },
  {
    id: 'connection',
    title: 'Connection',
    icon: icons.plug,
    body: StarterConnection,
    done: () => settings.chatConnections.length > 0,
  },
  { id: 'library', title: 'Library', icon: icons.book, body: StarterLibrary, done: () => !starter.pending },
];
const LAST = STEPS.length - 1;

/** What is there already is known, so the right step shows first. */
const ready = ref(false);
const active = ref(0);
const reached = ref(0);
const handles = shallowReactive<Record<string, StarterStep>>({});
let finishing = false;

const step = computed(() => STEPS[active.value]!);
const current = computed(() => handles[step.value.id]);
const busy = computed(() => current.value?.busy ?? false);
const typed = computed(() => Object.values(handles).some((each) => each.typed));
const items = computed(() =>
  STEPS.map(({ id, title, icon, done }, index) => ({
    value: id,
    title,
    icon: done() ? icons.check : icon,
    disabled: index > reached.value || (busy.value && index !== active.value),
  })),
);

function hold(id: string, body: unknown): void {
  // Null when another step shows; the step itself is kept.
  if (body) handles[id] = body as StarterStep;
}

function show(index: number): void {
  active.value = index;
  reached.value = Math.max(reached.value, index);
}

/** The first step from here on that is still open; the last one at the end. */
function firstOpen(from: number, skipped: readonly string[] = []): number {
  const index = STEPS.findIndex(({ id, done }, at) => at >= from && !done() && !skipped.includes(id));
  return index < 0 ? LAST : index;
}

watch(
  () => starter.open,
  async (open) => {
    ready.value = false;
    for (const id of Object.keys(handles)) delete handles[id];
    if (!open) return;
    finishing = false;
    await Promise.all([settings.ensureLoaded(), collections.ensureLoaded('characters')]);
    if (!starter.open) return;
    const first = firstOpen(0, starter.pending ? uiState.prefs.starterSkipped : []);
    // Opened again with nothing left to do: from the start, to look around.
    show(!starter.pending && first === LAST ? 0 : first);
    reached.value = starter.pending ? first : LAST;
    ready.value = true;
  },
  { immediate: true },
);
// The library was chosen in another window: what is being typed here stays.
watch(
  () => starter.pending,
  (pending) => {
    if (!pending && !finishing && typed.value) starter.start();
  },
  { flush: 'sync' },
);
onMounted(() => {
  void library.loadTemplates();
});

function goOn(): void {
  if (active.value === LAST) starter.close();
  else show(firstOpen(active.value + 1));
}

async function next(): Promise<void> {
  const handle = current.value;
  if (!handle || handle.busy || handle.blocked) return;
  finishing = active.value === LAST;
  const from = active.value;
  const finished = await handle.submit();
  if (finished && starter.open && active.value === from) goOn();
  else if (finished) starter.close();
  finishing = false;
}

function skip(): void {
  const { id, done } = step.value;
  const { starterSkipped } = uiState.prefs;
  if (!done() && !starterSkipped.includes(id)) void uiState.setPref('starterSkipped', [...starterSkipped, id]);
  goOn();
}
</script>

<template>
  <DialogContainer
    :open="starter.open && ready"
    title="Guided start"
    wide
    :dismissible="!busy"
    :unsaved="typed"
    @update:open="(open) => open || starter.close()"
  >
    <template #body>
      <form id="starter-form" data-starter class="flex min-w-0 flex-col gap-4 p-3" novalidate @submit.prevent="next">
        <UStepper
          aria-label="Steps"
          :items="items"
          :model-value="step.id"
          :linear="false"
          size="sm"
          :ui="{ trigger: 'touch-target touch-square', title: 'text-xs' }"
          @update:model-value="(id) => show(STEPS.findIndex((each) => each.id === id))"
        />
        <KeepAlive>
          <component :is="step.body" :key="step.id" :ref="(body: unknown) => hold(step.id, body)" />
        </KeepAlive>
      </form>
    </template>
    <template #footer>
      <div class="flex flex-wrap items-center justify-end gap-2 border-t border-default p-2">
        <UButton
          v-if="active > 0"
          data-starter-back
          type="button"
          label="Back"
          color="neutral"
          variant="ghost"
          class="touch-target max-sm:me-auto"
          :disabled="busy"
          @click="show(active - 1)"
        />
        <span data-starter-reason role="status" class="ms-auto text-xs text-muted max-sm:order-first max-sm:basis-full max-sm:text-end max-sm:empty:hidden">{{ busy ? '' : current?.blocked }}</span>
        <UButton
          v-if="current?.skip"
          data-starter-skip
          type="button"
          :label="current.skip"
          color="neutral"
          variant="outline"
          class="touch-target"
          :disabled="busy"
          @click="skip"
        />
        <UButton
          data-starter-submit
          type="submit"
          form="starter-form"
          class="touch-target"
          :label="current?.label ?? 'Next'"
          :loading="busy"
          :disabled="!current || busy || current.blocked !== ''"
        />
      </div>
    </template>
  </DialogContainer>
</template>
