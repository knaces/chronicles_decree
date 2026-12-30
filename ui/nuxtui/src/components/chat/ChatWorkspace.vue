<script setup lang="ts">
// Chat workspace frame (/chat/:id): symmetric left/right PanelRegions over the
// single surface registry (tab bodies are the registered surfaces, lazily
// mounted per visited tab and kept alive across tab switch/collapse/popout so
// dock restores state), center column (selection bar ->
// Stale banner -> single-scroll ChatTimeline -> ChatComposer),
// deduped live-region announcements for generation start/finish/fail, and
// chat timeline hotkeys dispatched from the shared shortcut registry.
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import type { ComponentPublicInstance } from 'vue';
import { useElementSize, useResizeObserver } from '@vueuse/core';
import { useToast } from '@nuxt/ui/composables/useToast';
import UButton from '@nuxt/ui/components/Button.vue';
import USlideover from '@nuxt/ui/components/Slideover.vue';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';
import FloatingPanelWindow from '@/components/container/FloatingPanel.vue';
import PanelRegion from '@/components/container/PanelRegion.vue';
import SplitPaneLayout from '@/components/container/SplitPaneLayout.vue';
import { draggedTab, endTabDrag, startTabDrag } from '@/components/container/panel-tabs';
import type { PaneDescriptor, SurfaceTab } from '@/components/container/types';
import ChatPanelBody from '@/components/chat/ChatPanelBody.vue';
import ChatBackground from '@/components/chat/ChatBackground.vue';
import ChatComposer from '@/components/chat/ChatComposer.vue';
import ChatSelectionBar from '@/components/chat/ChatSelectionBar.vue';
import ChatTimeline from '@/components/chat/ChatTimeline.vue';
import StaleBanner from '@/components/chat/StaleBanner.vue';
import { modalDialogOpen } from '@/app/hotkeys';
import { useChatPanelDrawer, restoreClosedDrawerFocus } from '@/components/chat/chat-panel-drawer';
import { useChatSearch } from '@/composables/chat-search';
import { useWantedPanel } from '@/composables/wanted-field';
import { panelTabFor, useChatWorkspacePanels } from '@/composables/chatWorkspace';
import { useHotkeys } from '@/composables/hotkeys';
import { provideViewDisplay } from '@/composables/view-display';
import { provideViewExpressions } from '@/composables/view-expressions';
import { provideViewAvatars } from '@/composables/view-avatars';
import { provideInternetPictures } from '@/composables/view-internet-pictures';
import { provideViewMacros } from '@/composables/view-macros';
import { useLiveAnnouncement } from '@/composables/use-live-announcement';
import { DEDUPE_CAP, markBounded, pruneAbsent } from '@/shared/dedupe';
import { PANEL_MIN_WIDTH, PANEL_MAX_WIDTH, useChatStore, useChatWorkspaceStore } from '@/stores';
import type { ChatPanelSide, FloatingPanel, PanelLayout } from '@/stores';

const props = defineProps<{ chatId: string }>();

const chat = useChatStore();
provideViewMacros();
provideViewAvatars();
provideViewExpressions();
provideInternetPictures();
provideViewDisplay();
useWantedPanel();
const workspace = useChatWorkspaceStore();
/** How much page color lies between a background picture and the text. */
const veil = ref(0);
const panelsApi = useChatWorkspacePanels();
const toast = useToast();

const {
  isNarrow,
  drawerSide,
  openDrawer,
  closeDrawer,
} = useChatPanelDrawer();
const panelSides: readonly ChatPanelSide[] = ['left', 'right'];

interface TimelineHandle {
  jumpToLatest?: () => void;
  stepTurn?: (delta: -1 | 1) => void;
  stepVariant?: (delta: -1 | 1) => void;
  /** Capability exposed by ChatTimeline so navigation shortcuts stay inert. */
  hasTurns?: boolean;
  canStepVariant?: (delta: -1 | 1) => boolean;
}

const timelineRef = ref<TimelineHandle | null>(null);

// --- Panels ---------------------------------------------------------------

const panels = computed(() => workspace.panelsFor(props.chatId));
/** Tabs shown as windows over the chat. A phone has no room for them: there they are tabs. */
const floating = computed(() => (isNarrow.value ? [] : panelsApi.floatingShown(props.chatId)));
const isFloating = (id: string): boolean => floating.value.some((panel) => panel.id === id);
/** A side without the tabs that float. */
function dockedLayout(side: ChatPanelSide): PanelLayout {
  const layout = panels.value[side];
  const tabs = layout.tabs.filter((id) => !isFloating(id));
  const active = layout.active !== null && tabs.includes(layout.active) ? layout.active : (tabs[0] ?? null);
  return { ...layout, tabs, active };
}
const left = computed(() => dockedLayout('left'));
const right = computed(() => dockedLayout('right'));
const dockedTabs = (side: ChatPanelSide): SurfaceTab[] =>
  panelsApi.sideTabs(props.chatId, side).filter((tab) => !isFloating(tab.id));
const leftTabs = computed(() => dockedTabs('left'));
const rightTabs = computed(() => dockedTabs('right'));
const popped = (layout: PanelLayout): boolean =>
  layout.active !== null && workspace.panelSurfacePopped(props.chatId, layout.active);
const leftPopped = computed(() => popped(left.value));
const rightPopped = computed(() => popped(right.value));

// One visited list per chat: retain a surface when assignment moves between sides.
const visited = ref<string[]>([]);
function syncVisited(): void {
  const windows = floating.value.map(({ id }) => id);
  const allowed = new Set([...left.value.tabs, ...right.value.tabs, ...windows]);
  const next = visited.value.filter((id) => allowed.has(id));
  for (const layout of [left.value, right.value]) {
    if (layout.active && allowed.has(layout.active) && !next.includes(layout.active)) next.push(layout.active);
  }
  next.push(...windows.filter((id) => !next.includes(id)));
  visited.value = next;
}

watch(() => props.chatId, (_id, previousId) => {
  visited.value = [];
  syncVisited();
  if (previousId !== undefined) closeDrawer({ restoreFocus: false });
}, { immediate: true });

watch([() => left.value.tabs.join('|'), () => left.value.active,
  () => right.value.tabs.join('|'), () => right.value.active,
  () => floating.value.map(({ id }) => id).join('|')], syncVisited);

watch(isNarrow, (narrow, wasNarrow) => {
  if (!narrow) closeDrawer({ restoreFocus: wasNarrow === true });
}, { immediate: true });

// Desktop layout is vendor-owned. At the exact md threshold the center has
// 318px after the two 224px minima and two 1px handles.
const panes = computed<PaneDescriptor[]>(() => [
  { id: 'left', title: 'left panel', minWidth: PANEL_MIN_WIDTH, maxWidth: PANEL_MAX_WIDTH, collapsed: left.value.collapsed },
  { id: 'center', title: 'chat', flex: true, minWidth: 318 },
  { id: 'right', title: 'right panel', minWidth: PANEL_MIN_WIDTH, maxWidth: PANEL_MAX_WIDTH, collapsed: right.value.collapsed },
]);
const widths = computed(() => [left.value.width, 0, right.value.width]);

function onSplitResize({ index, widths: next }: { index: number; widths: number[] }): void {
  if (index !== 0 && index !== 2) return;
  const side = index === 0 ? 'left' : 'right';
  const paneIndex = index;
  if (!panelLayoutFor(side).collapsed && next[paneIndex] !== undefined) {
    onPanelWidth(side, next[paneIndex]);
  }
}

function onSplitCollapse({ index, collapsed }: { index: number; collapsed: boolean }): void {
  if (index !== 0 && index !== 2) return;
  const side = index === 0 ? 'left' : 'right';
  if (panelLayoutFor(side).collapsed !== collapsed) onTogglePanel(side);
}

// The center never leaves its pane: narrow stacks it in front. Side regions
// move between the splitter pane and the drawer; Teleport moves their actual
// DOM nodes, not component instances. Moving a node resets its scroll, so the
// panel body's position is taken before the move and put back once it shows
// (approximate: the content reflows at the new width).
const desktopTargets = reactive<Record<ChatPanelSide, HTMLElement | null>>({ left: null, right: null });
const drawerTargets = reactive<Record<ChatPanelSide, HTMLElement | null>>({ left: null, right: null });
const bodyTargets = reactive<Record<ChatPanelSide, HTMLElement | null>>({ left: null, right: null });
const floatingWindows = reactive<Record<string, FloatingTargets | null>>({});
const panelRegions = reactive<Record<ChatPanelSide, { footerTarget: HTMLElement | null } | null>>({ left: null, right: null });

const movedScroll: Partial<Record<ChatPanelSide, number>> = {};
watch([isNarrow, () => left.value.collapsed, () => right.value.collapsed], () => {
  for (const side of panelSides) {
    const body = bodyTargets[side];
    if (body && body.clientHeight > 0) movedScroll[side] = body.scrollTop;
  }
});
useResizeObserver(() => [bodyTargets.left, bodyTargets.right], () => {
  for (const side of panelSides) {
    const body = bodyTargets[side];
    const top = movedScroll[side];
    if (top === undefined || !body || body.clientHeight === 0) continue;
    delete movedScroll[side];
    body.scrollTop = top;
    // The move plays the folding of every part again, so the height is right only
    // after that. Animations that never end, such as a scroll bar's, do not count.
    const folding = (body.getAnimations?.({ subtree: true }) ?? []).filter(
      (animation) => animation.timeline === document.timeline && animation.effect?.getComputedTiming().endTime !== Infinity,
    );
    if (folding.length > 0) {
      void Promise.allSettled(folding.map((animation) => animation.finished)).then(() => (body.scrollTop = top));
    }
  }
});

function elementTarget(target: Element | ComponentPublicInstance | null): HTMLElement | null {
  return target instanceof HTMLElement ? target : null;
}
function regionTarget(side: ChatPanelSide): HTMLElement | null {
  return isNarrow.value ? drawerTargets[side] : desktopTargets[side];
}
const mountedSides = computed(() => panelSides.filter((side) => regionTarget(side)));
/** Where a surface shows: its window once that is there, else its side. */
function surfaceTargets(id: string): { body: HTMLElement | null; footer: HTMLElement | null } {
  const window = isFloating(id) ? floatingWindows[id] : null;
  if (window?.bodyTarget) return { body: window.bodyTarget, footer: window.footerTarget };
  const side = surfaceSide(id);
  return { body: bodyTargets[side], footer: panelRegions[side]?.footerTarget ?? null };
}
const mountedVisited = computed(() => visited.value.filter((id) => surfaceTargets(id).body));
function surfaceSide(id: string): ChatPanelSide {
  return panels.value.left.tabs.includes(id) ? 'left' : 'right';
}
function panelVisible(side: ChatPanelSide): boolean {
  return isNarrow.value ? drawerSide.value === side : !panelLayoutFor(side).collapsed;
}
function surfaceActive(id: string): boolean {
  if (isFloating(id)) return true;
  const side = surfaceSide(id);
  return panelVisible(side) && panelLayoutFor(side).active === id && !drawerPoppedFor(side);
}

// --- Windows over the chat --------------------------------------------------

type FloatingTargets = { bodyTarget: HTMLElement | null; footerTarget: HTMLElement | null };
const root = ref<HTMLElement | null>(null);
const { width: rootWidth, height: rootHeight } = useElementSize(root);
const bounds = computed(() => ({ width: rootWidth.value, height: rootHeight.value }));
/** In a fixed order: the front one is on top by z-index, as moving its element would lose its scroll. */
const floatingInOrder = computed(() =>
  floating.value.map((box, index) => ({ box, z: index + 1 })).sort((a, b) => (a.box.id < b.box.id ? -1 : 1)),
);
const floatingLabel = (id: string): string => panelTabFor(id, props.chatId)?.label ?? 'Panel';

const FLOAT_SIZE = { width: 380, height: 440 };
const FLOAT_GAP = 16;
/** Beside the panel it came from, each a little lower than the one before. */
function onFloat(side: ChatPanelSide, id: string): void {
  const layout = panelLayoutFor(side);
  const panelWidth = layout.collapsed ? 44 : layout.width;
  const x = side === 'left' ? panelWidth + FLOAT_GAP : rootWidth.value - panelWidth - FLOAT_GAP - FLOAT_SIZE.width;
  const y = FLOAT_GAP + floating.value.length * 48;
  workspace.floatPanel(props.chatId, { id, x: Math.max(0, x), y, ...FLOAT_SIZE });
}
function onFloatChange(id: string, box: Omit<FloatingPanel, 'id'>): void {
  workspace.floatPanel(props.chatId, { id, ...box });
}
function onFloatRaise(box: FloatingPanel): void {
  if (floating.value.at(-1)?.id !== box.id) workspace.floatPanel(props.chatId, box);
}
/** A tab dragged onto the chat becomes a window there. */
const chatDropActive = ref(false);
function onChatDrop(event: DragEvent): void {
  chatDropActive.value = false;
  const area = root.value?.getBoundingClientRect();
  if (!draggedTab.value || !area) return;
  const x = Math.max(0, event.clientX - area.left - FLOAT_GAP);
  const y = Math.max(0, event.clientY - area.top - FLOAT_GAP);
  workspace.floatPanel(props.chatId, { id: draggedTab.value, x, y, ...FLOAT_SIZE });
}

function onPanelActive(side: ChatPanelSide, surfaceId: string): void {
  workspace.setPanelActive(props.chatId, side, surfaceId);
}
// --- Narrow overlay drawers (vendor USlideover; ephemeral local state) ------

function panelLayoutFor(side: ChatPanelSide): PanelLayout {
  return side === 'left' ? left.value : right.value;
}

function drawerTabsFor(side: ChatPanelSide): SurfaceTab[] {
  return side === 'left' ? leftTabs.value : rightTabs.value;
}

function drawerPoppedFor(side: ChatPanelSide): boolean {
  return side === 'left' ? leftPopped.value : rightPopped.value;
}

function drawerTitleFor(side: ChatPanelSide): string {
  const layout = panelLayoutFor(side);
  const tabs = drawerTabsFor(side);
  const active = tabs.find((tab) => tab.id === layout.active) ?? tabs[0];
  return active?.label ?? (side === 'left' ? 'Left panel' : 'Right panel');
}

type SlideoverContentProps = NonNullable<InstanceType<typeof USlideover>['$props']['content']>;

function drawerContent(side: ChatPanelSide): SlideoverContentProps {
  // Vendor `content` forwards to the Reka DialogContent root; the data-* marker
  // lets the shared modal guard exempt this panel drawer for rail toggles.
  return { 'data-panel-drawer': side } as unknown as SlideoverContentProps;
}

function onDrawerOpenChange(side: ChatPanelSide, open: boolean): void {
  if (open) {
    if (drawerSide.value !== side) openDrawer(side);
    return;
  }
  if (drawerSide.value === side) closeDrawer();
}
function onDrawerAfterLeave(side: ChatPanelSide): void {
  restoreClosedDrawerFocus(side);
}
function onCloseTab(side: ChatPanelSide, surfaceId: string): void {
  workspace.closePanelTab(props.chatId, side, surfaceId);
}
function onMoveTab(side: ChatPanelSide, surfaceId: string): void {
  workspace.movePanelTab(props.chatId, side, surfaceId);
}
function onDropTab(side: ChatPanelSide, surfaceId: string, before: string | null = null): void {
  workspace.placePanelTab(props.chatId, side, surfaceId, before);
}
/** A collapsed side takes a dragged tab on its rail. */
const railDropSide = ref<ChatPanelSide | null>(null);
function onRailDrop(side: ChatPanelSide): void {
  railDropSide.value = null;
  if (draggedTab.value) onDropTab(side, draggedTab.value);
}
function onPanelWidth(side: ChatPanelSide, width: number): void {
  workspace.setPanelWidth(props.chatId, side, width);
}
function onTogglePanel(side: ChatPanelSide): void {
  workspace.togglePanel(props.chatId, side);
}
function onRailOpen(side: ChatPanelSide, surfaceId: string): void {
  workspace.setPanelActive(props.chatId, side, surfaceId);
  onTogglePanel(side);
}
function onPopout(surfaceId: string): void {
  panelsApi.popoutPanel(props.chatId, surfaceId);
}
async function onKeepLayout(): Promise<void> {
  if (await workspace.keepAsDefault(props.chatId)) {
    toast.add({
      title: 'New chats start with these panels',
      description: 'So do chats whose panels you have not changed.',
      color: 'success',
    });
  }
}
function onFocus(side: ChatPanelSide): void {
  panelsApi.focusPanel(props.chatId, side, panelLayoutFor(side).active);
}
function onDock(side: ChatPanelSide): void {
  panelsApi.dockPanel(props.chatId, side, panelLayoutFor(side).active);
}

// --- Search / selection ---------------------------------------------------

const openSearch = useChatSearch();

function onComposerSearch(query: string): void {
  openSearch(props.chatId, query);
}

const selectionMode = computed(() => Boolean(workspace.selectionMode));
const selectedIds = computed<string[]>(() => workspace.selectedIds ?? []);

function setSelectionMode(value: boolean): void {
  workspace.setSelectionMode(value);
}

// --- Live-region announcements (per-job settled outcomes; never per token) --
//
// One watcher reads a derived snapshot of every signal that can settle a text
// job (job/active job state, committed rows keyed by meta.job_id, stop phase,
// error notice) so same-flush mutations settle in one pass independent of
// watcher registration order. Per-job outcome precedence:
// error (sticky) > stop + committed written text > stop/cancelled >
// committed > finished. Start/stop-request messages are transient pre-outcome
// announcements and never consume the job outcome. Each job outcome is
// announced once; jobs settle independently while another generation remains
// active. Dedupe sets are bounded LRU sets cleared on chat switch/disposal.

type OutcomeKind = 'error' | 'stopped-kept' | 'stopped' | 'committed' | 'finished';

const OUTCOME_RANK: Record<OutcomeKind, number> = {
  finished: 1,
  committed: 2,
  stopped: 3,
  'stopped-kept': 4,
  error: 5,
};

interface OutcomeJobSignal {
  id: string;
  state: string;
  errorMessage: string;
}

interface OutcomeSnapshot {
  chatId: string | null;
  generating: boolean;
  activeJobId: string | null;
  jobs: OutcomeJobSignal[];
  commits: Map<string, boolean>;
  stopPhase: boolean;
  errorNotice: { jobId: string; message: string } | null;
}

const { message: announcement, announce, clear: clearAnnouncement } = useLiveAnnouncement();

const observedJobIds = new Set<string>();
const startedJobIds = new Set<string>();
const stoppingJobIds = new Set<string>();
const stopRequestedJobIds = new Set<string>();
const outcomeJobIds = new Set<string>();
let liveJobIds = new Set<string>();
let attributedJobId: string | null = null;
let pendingGenerationStarted = false;
let generating = false;
let initializedForChat = false;
let currentChatId: string | null = null;

function rememberJobId(set: Set<string>, jobId: string | null | undefined): void {
  if (!jobId) return;
  markBounded(set, jobId, DEDUPE_CAP);
}

function firstJobId(ids: ReadonlySet<string>): string | null {
  for (const id of ids) return id;
  return null;
}

function jobIdOf(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  const id = (value as { id?: unknown }).id;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

function jobErrorMessageOf(value: unknown): string {
  const raw =
    value && typeof value === 'object' ? (value as { error?: unknown }).error : undefined;
  return typeof raw === 'string' && raw.trim().length > 0 ? raw : 'Generation failed';
}

function textJobSignals(): OutcomeJobSignal[] {
  const raw = chat.textJobs;
  const list = Array.isArray(raw) ? (raw as Array<Record<string, unknown>>) : [];
  const byId = new Map<string, OutcomeJobSignal>();
  for (const job of list) {
    const id = jobIdOf(job);
    if (!id) continue;
    byId.set(id, {
      id,
      state: String(job.state ?? ''),
      errorMessage: jobErrorMessageOf(job),
    });
  }
  const active = chat.activeTextJob;
  const activeId = jobIdOf(active);
  if (activeId && !byId.has(activeId)) {
    byId.set(activeId, {
      id: activeId,
      state: String((active as { state?: unknown }).state ?? ''),
      errorMessage: jobErrorMessageOf(active),
    });
  }
  return [...byId.values()];
}

// Commit rows carry `meta.job_id`; announce once per job id (never per row or
// token), only for jobs observed in this workspace (ignores load history).
function committedJobSignals(): Map<string, boolean> {
  const map = new Map<string, boolean>();
  for (const row of chat.rows ?? []) {
    const meta = row.meta as { job_id?: unknown } | undefined;
    const jobId = typeof meta?.job_id === 'string' ? meta.job_id.trim() : '';
    if (!jobId) continue;
    const hasText = typeof row.text === 'string' && row.text.trim().length > 0;
    map.set(jobId, (map.get(jobId) ?? false) || hasText);
  }
  return map;
}

const outcomeSnapshot = computed<OutcomeSnapshot>(() => {
  const activeJob = jobIdOf(chat.activeTextJob);
  const notice = chat.jobErrorNotice as { jobId?: unknown; message?: unknown } | null | undefined;
  const noticeJobId =
    typeof notice?.jobId === 'string' && notice.jobId.length > 0 ? notice.jobId : '';
  const phase = String(chat.composerPhase ?? 'idle');
  return {
    chatId: typeof chat.activeChatId === 'string' ? chat.activeChatId : null,
    generating: Boolean(chat.isGenerating || chat.activeTextJob),
    activeJobId: activeJob,
    jobs: textJobSignals(),
    commits: committedJobSignals(),
    stopPhase: phase === 'stopping' || phase === 'stop_and_send_pending',
    errorNotice: noticeJobId
      ? {
          jobId: noticeJobId,
          message:
            typeof notice?.message === 'string' && notice.message.length > 0
              ? notice.message
              : 'Generation failed',
        }
      : null,
  };
});

function liveJobIdsFor(snap: OutcomeSnapshot): Set<string> {
  const live = new Set<string>();
  for (const job of snap.jobs) {
    if (job.state === 'queued' || job.state === 'running') live.add(job.id);
  }
  if (snap.activeJobId) live.add(snap.activeJobId);
  return live;
}

function resetOutcomeTracking(): void {
  observedJobIds.clear();
  startedJobIds.clear();
  stoppingJobIds.clear();
  stopRequestedJobIds.clear();
  outcomeJobIds.clear();
  liveJobIds = new Set<string>();
  attributedJobId = null;
  pendingGenerationStarted = false;
  generating = false;
  initializedForChat = false;
  currentChatId = null;
  clearAnnouncement();
}

// Seed the session at mount/chat switch so existing live/terminal jobs and
// loaded history rows never replay announcements.
function seedOutcomeTracking(snap: OutcomeSnapshot): void {
  const live = liveJobIdsFor(snap);
  for (const job of snap.jobs) {
    if (live.has(job.id) || job.state === 'running' || job.state === 'queued') {
      rememberJobId(observedJobIds, job.id);
      rememberJobId(startedJobIds, job.id);
    } else if (job.state === 'done' || job.state === 'cancelled' || job.state === 'error') {
      rememberJobId(observedJobIds, job.id);
      rememberJobId(outcomeJobIds, job.id);
    }
  }
  for (const id of live) {
    rememberJobId(observedJobIds, id);
    rememberJobId(startedJobIds, id);
  }
  if (snap.activeJobId) {
    rememberJobId(observedJobIds, snap.activeJobId);
    rememberJobId(startedJobIds, snap.activeJobId);
  }
  if (snap.errorNotice) {
    rememberJobId(observedJobIds, snap.errorNotice.jobId);
    rememberJobId(outcomeJobIds, snap.errorNotice.jobId);
  }
  for (const id of snap.commits.keys()) {
    if (observedJobIds.has(id)) rememberJobId(outcomeJobIds, id);
  }
  liveJobIds = live;
  attributedJobId = snap.activeJobId ?? firstJobId(live);
  generating = snap.generating;
  pendingGenerationStarted = snap.generating && !snap.activeJobId && live.size === 0;
}

function processOutcomeSnapshot(snap: OutcomeSnapshot): void {
  const previousLive = new Set(liveJobIds);
  const previousGenerating = generating;
  const currentLive = liveJobIdsFor(snap);
  const jobsById = new Map<string, OutcomeJobSignal>();
  for (const job of snap.jobs) jobsById.set(job.id, job);

  const currentJobIds = new Set<string>(jobsById.keys());
  if (snap.activeJobId) currentJobIds.add(snap.activeJobId);

  // Observe only live/active/errored jobs and ids already tracked in this
  // workspace; historical terminal jobs and loaded commit rows stay ignored.
  for (const job of snap.jobs) {
    if (currentLive.has(job.id) || job.state === 'error' || observedJobIds.has(job.id)) {
      rememberJobId(observedJobIds, job.id);
    }
  }
  if (snap.activeJobId) rememberJobId(observedJobIds, snap.activeJobId);
  if (snap.errorNotice) rememberJobId(observedJobIds, snap.errorNotice.jobId);

  const generationJobId = snap.activeJobId ?? firstJobId(currentLive);
  if (generationJobId) attributedJobId = generationJobId;
  const stopTargetId = snap.stopPhase ? (generationJobId ?? attributedJobId) : null;
  if (stopTargetId) {
    rememberJobId(observedJobIds, stopTargetId);
    rememberJobId(stopRequestedJobIds, stopTargetId);
  }

  const candidateIds = new Set<string>();
  for (const id of currentJobIds) {
    if (observedJobIds.has(id)) candidateIds.add(id);
  }
  for (const id of observedJobIds) {
    if (
      snap.commits.has(id) ||
      previousLive.has(id) ||
      currentLive.has(id) ||
      stopRequestedJobIds.has(id) ||
      snap.errorNotice?.jobId === id
    ) {
      candidateIds.add(id);
    }
  }

  const generatingEnded = previousGenerating && !snap.generating;
  const pendingOutcomes: Array<{ id: string; kind: OutcomeKind; message: string }> = [];

  for (const id of candidateIds) {
    if (outcomeJobIds.has(id)) continue;
    const job = jobsById.get(id);
    const state = job?.state ?? '';
    const liveNow = currentLive.has(id);
    const wasLive = previousLive.has(id);
    const notice = snap.errorNotice?.jobId === id ? snap.errorNotice : null;
    const errored = Boolean(notice) || state === 'error';
    let errorMessage = '';
    if (notice) errorMessage = notice.message;
    else if (state === 'error') errorMessage = job?.errorMessage ?? 'Generation failed';
    const cancelled = state === 'cancelled';
    const stopRequested = stopRequestedJobIds.has(id) || cancelled;
    const committed = snap.commits.has(id);
    const committedText = snap.commits.get(id) === true;
    let finished = wasLive && !liveNow;
    if (!finished && generatingEnded && attributedJobId === id && !liveNow) finished = true;
    if (!finished && state === 'done' && wasLive) finished = true;

    let kind: OutcomeKind | null = null;
    let message = '';
    if (errored) {
      kind = 'error';
      message = `Generation failed: ${errorMessage}`;
    } else if (stopRequested && committed && committedText) {
      kind = 'stopped-kept';
      message = 'Generation stopped; written text kept';
    } else if (stopRequested && (cancelled || committed || !liveNow)) {
      kind = 'stopped';
      message = 'Generation stopped';
    } else if (committed) {
      kind = 'committed';
      message = 'Response committed';
    } else if (finished) {
      kind = 'finished';
      message = 'Generation finished';
    }
    if (kind) pendingOutcomes.push({ id, kind, message });
  }

  const outcomeThisFlush = new Set(pendingOutcomes.map((entry) => entry.id));
  const transientMessages: string[] = [];

  const startCandidates = new Set<string>(currentLive);
  if (generationJobId) startCandidates.add(generationJobId);
  if (startCandidates.size > 0) {
    for (const id of startCandidates) {
      if (outcomeJobIds.has(id) || outcomeThisFlush.has(id)) continue;
      if (startedJobIds.has(id)) continue;
      if (pendingGenerationStarted && id === generationJobId) {
        rememberJobId(startedJobIds, id);
        pendingGenerationStarted = false;
        continue;
      }
      transientMessages.push('Generation started');
      rememberJobId(startedJobIds, id);
    }
  } else if (snap.generating && !pendingGenerationStarted) {
    transientMessages.push('Generation started');
    pendingGenerationStarted = true;
  }

  if (
    stopTargetId &&
    !outcomeJobIds.has(stopTargetId) &&
    !outcomeThisFlush.has(stopTargetId) &&
    !stoppingJobIds.has(stopTargetId)
  ) {
    transientMessages.push('Stopping generation');
    rememberJobId(stoppingJobIds, stopTargetId);
  }

  pendingOutcomes.sort((a, b) => {
    const rank = OUTCOME_RANK[a.kind] - OUTCOME_RANK[b.kind];
    if (rank !== 0) return rank;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  const outcomeMessages: string[] = [];
  for (const entry of pendingOutcomes) {
    rememberJobId(outcomeJobIds, entry.id);
    stopRequestedJobIds.delete(entry.id);
    outcomeMessages.push(entry.message);
  }
  // Generation run with no job id at all (pending send start then end):
  // finish the anonymous run without consuming any job outcome.
  if (
    generatingEnded &&
    outcomeMessages.length === 0 &&
    startCandidates.size === 0 &&
    !attributedJobId &&
    pendingGenerationStarted
  ) {
    outcomeMessages.push('Generation finished');
  }

  for (const message of transientMessages) announce(message);
  for (const message of outcomeMessages) announce(message);

  liveJobIds = currentLive;
  if (!snap.generating) {
    pendingGenerationStarted = false;
    attributedJobId = currentLive.size > 0 ? firstJobId(currentLive) : null;
  } else if (generationJobId) {
    attributedJobId = generationJobId;
  } else if (!attributedJobId && currentLive.size > 0) {
    attributedJobId = firstJobId(currentLive);
  }
  generating = snap.generating;

  const keep = new Set<string>([...currentJobIds, ...currentLive]);
  if (snap.errorNotice) keep.add(snap.errorNotice.jobId);
  pruneAbsent(observedJobIds, keep);
  pruneAbsent(startedJobIds, keep);
  pruneAbsent(stoppingJobIds, keep);
  pruneAbsent(stopRequestedJobIds, keep);
  pruneAbsent(outcomeJobIds, keep);
}

watch(
  outcomeSnapshot,
  (snap) => {
    if (!initializedForChat) {
      initializedForChat = true;
      currentChatId = snap.chatId;
      seedOutcomeTracking(snap);
      return;
    }
    if (snap.chatId !== currentChatId) {
      const nextChatId = snap.chatId;
      resetOutcomeTracking();
      initializedForChat = true;
      currentChatId = nextChatId;
      seedOutcomeTracking(snap);
      return;
    }
    processOutcomeSnapshot(snap);
  },
  { immediate: true },
);

// --- Chat timeline hotkeys (registry scope 'chat') ---------------------------
// Turn/variant shortcuts only become active when ChatTimeline reports a turn
// or steppable variant; inactive or no-op keys leave the browser default
// intact (Alt+Left/Right remain browser history navigation).

function timelineHasTurns(): boolean {
  return timelineRef.value?.hasTurns === true;
}

function canStepVariant(delta: -1 | 1): boolean {
  return timelineRef.value?.canStepVariant?.(delta) === true;
}

function stepTurnShortcut(delta: -1 | 1): boolean {
  const timeline = timelineRef.value;
  if (!timeline || timeline.hasTurns !== true || typeof timeline.stepTurn !== 'function') {
    return false;
  }
  timeline.stepTurn(delta);
  return true;
}

function jumpToLatestShortcut(): boolean {
  const timeline = timelineRef.value;
  if (!timeline || timeline.hasTurns !== true || typeof timeline.jumpToLatest !== 'function') {
    return false;
  }
  timeline.jumpToLatest();
  return true;
}

function stepVariantShortcut(delta: -1 | 1): boolean {
  const timeline = timelineRef.value;
  if (!timeline || typeof timeline.stepVariant !== 'function' || !canStepVariant(delta)) {
    return false;
  }
  timeline.stepVariant(delta);
  return true;
}

useHotkeys(
  {
    'chat.search': () => {
      openSearch(props.chatId);
      return true;
    },
    'chat.prevTurn': {
      active: timelineHasTurns,
      handler: () => stepTurnShortcut(-1),
    },
    'chat.nextTurn': {
      active: timelineHasTurns,
      handler: () => stepTurnShortcut(1),
    },
    'chat.latestTurn': {
      active: timelineHasTurns,
      handler: () => jumpToLatestShortcut(),
    },
    'chat.prevVariant': {
      active: () => canStepVariant(-1),
      handler: () => stepVariantShortcut(-1),
    },
    'chat.nextVariant': {
      active: () => canStepVariant(1),
      handler: () => stepVariantShortcut(1),
    },
  },
  {
    scope: 'chat',
    enabled: () => !modalDialogOpen(),
  },
);

// --- Lifecycle ------------------------------------------------------------

onBeforeUnmount(() => {
  resetOutcomeTracking();
  closeDrawer({ restoreFocus: false });
  workspace.flushPendingWidths();
});
</script>

<template>
  <div ref="root" data-chat-workspace class="relative isolate flex min-h-0 min-w-0 flex-1 overflow-hidden">
    <div hidden>
      <ChatPanelBody
        v-for="surfaceId in mountedVisited"
        :key="`${chatId}:${surfaceId}`"
        :surface-id="surfaceId"
        :chat-id="chatId"
        :target="surfaceTargets(surfaceId).body"
        :footer-target="surfaceTargets(surfaceId).footer"
        :active="surfaceActive(surfaceId)"
      />

      <Teleport v-for="side in mountedSides" :key="side" :to="regionTarget(side)">
        <PanelRegion
          :ref="(el) => panelRegions[side] = el as { footerTarget: HTMLElement | null } | null"
          :drawer="isNarrow"
          :side="side"
          :tabs="drawerTabsFor(side)"
          :active-id="panelLayoutFor(side).active"
          :collapsed="!isNarrow && panelLayoutFor(side).collapsed"
          :popped="drawerPoppedFor(side)"
          :choices="panelsApi.tabChoices(props.chatId, side)"
          :data-panel-side="side"
          @update:active-id="onPanelActive(side, $event)"
          @toggle-collapse="isNarrow ? closeDrawer() : onTogglePanel(side)"
          @popout="onPopout"
          :own-default="workspace.hasOwnDefault"
          @reset-layout="workspace.resetPanels(props.chatId)"
          @keep-layout="onKeepLayout"
          @forget-layout="workspace.forgetOwnDefault()"
          @drop-tab="(id, before) => onDropTab(side, id, before)"
          @focus="onFocus(side)"
          @dock="onDock(side)"
          @add-tab="onDropTab(side, $event)"
          @close-tab="onCloseTab(side, $event)"
          @move-tab="onMoveTab(side, $event)"
          @float-tab="onFloat(side, $event)"
          @close-all="workspace.closePanelTabs(props.chatId, side)"
        >
          <div
            :ref="(el) => bodyTargets[side] = elementTarget(el)"
            :data-panel-body="side"
            class="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto"
          />
        </PanelRegion>
      </Teleport>
    </div>
    <SplitPaneLayout
      :panes="panes"
      :widths="widths"
      :stacked="isNarrow ? 1 : undefined"
      @resize="onSplitResize"
      @collapse="onSplitCollapse"
    >
      <template v-for="(side, slot) in { 0: 'left', 2: 'right' } as const" :key="side" #[`rail-${slot}`]>
        <UTooltip
          v-for="tab in drawerTabsFor(side)"
          :key="tab.id"
          :text="tab.label"
          :content="{ side: side === 'left' ? 'right' : 'left' }"
        >
          <UButton
            :icon="tab.icon"
            color="neutral"
            variant="ghost"
            square
            class="touch-target touch-square justify-center text-muted"
            :aria-label="`Open ${tab.label}`"
            :data-rail-tab="tab.id"
            draggable="true"
            @dragstart="startTabDrag($event, tab.id)"
            @dragend="endTabDrag"
            @click="onRailOpen(side, tab.id)"
          />
        </UTooltip>
        <div
          v-if="draggedTab && !panelLayoutFor(side).tabs.includes(draggedTab)"
          data-rail-drop
          class="absolute inset-1 z-20 rounded-md border-2 border-dashed border-primary"
          :class="railDropSide === side ? 'bg-primary/20' : 'bg-default/60'"
          @dragover.prevent="railDropSide = side"
          @dragleave="railDropSide = null"
          @drop.prevent="onRailDrop(side)"
        />
      </template>
      <template #pane-0>
        <div :ref="(el) => desktopTargets.left = elementTarget(el)" class="flex min-h-0 min-w-0 flex-1 flex-col" />
      </template>
      <template #pane-1>
        <div
          data-chat-center
          class="relative isolate flex min-h-0 min-w-0 flex-1 flex-col"
          :data-veil="veil > 0 ? '' : undefined"
          :style="veil > 0 ? { '--chat-veil': `${veil}%` } : undefined"
        >
          <ChatBackground @veil="veil = $event" />

          <div
            class="sr-only"
            role="status"
            aria-live="polite"
            aria-atomic="true"
            data-chat-announcements
          >
            {{ announcement }}
          </div>

          <div
            v-if="draggedTab && !isNarrow"
            data-chat-drop
            class="absolute inset-2 z-20 flex items-center justify-center rounded-lg border-2 border-dashed border-primary text-sm font-medium text-highlighted"
            :class="chatDropActive ? 'bg-primary/20' : 'bg-default/60'"
            @dragover.prevent="chatDropActive = true"
            @dragleave="chatDropActive = false"
            @drop.prevent="onChatDrop"
          >
            Drop the tab here to float it over the chat
          </div>

          <ChatSelectionBar v-if="selectionMode" />

          <StaleBanner />

          <ChatTimeline
            ref="timelineRef"
            :selection-mode="selectionMode"
            :selected-ids="selectedIds"
            @toggle-select="workspace.toggleRow"
          />

          <div class="shrink-0 chat-gutter">
            <ChatComposer
              :selection-mode="selectionMode"
              @update:selection-mode="setSelectionMode"
              @open-search="onComposerSearch"
            />
          </div>
        </div>
      </template>
      <template #pane-2>
        <div :ref="(el) => desktopTargets.right = elementTarget(el)" class="flex min-h-0 min-w-0 flex-1 flex-col" />
      </template>
    </SplitPaneLayout>

    <div v-if="floating.length > 0" data-floating-layer class="pointer-events-none absolute inset-0 isolate z-30 overflow-hidden">
      <FloatingPanelWindow
        v-for="{ box, z } in floatingInOrder"
        :key="box.id"
        :ref="(el) => floatingWindows[box.id] = el as FloatingTargets | null"
        :title="floatingLabel(box.id)"
        :box="box"
        :bounds="bounds"
        :style="{ zIndex: z }"
        :data-floating-id="box.id"
        @change="onFloatChange(box.id, $event)"
        @raise="onFloatRaise(box)"
        @popout="onPopout(box.id)"
        @dock="workspace.dockFloating(props.chatId, box.id)"
        @close="onCloseTab(surfaceSide(box.id), box.id)"
      />
    </div>

    <USlideover
      v-for="side in panelSides"
      :key="side"
      :open="isNarrow && drawerSide === side"
      :side="side"
      :title="drawerTitleFor(side)"
      :unmount-on-hide="false"
      :content="drawerContent(side)"
      @update:open="onDrawerOpenChange(side, $event)"
      @after:leave="onDrawerAfterLeave(side)"
    >
      <template #content>
        <div :ref="(el) => drawerTargets[side] = elementTarget(el)" class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" />
      </template>
    </USlideover>
  </div>
</template>
