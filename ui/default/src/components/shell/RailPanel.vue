<script setup lang="ts">
// One docked rail panel (left or right): surface switcher, pop-out to a real
// browser window, popped-out placeholder slot (Focus/Dock), collapse control,
// and the lazy SurfaceHost body.
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { Button, Message, Select, useToast } from 'openvue';
import { AngleLeftIcon, AngleRightIcon, WindowMaximizeIcon } from '@/design';
import { useUiStateStore } from '@/stores';
import {
  dockSurfaceWindow,
  focusSurfaceWindow,
  getSurface,
  openSurfaceWindow,
  railSurfaces,
  resolveRailSurface,
} from '@/surfaces';
import type { SurfaceContext } from '@/surfaces';
import SurfaceHost from '@/surfaces/SurfaceHost.vue';

const props = defineProps<{
  side: 'left' | 'right';
  drawer?: boolean;
}>();

const emit = defineEmits<{ (e: 'collapse'): void }>();

const route = useRoute();
const ui = useUiStateStore();
const toast = useToast();

const chatId = computed<string | undefined>(() => {
  const raw = route.params.id;
  return route.name === 'chat' && typeof raw === 'string' && raw.length > 0 ? raw : undefined;
});

const options = computed(() => railSurfaces(props.side));

const surfaceId = computed(() => {
  const stored = props.side === 'left' ? ui.layout.leftRailSurface : ui.layout.rightRailSurface;
  return resolveRailSurface(props.side, stored);
});

const definition = computed(() => getSurface(surfaceId.value));

const context = computed<SurfaceContext>(() => {
  const base: SurfaceContext = { surfaceId: surfaceId.value };
  if (chatId.value) base.chatId = chatId.value;
  return base;
});

const instanceKey = computed(
  () => definition.value?.instanceKey(context.value) ?? 'profile',
);

const requiresChat = computed(() => {
  const def = definition.value;
  if (!def) return false;
  return def.contexts.length > 0 && def.contexts.every((kind) => kind === 'chat') && !chatId.value;
});

const canWindow = computed(() => {
  const def = definition.value;
  return !!def && def.hosts.includes('window') && !def.selfDialog;
});

const poppedRecord = computed(() => {
  const def = definition.value;
  if (!def || !def.hosts.includes('window')) return null;
  return (
    ui.openWindows.find(
      (record) =>
        record.surface === def.id &&
        record.instanceKey === instanceKey.value &&
        record.host === 'window',
    ) ?? null
  );
});

const surfaceChoices = computed(() =>
  options.value.map((def) => ({
    label: def.title(context.value),
    value: def.id,
  })),
);

const collapseIcon = computed(() => (props.side === 'left' ? AngleLeftIcon : AngleRightIcon));
const collapseLabel = computed(() => `Collapse ${props.side} rail`);
const popOutLabel = computed(() => {
  const title = definition.value?.title(context.value) ?? 'panel';
  return `Open ${title} in a new window`;
});

function switchSurface(value: unknown): void {
  if (typeof value === 'string' && value.length > 0) {
    void ui.setRailSurface(props.side, value);
  }
}

function warnPopupBlocked(): void {
  toast.add({
    severity: 'warn',
    summary: 'Popup blocked',
    detail: 'Allow popups for this site to open the surface in its own window.',
    life: 4000,
  });
}

function popOut(): void {
  const opened = openSurfaceWindow(surfaceId.value, context.value);
  if (!opened) warnPopupBlocked();
}

function focusPopped(): void {
  if (focusSurfaceWindow(surfaceId.value, instanceKey.value)) return;
  const reopened = openSurfaceWindow(surfaceId.value, context.value);
  if (!reopened) warnPopupBlocked();
}

function dockPopped(): void {
  void dockSurfaceWindow(surfaceId.value, instanceKey.value);
}

function collapse(): void {
  if (props.drawer) {
    emit('collapse');
    return;
  }
  void ui.setRailOpen(props.side, false);
}
</script>

<template>
  <div class="u-col u-grow rail-panel">
    <div class="rail-head u-flex u-gap-1">
      <Select
        :modelValue="surfaceId"
        :options="surfaceChoices"
        optionLabel="label"
        optionValue="value"
        size="small"
        aria-label="Rail surface"
        class="u-grow"
        style="min-width: 0"
        @update:modelValue="switchSurface"
      />
      <Button
        v-if="canWindow"
        text
        rounded
        size="small"
        :aria-label="popOutLabel"
        v-tooltip.bottom="popOutLabel"
        @click="popOut"
      >
        <template #icon><WindowMaximizeIcon /></template>
      </Button>
      <Button
        text
        rounded
        size="small"
        :aria-label="collapseLabel"
        v-tooltip.bottom="collapseLabel"
        @click="collapse"
      >
        <template #icon><component :is="collapseIcon" /></template>
      </Button>
    </div>

    <div class="rail-body u-grow">
      <Message v-if="!definition" severity="warn" :closable="false" style="margin: 0.75rem">
        Unknown surface "{{ surfaceId }}".
      </Message>
      <Message
        v-else-if="requiresChat"
        severity="info"
        :closable="false"
        style="margin: 0.75rem"
      >
        Open a chat to use the {{ definition.title(context) }} panel.
      </Message>
      <div v-else-if="poppedRecord" class="u-col u-gap-2" style="padding: 0.75rem">
        <strong>{{ definition.title(context) }}</strong>
        <span class="u-muted">Popped out</span>
        <div class="u-flex u-gap-2">
          <Button label="Focus" size="small" @click="focusPopped" />
          <Button label="Dock" size="small" severity="secondary" outlined @click="dockPopped" />
        </div>
      </div>
      <SurfaceHost v-else :surface-id="surfaceId" :context="context" />
    </div>
  </div>
</template>

<style scoped>
.rail-panel {
  height: 100%;
  min-height: 0;
  overflow: hidden;
}
.rail-head {
  align-items: center;
  padding: 0.5rem;
  border-bottom: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25));
}
.rail-body {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}
</style>
