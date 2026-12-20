// Chat workspace panel helpers that need the surface registry / window
// openers (`@/surfaces`). Stores may not import `@/surfaces` (boundary-lint),
// so popout/focus/dock and the panel tab view-model live here; components and
// the workspace compose them over `useChatWorkspaceStore`.
import type { SurfaceTab } from '@/components/container/types';
import { useToast } from '@nuxt/ui/composables/useToast';
import { useRoute, useRouter } from 'vue-router';
import { icons } from '@/design/icons';
import {
  applyDockIntent,
  createWindowDockRuntime,
  releaseOwnWindowIntent,
  suppressOwnWindowIntent,
} from '@/app/window-intents';
import {
  chatInstanceKey,
  closeTrackedSurfaceWindow,
  focusOrReopenSurfaceWindow,
  getSurface,
  isRestorableWindowRecord,
  openSurfaceWindow,
  panelSurfaces,
  windowOpenFailureNotice,
} from '@/surfaces';
import type { OpenSurfaceWindowResult, SurfaceContext } from '@/surfaces';
import {
  useChatWorkspaceStore,
  useConnectionsStore,
  useUiStateStore,
} from '@/stores';
import type { ChatPanelSide } from '@/stores';

/** Tab view-model for one panel-hosted surface (null when unknown/unhosted). */
export function panelTabFor(surfaceId: string, chatId: string): SurfaceTab | null {
  const definition = getSurface(surfaceId);
  if (!definition || !definition.hosts.includes('panel')) return null;
  return {
    id: definition.id,
    label: definition.title({ surfaceId: definition.id, chatId }),
    icon: definition.icon ?? icons.list,
  };
}

/** All panel-hosted tabs from the single surface registry (both sides). */
export function panelTabsFor(chatId: string): SurfaceTab[] {
  return panelSurfaces().map((definition) => ({
    id: definition.id,
    label: definition.title({ surfaceId: definition.id, chatId }),
    icon: definition.icon ?? icons.list,
  }));
}

export function useChatWorkspacePanels() {
  const workspace = useChatWorkspaceStore();
  const ui = useUiStateStore();
  const connections = useConnectionsStore();
  const route = useRoute();
  const router = useRouter();
  const toast = useToast();
  const dockRuntime = createWindowDockRuntime(route, router, workspace, connections);

  /** Assigned tabs for one side derived from the persisted panel layout. */
  function sideTabs(chatId: string, side: ChatPanelSide): SurfaceTab[] {
    const tabs: SurfaceTab[] = [];
    for (const id of workspace.panelsFor(chatId)[side].tabs) {
      const tab = panelTabFor(id, chatId);
      if (tab) tabs.push(tab);
    }
    return tabs;
  }

  /** Panel-hosted surfaces not placed on either side (the `+` picker set). */
  function availableTabs(chatId: string): SurfaceTab[] {
    const panels = workspace.panelsFor(chatId);
    const placed = new Set([...panels.left.tabs, ...panels.right.tabs]);
    return panelTabsFor(chatId).filter((tab) => !placed.has(tab.id));
  }

  function activeSurfaceFor(chatId: string, side: ChatPanelSide): string | null {
    return workspace.panelsFor(chatId)[side].active;
  }

  /** Registry-derived instance key for the panel context (no hardcoded key). */
  function instanceKeyFor(chatId: string, surfaceId: string): string {
    const definition = getSurface(surfaceId);
    if (definition) return definition.instanceKey({ surfaceId, chatId });
    return chatInstanceKey({ surfaceId, chatId });
  }

  /** Pop the active panel tab surface into its own browser window (peer). */
  function popoutPanel(chatId: string, side: ChatPanelSide): OpenSurfaceWindowResult | null {
    const surfaceId = activeSurfaceFor(chatId, side);
    if (!chatId || !surfaceId) return null;
    const result = openSurfaceWindow(surfaceId, { surfaceId, chatId });
    if (!result.ok) {
      const definition = getSurface(surfaceId);
      const label = definition ? definition.title({ surfaceId, chatId }) : surfaceId;
      toast.add(windowOpenFailureNotice(result, label));
    }
    return result;
  }

  /**
   * Focus a popped window; if it is untracked/unreachable, reopen it from its
   * persisted record context (never silently tombstone it). Failures surface a
   * notice while the record stays open/retryable.
   */
  function focusPanel(chatId: string, side: ChatPanelSide): void {
    const surfaceId = activeSurfaceFor(chatId, side);
    if (!chatId || !surfaceId) return;
    const instanceKey = instanceKeyFor(chatId, surfaceId);
    const result = focusOrReopenSurfaceWindow(surfaceId, instanceKey);
    if (!result.ok) {
      const definition = getSurface(surfaceId);
      const label = definition ? definition.title({ surfaceId, chatId }) : surfaceId;
      toast.add(windowOpenFailureNotice(result, label));
    }
  }

  /**
   * Dock the popped active surface back into its panel slot from the main
   * window directly: close the tracked popup, apply the dock route/activation
   * (no redundant chat navigation), and write one dock-intent tombstone whose
   * transition the main-window watcher suppresses (no duplicate handling).
   */
  function dockPanel(chatId: string, side: ChatPanelSide): void {
    const surfaceId = activeSurfaceFor(chatId, side);
    if (!chatId || !surfaceId) return;
    const instanceKey = instanceKeyFor(chatId, surfaceId);
    const context: SurfaceContext = { surfaceId, chatId };
    const openRecord = (ui.openWindows ?? []).some(
      (record) =>
        isRestorableWindowRecord(record) &&
        record.surface === surfaceId &&
        record.instanceKey === instanceKey,
    );
    if (openRecord) suppressOwnWindowIntent(surfaceId, instanceKey);
    applyDockIntent(surfaceId, context, dockRuntime);
    const finish = (ok: boolean | undefined): void => {
      closeTrackedSurfaceWindow(surfaceId, instanceKey);
      if (ok === false && openRecord) releaseOwnWindowIntent(surfaceId, instanceKey);
    };
    const write = Promise.resolve(ui.recordWindowClosed(surfaceId, instanceKey, 'dock'));
    void write.then(finish).catch(() => finish(false));
  }

  return { sideTabs, availableTabs, activeSurfaceFor, popoutPanel, focusPanel, dockPanel };
}
