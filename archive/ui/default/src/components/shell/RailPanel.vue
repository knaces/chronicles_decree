<script setup lang="ts">
// One docked rail (left or right) as a vendor Tabs tab set: icon + label +
// badge count/live/dirty per tab, single instance per tab (all tab bodies stay
// mounted per side so switching tabs preserves state), declared-host window
// pop-out and rail moves, popped-out placeholder slot (title, Popped out,
// Focus, Dock), collapsed narrow icon rail mode with tooltips/counts, and the
// lazy SurfaceHost body per tab.
import { computed, reactive, watch } from 'vue';
import { useRoute } from 'vue-router';
import { Button, Message, Tab, TabList, Tabs, useToast } from 'openvue';
import {
  AngleDoubleLeftIcon,
  AngleDoubleRightIcon,
  AngleLeftIcon,
  AngleRightIcon,
  EyeIcon,
  InfoCircleIcon,
  SearchIcon,
  SortAltIcon,
  ThLargeIcon,
  WindowMaximizeIcon,
  WindowMinimizeIcon,
} from '@/design';
import { useChatStore, useJobsStore, useUiStateStore } from '@/stores';
import {
  canMoveSurfaceToRail,
  dockSurfaceWindow,
  focusSurfaceWindow,
  getSurface,
  moveSurfaceToRail,
  openSurfaceWindow,
  railSurfaces,
  resolveRailSurface,
} from '@/surfaces';
import type { SurfaceContext, SurfaceDefinition } from '@/surfaces';
import SurfaceHost from '@/surfaces/SurfaceHost.vue';
import { railIconKey, railSignals, railTabTooltip } from './rail-helpers';
import type { RailSignal } from './rail-helpers';

const props = defineProps<{
  side: 'left' | 'right';
  drawer?: boolean;
}>();

const emit = defineEmits<{ (e: 'collapse'): void }>();

const route = useRoute();
const ui = useUiStateStore();
const chat = useChatStore();
const jobs = useJobsStore();
const toast = useToast();

const ICONS = {
  party: ThLargeIcon,
  lore: SearchIcon,
  queue: SortAltIcon,
  notifications: InfoCircleIcon,
  media: EyeIcon,
  default: ThLargeIcon,
} as const;

const chatId = computed<string | undefined>(() => {
  const raw = route.params.id;
  return route.name === 'chat' && typeof raw === 'string' && raw.length > 0 ? raw : undefined;
});

const otherSide = computed<'left' | 'right'>(() => (props.side === 'left' ? 'right' : 'left'));

const options = computed<SurfaceDefinition[]>(() => railSurfaces(props.side));

const surfaceId = computed(() => {
  const stored = props.side === 'left' ? ui.layout.leftRailSurface : ui.layout.rightRailSurface;
  return resolveRailSurface(props.side, stored);
});

const compactKey = computed(() =>
  props.side === 'left' ? 'railCompactLeft' : 'railCompactRight',
);

const compactPref = computed<boolean>(() => {
  const prefs = ui.layout.workspacePrefs;
  return prefs !== undefined && prefs !== null && prefs[compactKey.value] === true;
});

const compact = computed<boolean>(() => !props.drawer && compactPref.value);

function setCompact(value: boolean): void {
  void ui.setWorkspacePref(compactKey.value, value);
}

interface RailTab {
  id: string;
  title: string;
  context: SurfaceContext;
  instanceKey: string;
  requiresChat: boolean;
  canWindow: boolean;
  canMove: boolean;
  popped: boolean;
  signal: RailSignal | undefined;
  tooltip: string;
  icon: typeof ThLargeIcon;
}

const signals = computed(() =>
  railSignals({
    partyMembers: chat.party?.members?.length ?? 0,
    starredNotes: chat.starred?.length ?? 0,
    queuedJobs: jobs.queuedJobs?.length ?? 0,
    activeJobs: jobs.activeCount ?? 0,
    images: chat.images?.length ?? 0,
    generating: chat.isGenerating === true,
    imageJobsActive: (chat.images ?? []).some(
      (image) => image.status === 'queued' || image.status === 'generating',
    ),
  }),
);

function contextFor(id: string): SurfaceContext {
  const base: SurfaceContext = { surfaceId: id };
  if (chatId.value) base.chatId = chatId.value;
  return base;
}

const tabs = computed<RailTab[]>(() => {
  const out: RailTab[] = [];
  for (const def of options.value) {
    const context = contextFor(def.id);
    const instanceKey = def.instanceKey(context);
    const requiresChat =
      def.contexts.length > 0 &&
      def.contexts.every((kind) => kind === 'chat') &&
      !chatId.value;
    const canWindow = def.hosts.includes('window') && def.selfDialog !== true;
    const popped =
      canWindow &&
      ui.openWindows.some(
        (record) =>
          record.surface === def.id &&
          record.instanceKey === instanceKey &&
          record.host === 'window' &&
          record.open !== false,
      );
    const signal = signals.value[def.id];
    const title = def.title(context);
    out.push({
      id: def.id,
      title,
      context,
      instanceKey,
      requiresChat,
      canWindow,
      canMove: canMoveSurfaceToRail(def.id, otherSide.value),
      popped,
      signal,
      tooltip: railTabTooltip(title, signal),
      icon: ICONS[railIconKey(def.id)],
    });
  }
  return out;
});

// Keep-alive per tab: a tab body mounts on first visit and then stays mounted
// (v-show switches visibility), so switching tabs preserves local state while
// hidden tabs never trigger initial loads/requests.
const visitedTabs = reactive(new Set<string>());
watch(
  surfaceId,
  (id) => {
    if (id) visitedTabs.add(id);
  },
  { immediate: true },
);
const mountedTabs = computed<RailTab[]>(() =>
  tabs.value.filter((tab) => visitedTabs.has(tab.id)),
);

const activeTab = computed<RailTab | undefined>(() =>
  tabs.value.find((tab) => tab.id === surfaceId.value) ?? tabs.value[0],
);

const activeDefinition = computed<SurfaceDefinition | undefined>(() =>
  getSurface(activeTab.value?.id ?? surfaceId.value),
);

const popOutLabel = computed(() => {
  const title = activeDefinition.value?.title(activeTab.value?.context) ?? 'panel';
  return `Open ${title} in a new window`;
});

const moveLabel = computed(() => {
  const title = activeDefinition.value?.title(activeTab.value?.context) ?? 'panel';
  return `Move ${title} to the ${otherSide.value} rail`;
});

const compactToggleLabel = computed(() =>
  compact.value ? `Expand ${props.side} rail` : `Collapse ${props.side} rail to icons`,
);

const collapseIcon = computed(() => (props.side === 'left' ? AngleLeftIcon : AngleRightIcon));
const collapseLabel = computed(() => `Close ${props.side} rail`);

function switchTab(value: string | number): void {
  if (typeof value === 'string' && value.length > 0 && value !== surfaceId.value) {
    void ui.setRailSurface(props.side, value);
  }
}

function switchCompactTab(value: string | number): void {
  if (typeof value !== 'string' || value.length === 0) return;
  if (value !== surfaceId.value) void ui.setRailSurface(props.side, value);
  setCompact(false);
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
  const tab = activeTab.value;
  const def = activeDefinition.value;
  if (!tab || !def || !tab.canWindow) return;
  const opened = openSurfaceWindow(def.id, tab.context);
  if (!opened) warnPopupBlocked();
}

function moveTab(): void {
  const tab = activeTab.value;
  if (!tab || !tab.canMove) return;
  moveSurfaceToRail(tab.id, otherSide.value);
}

function focusPopped(tab: RailTab): void {
  if (focusSurfaceWindow(tab.id, tab.instanceKey)) return;
  const reopened = openSurfaceWindow(tab.id, tab.context);
  if (!reopened) warnPopupBlocked();
}

function dockPopped(tab: RailTab): void {
  void dockSurfaceWindow(tab.id, tab.instanceKey);
}

function requiresChatTitle(tab: RailTab): string {
  return `Open a chat to use the ${tab.title} panel.`;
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
  <div class="rail-panel" :class="{ 'rail-panel--compact': compact }">
    <div v-if="!compact" class="rail-head u-col u-gap-1">
      <div class="u-flex u-gap-1 rail-head__row">
        <Tabs
          :value="surfaceId"
          class="rail-tabs u-grow"
          aria-label="Rail tabs"
          :pt="{ root: { style: 'min-width: 0; flex: 1 1 auto;' } }"
          @update:value="switchTab"
        >
          <TabList :pt="{ tabList: { style: 'flex-wrap: nowrap; gap: 0.1rem;' } }">
            <Tab
              v-for="tab in tabs"
              :key="tab.id"
              :value="tab.id"
              v-tooltip.bottom="tab.tooltip"
              :aria-label="tab.tooltip"
            >
              <span class="rail-tab">
                <component :is="tab.icon" width="14" height="14" aria-hidden="true" />
                <span class="rail-tab__label">{{ tab.title }}</span>
                <span
                  v-if="tab.signal && tab.signal.count > 0"
                  class="rail-tab__badge"
                  :aria-label="`${tab.signal.count} items`"
                >{{ tab.signal.count }}</span>
                <span
                  v-if="tab.signal?.live"
                  class="rail-tab__live"
                  role="img"
                  aria-label="Active"
                />
                <span
                  v-if="tab.signal?.dirty"
                  class="dirty-dot rail-tab__dirty"
                  role="img"
                  aria-label="Unsaved changes"
                />
              </span>
            </Tab>
          </TabList>
        </Tabs>
      </div>
      <div class="u-flex u-gap-1 rail-head__actions">
        <span class="u-grow"></span>
        <Button
          v-if="activeTab?.canWindow"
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
          v-if="activeTab?.canMove"
          text
          rounded
          size="small"
          :aria-label="moveLabel"
          v-tooltip.bottom="moveLabel"
          @click="moveTab"
        >
          <template #icon>
            <component :is="props.side === 'left' ? AngleRightIcon : AngleLeftIcon" />
          </template>
        </Button>
        <Button
          v-if="!props.drawer"
          text
          rounded
          size="small"
          :aria-label="compactToggleLabel"
          v-tooltip.bottom="compactToggleLabel"
          @click="setCompact(true)"
        >
          <template #icon>
            <component :is="props.side === 'left' ? AngleDoubleLeftIcon : AngleDoubleRightIcon" />
          </template>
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
    </div>

    <div v-else class="rail-compact u-col u-gap-2" role="group" :aria-label="`${props.side} rail icons`">
      <Tabs
        :value="surfaceId"
        class="rail-compact__tabs"
        aria-label="Rail tabs"
        :pt="{ root: { style: 'min-width: 0;' } }"
        @update:value="switchCompactTab"
      >
        <TabList :pt="{ tabList: { style: 'flex-direction: column; gap: 0.15rem;' } }">
          <Tab
            v-for="tab in tabs"
            :key="tab.id"
            :value="tab.id"
            v-tooltip.right="tab.tooltip"
            :aria-label="tab.tooltip"
            class="rail-compact__tab"
          >
            <span class="rail-compact__icon">
              <component :is="tab.icon" width="16" height="16" aria-hidden="true" />
              <span
                v-if="tab.signal && tab.signal.count > 0"
                class="rail-tab__badge"
                :aria-label="`${tab.signal.count} items`"
              >{{ tab.signal.count }}</span>
              <span v-if="tab.signal?.live" class="rail-tab__live" aria-hidden="true" />
              <span v-if="tab.signal?.dirty" class="dirty-dot rail-tab__dirty" aria-hidden="true" />
            </span>
          </Tab>
        </TabList>
      </Tabs>
      <Button
        text
        rounded
        size="small"
        :aria-label="compactToggleLabel"
        v-tooltip.right="compactToggleLabel"
        @click="setCompact(false)"
      >
        <template #icon><WindowMinimizeIcon /></template>
      </Button>
    </div>

    <div v-show="!compact" class="rail-body u-grow">
      <div
        v-for="tab in mountedTabs"
        v-show="tab.id === surfaceId"
        :key="`${tab.id}:${tab.instanceKey}`"
        class="rail-tab-panel u-col u-grow"
      >
        <Message
          v-if="tab.requiresChat"
          severity="info"
          :closable="false"
          style="margin: 0.75rem"
        >
          {{ requiresChatTitle(tab) }}
        </Message>
        <template v-else>
          <div
            v-if="tab.popped"
            class="u-col u-gap-2 rail-popped"
            role="status"
            aria-label="Popped out surface"
          >
            <strong>{{ tab.title }}</strong>
            <span class="u-muted">Popped out</span>
            <div class="u-flex u-gap-2">
              <Button label="Focus" size="small" @click="focusPopped(tab)" />
              <Button
                label="Dock"
                size="small"
                severity="secondary"
                outlined
                @click="dockPopped(tab)"
              />
            </div>
          </div>
          <div
            v-show="!tab.popped"
            class="rail-tab-body u-col u-grow"
          >
            <SurfaceHost :surface-id="tab.id" :context="tab.context" />
          </div>
        </template>
      </div>
      <Message
        v-if="tabs.length === 0"
        severity="warn"
        :closable="false"
        style="margin: 0.75rem"
      >
        No rail surfaces are declared for the {{ props.side }} rail.
      </Message>
    </div>
  </div>
</template>

<style scoped>
.rail-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
}
.rail-panel--compact {
  align-items: center;
  padding: 0.35rem 0.2rem;
}
.rail-head {
  flex: none;
  padding: 0.35rem 0.45rem;
  border-bottom: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25));
}
.rail-head__row {
  align-items: center;
  min-width: 0;
}
.rail-head__actions {
  align-items: center;
  flex-wrap: wrap;
}
.rail-tabs {
  min-width: 0;
}
.rail-tab {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  min-width: 0;
  font-size: 0.8rem;
}
.rail-tab__label {
  white-space: nowrap;
}
.rail-tab__badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 1.1rem;
  padding: 0 0.25rem;
  border-radius: 999px;
  background: var(--p-highlight-background, rgba(127, 127, 127, 0.2));
  font-size: 0.68rem;
  line-height: 1.1rem;
}
.rail-tab__live {
  display: inline-block;
  width: 0.4rem;
  height: 0.4rem;
  border-radius: 50%;
  background: var(--p-primary-color, #3b82f6);
  flex: none;
}
.rail-tab__dirty {
  width: 0.4rem;
  height: 0.4rem;
}
.rail-compact {
  align-items: center;
  min-height: 0;
  flex: 1 1 auto;
  overflow-y: auto;
}
.rail-compact__tab {
  min-width: 2.1rem;
  justify-content: center;
  padding: 0.35rem 0.25rem;
}
.rail-compact__icon {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.rail-compact__icon .rail-tab__badge {
  position: absolute;
  top: -0.55rem;
  right: -0.65rem;
  font-size: 0.6rem;
  min-width: 0.9rem;
  line-height: 0.9rem;
}
.rail-body {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}
.rail-tab-panel {
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}
.rail-tab-body {
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}
.rail-popped {
  padding: 0.75rem;
}
</style>
