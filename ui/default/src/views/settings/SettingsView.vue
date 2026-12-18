<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  defineComponent,
  h,
  nextTick,
  ref,
  shallowRef,
  watch,
} from 'vue';
import type { Component } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Button, Message, PanelMenu, Select, Skeleton } from 'openvue';
import type { MenuItem } from 'openvue/menuitem';
import { useSessionStore } from '@/stores';
import { useMediaQuery } from '@/composables/useMediaQuery';
import { useViewState } from '@/composables/useViewState';
import { usePageLeaveGuard } from '@/composables/usePageLeaveGuard';
import PageTopbar from '@/components/shell/PageTopbar.vue';
import SettingsGuardDialog from '@/components/settings/SettingsGuardDialog.vue';
import {
  resolveSettingsTab,
  settingsGroupsFor,
  settingsTab,
  settingsTabPath,
} from '@/components/settings/settings-helpers';
import type { SettingsTabSlug } from '@/components/settings/settings-helpers';

// Settings IA shell (functional spec section 7): grouped engine/admin
// navigation (Behavior, Generation, Data, Info, Admin), admin gating, and
// fallback redirect for unknown/unauthorized tabs to the first visible page.
// Top-level pages (Connections, Quick replies, Profile, Account, Users) are
// separate routes. Each page is a lazy async chunk kept alive per tab so local
// state/drafts survive tab switches; scroll position is remembered per tab
// slug. A persistent top-right close control and route-leave dirty guard
// protect drafts across settings pages.

const PAGE_LOADERS: Record<SettingsTabSlug, () => Promise<{ default: Component }>> = {
  defaults: () => import('./pages/DefaultsPage.vue'),
  compression: () => import('./pages/CompressionPage.vue'),
  scroll: () => import('./pages/ScrollPage.vue'),
  roles: () => import('./pages/RolesPage.vue'),
  queue: () => import('./pages/QueuePage.vue'),
  images: () => import('./pages/ImagesPage.vue'),
  regex: () => import('./pages/RegexPage.vue'),
  shared: () => import('./pages/SharedPage.vue'),
  about: () => import('./pages/AboutPage.vue'),
  debug: () => import('./pages/DebugPage.vue'),
  system: () => import('./pages/SystemPage.vue'),
  'compression-server': () => import('./pages/CompressionServerPage.vue'),
  companion: () => import('./pages/CompanionPage.vue'),
  backup: () => import('./pages/BackupPage.vue'),
  audit: () => import('./pages/AuditPage.vue'),
};

const SettingsPageSkeleton = defineComponent({
  name: 'SettingsPageSkeleton',
  setup() {
    return () =>
      h(
        'div',
        {
          class: 'u-col u-gap-2',
          role: 'status',
          'aria-busy': 'true',
          'aria-live': 'polite',
          style: 'padding: 0.25rem 0',
        },
        [
          h('span', { class: 'u-sr-only' }, 'Loading settings page...'),
          h('div', { class: 'u-col u-gap-2', 'aria-hidden': 'true' }, [
            h(Skeleton, { width: '40%', height: '1.4rem', borderRadius: '8px' }),
            h(Skeleton, { width: '100%', height: '6rem', borderRadius: '8px' }),
            h(Skeleton, { width: '85%', height: '1rem', borderRadius: '8px' }),
          ]),
        ],
      );
  },
});

const SettingsPageLoadError = defineComponent({
  name: 'SettingsPageLoadError',
  render: () => null,
});

function pageErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message;
  if (typeof error === 'string' && error.length > 0) return error;
  return 'The settings page failed to load.';
}

const props = withDefaults(
  defineProps<{
    /** Render inside the shell overlay above the mounted workspace. */
    overlay?: boolean;
    initialTab?: string;
  }>(),
  { overlay: false, initialTab: '' },
);

const emit = defineEmits<{ (e: 'close'): void }>();

const route = useRoute();
const router = useRouter();
const session = useSessionStore();
const narrow = useMediaQuery('(max-width: 760px)');

const overlayTab = ref<SettingsTabSlug>(
  resolveSettingsTab(props.initialTab || 'defaults', session.isAdmin).tab,
);
const rawTab = computed(() => (props.overlay ? overlayTab.value : route.params.tab));
const resolved = computed(() => resolveSettingsTab(rawTab.value, session.isAdmin));
const activeTab = computed<SettingsTabSlug>(() => resolved.value.tab);
const activeDef = computed(() => settingsTab(activeTab.value));
const groups = computed(() => settingsGroupsFor(session.isAdmin));

const scrollEl = ref<HTMLElement | null>(null);
const scrollByTab = new Map<SettingsTabSlug, number>();
// Per-tab scroll positions persist in UI state (ui.surfaces settings).
const settingsView = useViewState<{ scroll: Record<string, number> }>({
  kind: 'surface',
  surfaceId: 'settings',
  defaults: { scroll: {} },
  debounceMs: 250,
});
const pageErrors = ref<Partial<Record<SettingsTabSlug, string>>>({});
const pageVersions = ref<Partial<Record<SettingsTabSlug, number>>>({});
// Bound the KeepAlive cache: each tab keeps its own page instance (local
// drafts/state survive tab switches), and retries use a fresh key so a failed
// page is never reused while old cache entries stay bounded.
const PAGE_CACHE_MAX = 8;

function saveScroll(slug: SettingsTabSlug): void {
  const el = scrollEl.value;
  if (!el) return;
  scrollByTab.set(slug, el.scrollTop);
  settingsView.state.value.scroll[slug] = el.scrollTop;
}

function restoreScroll(slug: SettingsTabSlug): void {
  const el = scrollEl.value;
  if (!el || activeTab.value !== slug) return;
  const persisted = settingsView.state.value.scroll[slug];
  const value = scrollByTab.get(slug) ?? (typeof persisted === 'number' ? persisted : 0);
  scrollByTab.set(slug, value);
  el.scrollTop = value;
}

function onPaneScroll(): void {
  saveScroll(activeTab.value);
}

function createAsyncPage(slug: SettingsTabSlug): Component {
  const loader = PAGE_LOADERS[slug];
  return defineAsyncComponent({
    loader: async () => {
      const mod = await loader();
      if (activeTab.value === slug) {
        // Restore once the resolved page has rendered (best-effort when the
        // async chunk lands after the tab switch).
        void nextTick(() => {
          void nextTick(() => restoreScroll(slug));
        });
      }
      return mod;
    },
    loadingComponent: SettingsPageSkeleton,
    errorComponent: SettingsPageLoadError,
    delay: 0,
    onError: (error, _retry, fail) => {
      pageErrors.value[slug] = pageErrorMessage(error);
      fail();
    },
  });
}

function buildPages(): Record<SettingsTabSlug, Component> {
  const pages = {} as Record<SettingsTabSlug, Component>;
  for (const slug of Object.keys(PAGE_LOADERS) as SettingsTabSlug[]) {
    pages[slug] = createAsyncPage(slug);
  }
  return pages;
}

const pageComponents = shallowRef<Record<SettingsTabSlug, Component>>(buildPages());
const pageComponent = computed<Component>(() => pageComponents.value[activeTab.value]);
const pageKey = computed<string>(
  () => `${activeTab.value}:${pageVersions.value[activeTab.value] ?? 0}`,
);
const pageError = computed<string | null>(() => pageErrors.value[activeTab.value] ?? null);

function retryPage(slug: SettingsTabSlug): void {
  delete pageErrors.value[slug];
  pageVersions.value = { ...pageVersions.value, [slug]: (pageVersions.value[slug] ?? 0) + 1 };
  pageComponents.value = { ...pageComponents.value, [slug]: createAsyncPage(slug) };
}

watch(activeTab, async (next, prev) => {
  if (prev) saveScroll(prev);
  await nextTick();
  restoreScroll(next);
});

const narrowOptions = computed(() => {
  const out: Array<{ label: string; value: SettingsTabSlug }> = [];
  for (const group of groups.value) {
    for (const tab of group.tabs) {
      out.push({ label: `${group.label}: ${tab.label}`, value: tab.slug });
    }
  }
  return out;
});

function navigateTab(value: string | null | undefined): void {
  const target = resolveSettingsTab(value ?? '', session.isAdmin).tab;
  if (props.overlay) {
    overlayTab.value = target;
    return;
  }
  void router.push(settingsTabPath(target));
}

// Vendor PanelMenu model: one root group per settings group, one command item
// per visible (admin-gated) tab. Groups start expanded and keep collapse state.
const expandedGroups = ref<Record<string, boolean>>({});
const navModel = computed<MenuItem[]>(() =>
  groups.value.map((group) => ({
    key: group.id,
    label: group.label,
    items: group.tabs.map((tab) => ({
      key: tab.slug,
      label: tab.label,
      command: () => navigateTab(tab.slug),
      class: tab.slug === activeTab.value ? 'settings-nav-item--active' : undefined,
    })),
  })),
);

watch(
  groups,
  (list) => {
    const next = { ...expandedGroups.value };
    for (const group of list) {
      if (!(group.id in next)) next[group.id] = true;
    }
    expandedGroups.value = next;
  },
  { immediate: true },
);

function onExpandedKeys(keys: Record<string, boolean>): void {
  expandedGroups.value = keys;
}

watch(
  resolved,
  (value) => {
    if (!value.redirect) return;
    if (props.overlay) {
      overlayTab.value = value.tab;
      return;
    }
    void router.replace(settingsTabPath(value.tab));
  },
  { immediate: true },
);

// --- Close/back + route-leave dirty guard ----------------------------------

const {
  guardOpen,
  guardBusy,
  guardError,
  guardActionLabel,
  guardSummaries,
  closePage: closeSettings,
  saveAndContinue: guardSave,
  discardAndContinue: guardDiscard,
  stay: guardStay,
} = usePageLeaveGuard({
  close: () => {
    if (props.overlay) {
      emit('close');
      return;
    }
    void router.push('/');
  },
  closeLabel: 'Closing settings',
  leaveLabel: 'Leaving settings',
  skipRouteLeave: props.overlay,
});

defineExpose({ requestClose: closeSettings });
</script>

<template>
  <div class="settings-view">
    <aside class="settings-nav u-col u-gap-3" aria-label="Settings navigation">
      <div v-if="narrow" class="u-col u-gap-1">
        <label for="settings-tab-select" class="u-muted" style="font-size: 0.8rem">Settings page</label>
        <Select
          input-id="settings-tab-select"
          :model-value="activeTab"
          :options="narrowOptions"
          option-label="label"
          option-value="value"
          style="width: 100%"
          @update:model-value="navigateTab"
        />
      </div>
      <PanelMenu
        v-else
        class="settings-nav-menu"
        :model="navModel"
        :expanded-keys="expandedGroups"
        aria-label="Settings sections"
        :pt="{
          root: { style: 'border: 0; background: transparent; padding: 0; gap: 0.35rem;' },
          panel: { style: 'background: transparent;' },
          header: { style: 'padding: 0.2rem 0.3rem;' },
          headerContent: { style: 'padding: 0.1rem 0;' },
          headerLabel: { style: 'font-size: 0.74rem; text-transform: uppercase; letter-spacing: 0.04em;' },
          itemLink: { style: 'padding: 0.3rem 0.55rem; font-size: 0.88rem;' },
        }"
        @update:expanded-keys="onExpandedKeys"
      />
      <div class="settings-nav-spacer"></div>
    </aside>

    <main class="settings-pane u-col">
      <PageTopbar
        :title="activeDef.label"
        :description="activeDef.description"
        :loading="resolved.redirect"
        close-label="Close settings"
        @close="closeSettings"
      />

      <div
        ref="scrollEl"
        class="settings-main u-col u-gap-3 u-grow u-scroll-y"
        aria-label="Settings content"
        @scroll.passive="onPaneScroll"
      >
        <div v-if="resolved.redirect" class="u-col u-gap-2" aria-busy="true" aria-label="Loading settings">
          <Skeleton width="40%" height="1.4rem" />
          <Skeleton width="100%" height="6rem" border-radius="8px" />
        </div>
        <template v-else>
          <div v-if="pageError" class="u-col u-gap-2" role="alert">
            <Message severity="error" :closable="false">
              Could not load {{ activeDef.label }}: {{ pageError }}
            </Message>
            <div>
              <Button label="Retry" size="small" @click="retryPage(activeTab)" />
            </div>
          </div>
          <KeepAlive :max="PAGE_CACHE_MAX">
            <component :is="pageComponent" :key="pageKey" v-if="!pageError" />
          </KeepAlive>
        </template>
      </div>
    </main>

    <SettingsGuardDialog
      :visible="guardOpen"
      :summaries="guardSummaries"
      :action-label="guardActionLabel"
      :busy="guardBusy"
      :error="guardError"
      @save="guardSave"
      @discard="guardDiscard"
      @stay="guardStay"
    />
  </div>
</template>

<style scoped>
.settings-view {
  display: grid;
  grid-template-columns: minmax(11rem, 14rem) minmax(0, 1fr);
  gap: 1rem;
  height: 100%;
  min-height: 0;
  padding: 0.75rem;
  box-sizing: border-box;
}
@media (max-width: 760px) {
  .settings-view {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr);
  }
}
.settings-nav {
  min-height: 0;
  overflow-y: auto;
  padding-right: 0.5rem;
  border-right: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25));
}
.settings-nav-menu :deep(.settings-nav-item--active) {
  background: var(--p-highlight-background, rgba(127, 127, 127, 0.16));
  border-radius: 6px;
  font-weight: 600;
}
.settings-nav > * {
  flex: 0 0 auto;
}
.settings-nav-spacer {
  flex: 1 1 auto;
}
.settings-group-title {
  margin: 0;
  font-size: 0.74rem;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.settings-nav-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
}
.settings-nav-link {
  display: block;
  padding: 0.35rem 0.55rem;
  border-radius: 6px;
  border: 1px solid transparent;
  color: inherit;
  text-decoration: none;
  font-size: 0.9rem;
  min-height: 2rem;
  box-sizing: border-box;
}
.settings-nav-link:hover {
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.1));
}
.settings-nav-link--active {
  background: var(--p-highlight-background, rgba(127, 127, 127, 0.16));
  border-color: var(--p-content-border-color, rgba(127, 127, 127, 0.25));
  font-weight: 600;
}
.settings-pane {
  min-width: 0;
  min-height: 0;
}
.settings-main {
  padding-bottom: 1rem;
}
</style>
