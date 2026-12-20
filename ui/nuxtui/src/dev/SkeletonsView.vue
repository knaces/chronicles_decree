<script setup lang="ts">
// Dev-only skeleton gallery (phase 1 sub-scope 1.8). Presentational demo of
// every container/skeleton variant plus tokens and footer states for visual
// audit in light/dark. No stores, sync, or router imports; demo data and open
// state are local literals/refs. Theme buttons use the sanctioned color-mode
// bridge only. The route is registered under import.meta.env.DEV in
// src/app/router.ts and is absent from production builds.
import { computed, ref } from 'vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import { applyColorMode } from '@/app/color-mode';
import AppContainer from '@/components/container/AppContainer.vue';
import AppTopBar from '@/components/container/AppTopBar.vue';
import ContainerFooter from '@/components/container/ContainerFooter.vue';
import DetailEmpty from '@/components/container/DetailEmpty.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import DraggableDialog from '@/components/container/DraggableDialog.vue';
import EditorShell from '@/components/container/EditorShell.vue';
import ListPane from '@/components/container/ListPane.vue';
import PanelRegion from '@/components/container/PanelRegion.vue';
import SplitPaneLayout from '@/components/container/SplitPaneLayout.vue';
import type {
  PaneDescriptor,
  SurfaceTab,
  TopBarMenuItem,
} from '@/components/container/types';
import { icons } from '@/design/icons';
import GalleryPane from './GalleryPane.vue';
import GallerySection from './GallerySection.vue';

// --- Theme buttons (color-mode bridge only) ---------------------------------

const appliedTheme = ref<'light' | 'dark' | null>(null);

function setTheme(theme: 'light' | 'dark'): void {
  applyColorMode(theme);
  appliedTheme.value = theme;
}

// --- Tokens / type scale ----------------------------------------------------

const surfaceSwatches = [
  { id: 'default', label: 'bg-default', className: 'bg-default' },
  { id: 'muted', label: 'bg-muted', className: 'bg-muted' },
  { id: 'elevated', label: 'bg-elevated', className: 'bg-elevated' },
  { id: 'accented', label: 'bg-accented', className: 'bg-accented' },
  { id: 'inverted', label: 'bg-inverted', className: 'bg-inverted' },
] as const;

const semanticBadges = [
  { label: 'Primary', color: 'primary' },
  { label: 'Secondary', color: 'secondary' },
  { label: 'Success', color: 'success' },
  { label: 'Info', color: 'info' },
  { label: 'Warning', color: 'warning' },
  { label: 'Error', color: 'error' },
] as const;

// --- AppTopBar ---------------------------------------------------------------

const lastMenuAction = ref('None');

function noteMenuAction(label: string): void {
  lastMenuAction.value = label;
}

const topBarMenuItems: TopBarMenuItem[] = [
  { type: 'label', label: 'Destinations' },
  { label: 'Chats', onSelect: () => noteMenuAction('Chats') },
  { label: 'Library', icon: icons.search, onSelect: () => noteMenuAction('Library') },
  { label: 'Connections', icon: icons.settings, onSelect: () => noteMenuAction('Connections') },
  { type: 'separator' },
  { label: 'New chat', icon: icons.plus, onSelect: () => noteMenuAction('New chat') },
  {
    label: 'Help and shortcuts',
    icon: icons.circleHelp,
    children: [
      {
        label: 'Keyboard shortcuts',
        icon: icons.command,
        onSelect: () => noteMenuAction('Keyboard shortcuts'),
      },
      {
        label: 'Restore windows',
        icon: icons.refreshCw,
        onSelect: () => noteMenuAction('Restore windows'),
      },
    ],
  },
];

// --- AppContainer variants ---------------------------------------------------

const containerRows = [
  'Lantern District archive',
  'The Glass Harbor',
  'Mara Vance',
  'Ashfall Keep',
  'Night Market heist',
];

const pageTabs: SurfaceTab[] = [
  { id: 'all', label: 'All' },
  { id: 'recent', label: 'Recent' },
  { id: 'starred', label: 'Starred' },
];
const pageActiveTab = ref('all');

const windowTabs: SurfaceTab[] = [
  { id: 'party', label: 'Party' },
  { id: 'lore', label: 'Lore' },
];
const windowActiveTab = ref('party');
const windowContainerNote = ref('Window variant chrome sample.');

function onWindowBack(): void {
  windowContainerNote.value = 'Back control emitted.';
}
function onWindowClose(): void {
  windowContainerNote.value = 'Close control emitted.';
}
function onWindowPopout(): void {
  windowContainerNote.value = 'Pop out control emitted.';
}

// --- PanelRegion states ------------------------------------------------------

const panelTwoTabs: SurfaceTab[] = [
  { id: 'scene', label: 'Scene', icon: icons.activity },
  { id: 'cast', label: 'Cast', icon: icons.user },
];
const panelTwoActive = ref('scene');
const panelTwoWidth = ref(280);
const panelTwoCollapsed = ref(false);

const panelOverflowTabs: SurfaceTab[] = [
  { id: 'scene', label: 'Scene', icon: icons.activity },
  { id: 'cast', label: 'Cast', icon: icons.user },
  { id: 'lore', label: 'Lore', icon: icons.search },
  { id: 'promptbook', label: 'Promptbook', icon: icons.settings },
];
const panelOverflowActive = ref('scene');
const panelOverflowWidth = ref(300);
const overflowActiveLabel = computed(
  () => panelOverflowTabs.find((tab) => tab.id === panelOverflowActive.value)?.label ?? 'Scene',
);
const panelPoppedNote = ref('Focus or dock the popped panel.');

// --- Dialogs -----------------------------------------------------------------

const modalOpen = ref(false);
const draggableModalOpen = ref(false);
const slideoverLeftOpen = ref(false);
const slideoverRightOpen = ref(false);
const standaloneDragOpen = ref(false);

// --- SplitPaneLayout ---------------------------------------------------------

const twoPanes = ref<PaneDescriptor[]>([
  { id: 'characters', title: 'Characters', minWidth: 140, maxWidth: 360 },
  { id: 'detail', title: 'Detail', minWidth: 140, maxWidth: 360 },
]);
const twoWidths = ref<number[]>([200, 260]);

function onTwoResize(payload: { index: number; widths: number[] }): void {
  twoWidths.value = payload.widths;
}
function onTwoCollapse(payload: { index: number; collapsed: boolean }): void {
  twoPanes.value = twoPanes.value.map((pane, index) =>
    index === payload.index ? { ...pane, collapsed: payload.collapsed } : pane,
  );
}

const threePanes = ref<PaneDescriptor[]>([
  { id: 'records', title: 'Records', minWidth: 140, maxWidth: 320 },
  { id: 'editor', title: 'Editor', minWidth: 140, maxWidth: 360, collapsed: true },
  { id: 'preview', title: 'Preview', minWidth: 140, maxWidth: 320 },
]);
const threeWidths = ref<number[]>([170, 190, 170]);

function onThreeResize(payload: { index: number; widths: number[] }): void {
  threeWidths.value = payload.widths;
}
function onThreeCollapse(payload: { index: number; collapsed: boolean }): void {
  threePanes.value = threePanes.value.map((pane, index) =>
    index === payload.index ? { ...pane, collapsed: payload.collapsed } : pane,
  );
}

// --- ListPane ----------------------------------------------------------------

type ListRowRole = 'party' | 'npc';

interface ListRow {
  id: string;
  name: string;
  role: ListRowRole;
}

const listFilterOptions = [
  { id: 'all', label: 'All' },
  { id: 'party', label: 'Party' },
  { id: 'npc', label: 'NPCs' },
] as const;
type ListFilter = (typeof listFilterOptions)[number]['id'];

const listFilter = ref<ListFilter>('all');
const listSearch = ref<string>('');
const selectedListRow = ref<string | null>(null);

const listRows: ListRow[] = [
  { id: 'c1', name: 'Mara Vance', role: 'party' },
  { id: 'c2', name: 'Tobias Reed', role: 'party' },
  { id: 'c3', name: 'Ivy Chen', role: 'npc' },
  { id: 'c4', name: 'The Lamplighter', role: 'npc' },
  { id: 'c5', name: 'Sister Aline', role: 'npc' },
  { id: 'c6', name: 'Corin Ashby', role: 'party' },
  { id: 'c7', name: 'Night Market Broker', role: 'npc' },
  { id: 'c8', name: 'Captain Rourke', role: 'npc' },
  { id: 'c9', name: 'Elsie Ward', role: 'party' },
  { id: 'c10', name: 'The Archivist', role: 'npc' },
  { id: 'c11', name: 'Jules Park', role: 'party' },
];

const filteredListRows = computed(() => {
  const query = String(listSearch.value).trim().toLowerCase();
  return listRows.filter((row) => {
    if (listFilter.value !== 'all' && row.role !== listFilter.value) return false;
    if (query.length === 0) return true;
    return row.name.toLowerCase().includes(query);
  });
});

// --- EditorShell states ------------------------------------------------------

const editorTabs: SurfaceTab[] = [
  { id: 'basics', label: 'Basics' },
  { id: 'prompt', label: 'Prompt' },
];
const editorTab = ref('basics');
const cleanEditorName = ref<string>('Mara Vance');
const dirtyEditorName = ref<string>('Mara Vance (edited)');
const errorEditorName = ref<string>('');
const dirtyEditorNote = ref('');
</script>

<template>
  <main
    data-view="skeletons"
    class="min-h-dvh overflow-y-auto bg-default px-4 py-6 text-default sm:px-6 sm:py-8"
  >
    <header class="mx-auto flex w-full max-w-6xl flex-wrap items-start justify-between gap-4">
      <div class="flex min-w-0 flex-col gap-1">
        <h1 class="text-heading text-highlighted">Skeleton gallery</h1>
        <p class="text-compact text-muted">
          Dev-only design audit for ui/nuxtui container skeletons. This route is excluded from
          production builds.
        </p>
      </div>
      <div class="flex shrink-0 items-center gap-2" role="group" aria-label="Color mode">
        <UButton
          :icon="icons.sun"
          label="Light"
          color="neutral"
          :variant="appliedTheme === 'light' ? 'soft' : 'ghost'"
          class="min-h-11"
          :aria-pressed="appliedTheme === 'light' ? 'true' : 'false'"
          data-theme-light
          @click="setTheme('light')"
        />
        <UButton
          :icon="icons.moon"
          label="Dark"
          color="neutral"
          :variant="appliedTheme === 'dark' ? 'soft' : 'ghost'"
          class="min-h-11"
          :aria-pressed="appliedTheme === 'dark' ? 'true' : 'false'"
          data-theme-dark
          @click="setTheme('dark')"
        />
      </div>
    </header>

    <div class="mx-auto mt-8 flex w-full max-w-6xl flex-col gap-10">
      <GallerySection
        id="gallery-tokens"
        title="Tokens and type scale"
        hint="Semantic surfaces, text tokens, type scale, status colors, and 44px targets."
      >
        <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div class="flex flex-col gap-2 rounded-md border border-default bg-default p-3">
            <span class="text-meta font-medium text-highlighted">Surfaces</span>
            <div class="grid grid-cols-2 gap-2">
              <div
                v-for="swatch in surfaceSwatches"
                :key="swatch.id"
                class="flex min-h-11 items-center rounded border border-default px-2"
                :class="swatch.className"
              >
                <span
                  class="text-meta"
                  :class="swatch.id === 'inverted' ? 'text-inverted' : 'text-muted'"
                >
                  {{ swatch.label }}
                </span>
              </div>
            </div>
          </div>

          <div class="flex flex-col gap-1 rounded-md border border-default bg-elevated p-3">
            <span class="text-meta font-medium text-highlighted">Text tokens</span>
            <p class="text-control text-highlighted">text-highlighted</p>
            <p class="text-control text-default">text-default</p>
            <p class="text-control text-muted">text-muted</p>
            <p class="text-control text-dimmed">text-dimmed</p>
            <p class="rounded bg-inverted px-2 py-1 text-control text-inverted">text-inverted</p>
          </div>

          <div class="flex flex-col gap-1 rounded-md border border-default bg-elevated p-3">
            <span class="text-meta font-medium text-highlighted">Type scale</span>
            <span class="text-meta text-muted">text-meta - metadata</span>
            <span class="text-compact text-muted">text-compact - compact chrome</span>
            <span class="text-control text-default">text-control - controls</span>
            <span class="text-body text-default">text-body - reading body</span>
            <span class="text-heading-sm text-highlighted">text-heading-sm</span>
            <span class="text-heading text-highlighted">text-heading</span>
            <span class="text-heading-lg text-highlighted">text-heading-lg</span>
          </div>

          <div class="flex flex-col gap-2 rounded-md border border-default bg-elevated p-3">
            <span class="text-meta font-medium text-highlighted">Status colors and focus</span>
            <div class="flex flex-wrap gap-1.5">
              <UBadge
                v-for="badge in semanticBadges"
                :key="badge.color"
                :label="badge.label"
                :color="badge.color"
                variant="subtle"
                size="sm"
              />
            </div>
            <p class="mt-1 text-meta text-muted">
              Focus-visible rings come from semantic components; touch targets use min-h-11.
            </p>
            <div class="flex flex-wrap gap-2">
              <UButton label="Primary action" size="sm" class="min-h-11" />
              <UButton label="Neutral action" color="neutral" variant="soft" size="sm" class="min-h-11" />
            </div>
          </div>
        </div>
      </GallerySection>

      <GallerySection
        id="gallery-top-bar"
        title="AppTopBar"
        hint="Brand, global menu dropdown placeholder, and status/profile clusters."
      >
        <div class="overflow-hidden rounded-md border border-default">
          <AppTopBar :menu-items="topBarMenuItems">
            <template #status>
              <UBadge label="Online" color="success" variant="subtle" size="sm" />
            </template>
            <template #profile>
              <UButton
                :icon="icons.user"
                label="admin"
                color="neutral"
                variant="ghost"
                size="sm"
                class="min-h-11"
              />
            </template>
          </AppTopBar>
        </div>
        <p class="text-meta text-muted">Last menu selection: {{ lastMenuAction }}</p>
      </GallerySection>

      <GallerySection
        id="gallery-containers"
        title="AppContainer variants"
        hint="Page, panel, dialog, and window chrome with tabs, actions, body, and footer combinations."
      >
        <div class="grid gap-4 lg:grid-cols-2">
          <div class="flex h-72 min-w-0 flex-col overflow-hidden rounded-md border border-default">
            <AppContainer
              variant="page"
              title="Chats"
              :tabs="pageTabs"
              :active-tab="pageActiveTab"
              @update:active-tab="pageActiveTab = $event"
            >
              <template #context>42 conversations, 3 pinned</template>
              <template #actions>
                <UButton :icon="icons.plus" label="New chat" size="sm" class="min-h-11" />
              </template>
              <template #body>
                <div class="flex flex-col gap-2 p-3">
                  <p class="text-control text-highlighted">Recent conversations</p>
                  <p class="text-compact text-muted">
                    {{ pageActiveTab }} tab placeholder body. Sized to scroll inside the single
                    container scroll region.
                  </p>
                  <div
                    v-for="row in containerRows"
                    :key="row"
                    class="flex min-h-11 items-center rounded-md border border-default px-3 text-compact text-default"
                  >
                    {{ row }}
                  </div>
                </div>
              </template>
              <template #footer>
                <ContainerFooter>
                  <UButton label="Export" color="neutral" variant="ghost" size="sm" class="min-h-11" />
                  <UButton label="Open chat" color="primary" variant="soft" size="sm" class="min-h-11" />
                </ContainerFooter>
              </template>
            </AppContainer>
          </div>

          <div class="flex h-72 min-w-0 flex-col overflow-hidden rounded-md border border-default">
            <AppContainer variant="panel" title="Scene overview">
              <template #context>Docked panel chrome with pop-out and close</template>
              <template #actions>
                <UButton label="Inspect" color="neutral" variant="soft" size="sm" class="min-h-11" />
              </template>
              <template #body>
                <div class="flex flex-col gap-2 p-3">
                  <p class="text-control text-highlighted">Lantern District</p>
                  <p class="text-compact text-muted">
                    The rain has not let up since dusk. Three lamps are out along the canal.
                  </p>
                  <p class="text-compact text-muted">
                    Placeholder body for panel chrome; pop-out and close controls default on.
                  </p>
                </div>
              </template>
              <template #footer>
                <ContainerFooter>
                  <UButton
                    :icon="icons.refreshCw"
                    label="Refresh"
                    color="neutral"
                    variant="ghost"
                    size="sm"
                    class="min-h-11"
                  />
                </ContainerFooter>
              </template>
            </AppContainer>
          </div>

          <div class="flex h-72 min-w-0 flex-col overflow-hidden rounded-md border border-default">
            <AppContainer variant="dialog" title="Rename chat">
              <template #actions>
                <UBadge label="Dialog variant" color="neutral" variant="subtle" size="sm" />
              </template>
              <template #body>
                <div class="flex flex-col gap-2 p-3">
                  <p class="text-control text-highlighted">Rename the saved conversation.</p>
                  <p class="text-compact text-muted">
                    Inline dialog chrome; overlay dialogs use DialogContainer over UModal.
                  </p>
                </div>
              </template>
              <template #footer>
                <ContainerFooter>
                  <UButton label="Cancel" color="neutral" variant="ghost" size="sm" class="min-h-11" />
                  <UButton label="Save" color="primary" variant="solid" size="sm" class="min-h-11" />
                </ContainerFooter>
              </template>
            </AppContainer>
          </div>

          <div class="flex h-72 min-w-0 flex-col overflow-hidden rounded-md border border-default">
            <AppContainer
              variant="window"
              title="Cast"
              :tabs="windowTabs"
              :active-tab="windowActiveTab"
              :back="true"
              :closable="true"
              :allow-popout="true"
              @update:active-tab="windowActiveTab = $event"
              @back="onWindowBack"
              @close="onWindowClose"
              @popout="onWindowPopout"
            >
              <template #actions>
                <UBadge label="Window variant" color="neutral" variant="subtle" size="sm" />
              </template>
              <template #body>
                <div class="flex flex-col gap-2 p-3">
                  <p class="text-control text-highlighted">{{ windowActiveTab }} tab</p>
                  <p class="text-compact text-muted">{{ windowContainerNote }}</p>
                </div>
              </template>
              <template #footer>
                <ContainerFooter>
                  <UButton
                    :icon="icons.refreshCw"
                    label="Reload window"
                    color="neutral"
                    variant="ghost"
                    size="sm"
                    class="min-h-11"
                  />
                </ContainerFooter>
              </template>
            </AppContainer>
          </div>
        </div>
      </GallerySection>

      <GallerySection
        id="gallery-panels"
        title="PanelRegion"
        hint="Expanded inline tabs, overflow menu for more than three tabs, collapsed zero width, and popped placeholder tile."
      >
        <div class="grid gap-4 lg:grid-cols-2">
          <div
            class="flex h-64 min-w-0 overflow-hidden rounded-md border border-default bg-muted"
            data-panel-sample="expanded-inline"
          >
            <PanelRegion
              side="left"
              :tabs="panelTwoTabs"
              :active-id="panelTwoActive"
              :width="panelTwoWidth"
              :collapsed="panelTwoCollapsed"
              @update:active-id="panelTwoActive = $event"
              @update:width="panelTwoWidth = $event"
              @toggle-collapse="panelTwoCollapsed = true"
            >
              <div class="flex min-h-0 min-w-0 flex-1 flex-col gap-2 p-3">
                <p class="text-control text-highlighted">
                  {{ panelTwoActive === 'scene' ? 'Scene' : 'Cast' }} tab body
                </p>
                <p class="text-compact text-muted">
                  Width {{ panelTwoWidth }}px. Drag the edge handle or collapse the panel from its
                  header.
                </p>
              </div>
            </PanelRegion>
            <div
              class="flex min-w-0 flex-1 items-center justify-center p-4 text-center text-compact text-muted"
            >
              <div v-if="panelTwoCollapsed" class="flex flex-col items-center gap-2">
                <span>Collapsed state: body hidden at width 0.</span>
                <UButton
                  label="Expand sample"
                  color="neutral"
                  variant="soft"
                  size="sm"
                  class="min-h-11"
                  @click="panelTwoCollapsed = false"
                />
              </div>
              <span v-else>Workspace content sits beside the docked panel.</span>
            </div>
          </div>

          <div
            class="flex h-64 min-w-0 overflow-hidden rounded-md border border-default bg-muted"
            data-panel-sample="expanded-overflow"
          >
            <PanelRegion
              side="right"
              :tabs="panelOverflowTabs"
              :active-id="panelOverflowActive"
              :width="panelOverflowWidth"
              @update:active-id="panelOverflowActive = $event"
              @update:width="panelOverflowWidth = $event"
            >
              <div class="flex min-h-0 min-w-0 flex-1 flex-col gap-2 p-3">
                <p class="text-control text-highlighted">{{ overflowActiveLabel }} tab body</p>
                <p class="text-compact text-muted">
                  Four tabs collapse into the overflow menu. Width {{ panelOverflowWidth }}px.
                </p>
              </div>
            </PanelRegion>
            <div class="flex min-w-0 flex-1 items-center justify-center p-4 text-compact text-muted">
              Workspace content sits beside the right panel.
            </div>
          </div>

          <div
            class="flex h-44 min-w-0 items-center gap-3 overflow-hidden rounded-md border border-default bg-muted p-3"
            data-panel-sample="collapsed"
          >
            <PanelRegion
              side="left"
              :tabs="panelTwoTabs"
              :active-id="panelTwoActive"
              :width="panelTwoWidth"
              collapsed
            />
            <p class="min-w-0 text-compact text-muted">
              Collapsed state: the region renders a zero-width strip and hides its body.
            </p>
          </div>

          <div
            class="flex h-44 min-w-0 items-center gap-3 overflow-hidden rounded-md border border-default bg-muted p-3"
            data-panel-sample="popped"
          >
            <PanelRegion
              side="right"
              :tabs="panelTwoTabs"
              :active-id="panelTwoActive"
              :width="panelTwoWidth"
              popped
              @focus="panelPoppedNote = 'Focus requested for the popped panel.'"
              @dock="panelPoppedNote = 'Dock requested; the panel returns inline.'"
            />
            <p class="min-w-0 text-compact text-muted">{{ panelPoppedNote }}</p>
          </div>
        </div>
      </GallerySection>

      <GallerySection
        id="gallery-dialogs"
        title="DialogContainer and DraggableDialog"
        hint="Modal and slideover open samples, draggable and not, plus the standalone draggable dialog."
      >
        <div class="flex flex-wrap gap-2">
          <UButton
            label="Open modal"
            :icon="icons.settings"
            color="neutral"
            variant="soft"
            size="sm"
            class="min-h-11"
            data-open-modal
            @click="modalOpen = true"
          />
          <UButton
            label="Open draggable modal"
            :icon="icons.dragHandle"
            color="neutral"
            variant="soft"
            size="sm"
            class="min-h-11"
            data-open-draggable-modal
            @click="draggableModalOpen = true"
          />
          <UButton
            label="Open left slideover"
            :icon="icons.chevronLeft"
            color="neutral"
            variant="soft"
            size="sm"
            class="min-h-11"
            data-open-slideover-left
            @click="slideoverLeftOpen = true"
          />
          <UButton
            label="Open right slideover"
            :icon="icons.chevronRight"
            color="neutral"
            variant="soft"
            size="sm"
            class="min-h-11"
            data-open-slideover-right
            @click="slideoverRightOpen = true"
          />
          <UButton
            label="Open DraggableDialog"
            :icon="icons.dragHandle"
            color="neutral"
            variant="soft"
            size="sm"
            class="min-h-11"
            data-open-draggable-dialog
            @click="standaloneDragOpen = true"
          />
        </div>
        <p class="text-meta text-muted">
          Open samples are overlays with local state; close them from the title bar, footer buttons,
          or Escape.
        </p>

        <DialogContainer
          v-model:open="modalOpen"
          mode="modal"
          title="Edit scene"
          :closable="true"
          :dismissible="true"
          :draggable="false"
        >
          <template #actions>
            <UBadge label="Modal" color="neutral" variant="subtle" size="sm" />
          </template>
          <template #body>
            <div class="flex flex-col gap-2 p-3">
              <p class="text-control text-highlighted">Update the scene title and summary.</p>
              <p class="text-compact text-muted">
                Modal chrome keeps focus trap, Escape close, and dismiss behavior from UModal.
              </p>
            </div>
          </template>
          <template #footer>
            <ContainerFooter>
              <UButton
                label="Cancel"
                color="neutral"
                variant="ghost"
                size="sm"
                class="min-h-11"
                @click="modalOpen = false"
              />
              <UButton
                label="Save"
                color="primary"
                variant="solid"
                size="sm"
                class="min-h-11"
                @click="modalOpen = false"
              />
            </ContainerFooter>
          </template>
        </DialogContainer>

        <DialogContainer
          v-model:open="draggableModalOpen"
          mode="modal"
          draggable
          title="Edit scene (draggable)"
          :closable="true"
          :dismissible="true"
        >
          <template #actions>
            <UBadge label="Draggable modal" color="neutral" variant="subtle" size="sm" />
          </template>
          <template #body>
            <div class="flex flex-col gap-2 p-3">
              <p class="text-control text-highlighted">Drag the title bar to reposition.</p>
              <p class="text-compact text-muted">
                Position resets to centered on open and clamps to the viewport; dragging is disabled
                on touch or narrow viewports.
              </p>
            </div>
          </template>
          <template #footer>
            <ContainerFooter>
              <UButton
                label="Close"
                color="neutral"
                variant="soft"
                size="sm"
                class="min-h-11"
                @click="draggableModalOpen = false"
              />
            </ContainerFooter>
          </template>
        </DialogContainer>

        <DialogContainer
          v-model:open="slideoverLeftOpen"
          mode="slideover"
          side="left"
          title="Filters"
          :closable="true"
          :dismissible="true"
        >
          <template #actions>
            <UBadge label="Slideover left" color="neutral" variant="subtle" size="sm" />
          </template>
          <template #body>
            <div class="flex flex-col gap-2 p-3">
              <p class="text-control text-highlighted">Narrow filter panel.</p>
              <p class="text-compact text-muted">
                Slideover chrome is edge-anchored; draggable is modal-only.
              </p>
            </div>
          </template>
          <template #footer>
            <ContainerFooter>
              <UButton
                label="Done"
                color="primary"
                variant="soft"
                size="sm"
                class="min-h-11"
                @click="slideoverLeftOpen = false"
              />
            </ContainerFooter>
          </template>
        </DialogContainer>

        <DialogContainer
          v-model:open="slideoverRightOpen"
          mode="slideover"
          side="right"
          title="Activity"
          :closable="true"
          :dismissible="true"
        >
          <template #actions>
            <UBadge label="Slideover right" color="neutral" variant="subtle" size="sm" />
          </template>
          <template #body>
            <div class="flex flex-col gap-2 p-3">
              <p class="text-control text-highlighted">Active jobs and recent writes.</p>
              <p class="text-compact text-muted">Right-side slideover open sample.</p>
            </div>
          </template>
          <template #footer>
            <ContainerFooter>
              <UButton
                label="Done"
                color="primary"
                variant="soft"
                size="sm"
                class="min-h-11"
                @click="slideoverRightOpen = false"
              />
            </ContainerFooter>
          </template>
        </DialogContainer>

        <DraggableDialog
          v-model:open="standaloneDragOpen"
          title="Move this dialog"
          :closable="true"
          :dismissible="true"
        >
          <template #actions>
            <UBadge label="DraggableDialog" color="neutral" variant="subtle" size="sm" />
          </template>
          <template #body>
            <div class="flex flex-col gap-2 p-3">
              <p class="text-control text-highlighted">Standalone draggable modal surface.</p>
              <p class="text-compact text-muted">
                The title bar is the drag handle; interactive title-bar controls remain clickable.
              </p>
            </div>
          </template>
          <template #footer>
            <ContainerFooter>
              <UButton
                label="Close"
                color="neutral"
                variant="soft"
                size="sm"
                class="min-h-11"
                @click="standaloneDragOpen = false"
              />
            </ContainerFooter>
          </template>
        </DraggableDialog>
      </GallerySection>

      <GallerySection
        id="gallery-splits"
        title="SplitPaneLayout"
        hint="Two and three pane splits with drag sliders, per-pane collapse, and one collapsed pane."
      >
        <div class="grid gap-4 lg:grid-cols-2">
          <div class="flex h-64 min-w-0 flex-col gap-2" data-split-sample="two-pane">
            <span class="text-meta text-muted">Two panes</span>
            <div class="flex min-h-0 flex-1 overflow-hidden rounded-md border border-default bg-default">
              <SplitPaneLayout
                :panes="twoPanes"
                :widths="twoWidths"
                @resize="onTwoResize"
                @collapse="onTwoCollapse"
              >
                <template #pane-0="{ pane, collapse }">
                  <GalleryPane
                    :title="pane.title ?? 'Pane 1'"
                    body="List of characters in this chat."
                    @collapse="collapse()"
                  />
                </template>
                <template #pane-1="{ pane, collapse }">
                  <GalleryPane
                    :title="pane.title ?? 'Pane 2'"
                    body="Detail editor for the selected record."
                    @collapse="collapse()"
                  />
                </template>
              </SplitPaneLayout>
            </div>
          </div>

          <div class="flex h-64 min-w-0 flex-col gap-2" data-split-sample="three-pane-collapsed">
            <span class="text-meta text-muted">Three panes with the middle pane collapsed</span>
            <div class="flex min-h-0 flex-1 overflow-hidden rounded-md border border-default bg-default">
              <SplitPaneLayout
                :panes="threePanes"
                :widths="threeWidths"
                @resize="onThreeResize"
                @collapse="onThreeCollapse"
              >
                <template #pane-0="{ pane, collapse }">
                  <GalleryPane
                    :title="pane.title ?? 'Pane 1'"
                    body="Records list."
                    @collapse="collapse()"
                  />
                </template>
                <template #pane-2="{ pane, collapse }">
                  <GalleryPane
                    :title="pane.title ?? 'Pane 3'"
                    body="Preview and metadata."
                    @collapse="collapse()"
                  />
                </template>
              </SplitPaneLayout>
            </div>
          </div>
        </div>
      </GallerySection>

      <GallerySection
        id="gallery-lists"
        title="ListPane and DetailEmpty"
        hint="List pane with actions, search, filters, rows and internal scroll; text-only empty detail state."
      >
        <div class="flex flex-wrap gap-4">
          <div class="h-80 w-72 overflow-hidden rounded-md border border-default" data-list-sample>
            <ListPane title="Characters" :icon="icons.user" class="h-full">
              <template #actions>
                <UButton
                  :icon="icons.plus"
                  label="New"
                  size="sm"
                  color="primary"
                  variant="soft"
                  class="min-h-11"
                />
              </template>
              <template #search>
                <UInput
                  v-model="listSearch"
                  :icon="icons.search"
                  placeholder="Search characters"
                  size="sm"
                  class="w-full min-h-11"
                  aria-label="Search characters"
                />
              </template>
              <template #filters>
                <div class="flex flex-wrap gap-1">
                  <UButton
                    v-for="option in listFilterOptions"
                    :key="option.id"
                    :label="option.label"
                    size="xs"
                    color="neutral"
                    :variant="listFilter === option.id ? 'soft' : 'ghost'"
                    class="min-h-11"
                    :aria-pressed="listFilter === option.id ? 'true' : 'false'"
                    @click="listFilter = option.id"
                  />
                </div>
              </template>
              <template #rows>
                <ul class="flex flex-col gap-1">
                  <li v-for="row in filteredListRows" :key="row.id">
                    <UButton
                      block
                      color="neutral"
                      :variant="selectedListRow === row.id ? 'soft' : 'ghost'"
                      class="min-h-11 justify-start"
                      :aria-pressed="selectedListRow === row.id ? 'true' : 'false'"
                      @click="selectedListRow = row.id"
                    >
                      <span class="flex min-w-0 flex-1 items-center justify-between gap-2">
                        <span class="min-w-0 truncate text-left text-highlighted">{{ row.name }}</span>
                        <span class="shrink-0 text-meta text-muted">
                          {{ row.role === 'party' ? 'Party' : 'NPC' }}
                        </span>
                      </span>
                    </UButton>
                  </li>
                </ul>
                <p v-if="filteredListRows.length === 0" class="p-2 text-compact text-muted">
                  No characters match this filter.
                </p>
              </template>
            </ListPane>
          </div>

          <div
            class="flex h-40 min-w-56 flex-1 flex-col overflow-hidden rounded-md border border-default bg-default"
            data-detail-empty-sample
          >
            <DetailEmpty text="Select a character to inspect its sheet." />
          </div>
        </div>
      </GallerySection>

      <GallerySection
        id="gallery-editors"
        title="EditorShell and FormFooter"
        hint="Clean, dirty, and inline-error footer states over a record editor body."
      >
        <div class="grid gap-4 lg:grid-cols-3">
          <div class="flex h-80 min-w-0 flex-col overflow-hidden rounded-md border border-default">
            <EditorShell
              title="Character sheet"
              :tabs="editorTabs"
              :active-tab="editorTab"
              :dirty="false"
              :saving="false"
              :save-disabled="false"
              @update:active-tab="editorTab = $event"
            >
              <template #body>
                <div class="flex max-w-2xl flex-col gap-3 p-3">
                  <label class="flex flex-col gap-1">
                    <span class="text-meta text-muted">Name</span>
                    <UInput v-model="cleanEditorName" placeholder="Character name" aria-label="Name" class="min-h-11" />
                  </label>
                  <p class="text-compact text-muted">
                    Clean state: Save stays visible but disabled until a field changes; Cancel is
                    hidden.
                  </p>
                </div>
              </template>
              <template #status>
                <span class="text-meta text-muted">No unsaved changes</span>
              </template>
            </EditorShell>
          </div>

          <div class="flex h-80 min-w-0 flex-col overflow-hidden rounded-md border border-default">
            <EditorShell
              title="Character sheet"
              :dirty="true"
              :saving="false"
              :save-disabled="false"
              :destructive="{ id: 'delete', label: 'Delete' }"
              @save="dirtyEditorNote = 'Save requested.'"
              @cancel="dirtyEditorNote = 'Cancel requested.'"
              @destructive="dirtyEditorNote = 'Delete requested.'"
            >
              <template #body>
                <div class="flex max-w-2xl flex-col gap-3 p-3">
                  <label class="flex flex-col gap-1">
                    <span class="text-meta text-muted">Name</span>
                    <UInput v-model="dirtyEditorName" placeholder="Character name" aria-label="Name" class="min-h-11" />
                  </label>
                  <p class="text-compact text-muted">
                    Dirty state: Save is highlighted, Cancel appears, and the destructive action is
                    separated to the far right.
                  </p>
                </div>
              </template>
              <template #status>
                <span class="text-meta text-muted">{{ dirtyEditorNote || 'Unsaved changes pending' }}</span>
              </template>
            </EditorShell>
          </div>

          <div class="flex h-80 min-w-0 flex-col overflow-hidden rounded-md border border-default">
            <EditorShell title="Character sheet" :dirty="true" :error="'A character name is required.'">
              <template #body>
                <div class="flex max-w-2xl flex-col gap-3 p-3">
                  <label class="flex flex-col gap-1">
                    <span class="text-meta text-muted">Name</span>
                    <UInput
                      v-model="errorEditorName"
                      placeholder="Required"
                      aria-label="Name"
                      class="min-h-11"
                    />
                  </label>
                  <p class="text-compact text-muted">
                    Inline error state: the footer shows the alert above the Save and Cancel row.
                  </p>
                </div>
              </template>
            </EditorShell>
          </div>
        </div>
      </GallerySection>
    </div>
  </main>
</template>
