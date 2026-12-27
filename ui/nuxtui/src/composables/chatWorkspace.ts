// Chat workspace panel helpers that need the surface registry / window
// openers (`@/surfaces`). Stores may not import `@/surfaces` (boundary-lint),
// so popout/focus/dock and the panel tab view-model live here; components and
// the workspace compose them over `useChatWorkspaceStore`.
import type { PanelTabChoice, SurfaceTab } from '@/components/container/types';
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
  panelSurfaces,
  windowOpenFailureNotice,
} from '@/surfaces';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import { usePopOut } from '@/surfaces/pop-out';
import type { OpenSurfaceWindowResult, SurfaceContext } from '@/surfaces';
import {
  useChatWorkspaceStore,
  useConnectionsStore,
  useUiStateStore,
} from '@/stores';
import type { ChatPanelSide, FloatingPanel } from '@/stores';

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
  const toasts = useOutcomeToasts();
  const popOut = usePopOut();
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

  /** Windows over the chat, the front one last. One that is popped out shows as a tab until it is back. */
  function floatingShown(chatId: string): FloatingPanel[] {
    return workspace.panelsFor(chatId).floating.filter(({ id }) => !workspace.panelSurfacePopped(chatId, id));
  }

  /** Every panel-hosted surface for one side's + menu, with where it is open now. */
  function tabChoices(chatId: string, side: ChatPanelSide): PanelTabChoice[] {
    const other = workspace.panelsFor(chatId)[side === 'left' ? 'right' : 'left'].tabs;
    return panelTabsFor(chatId).map((tab) => {
      if (floatingShown(chatId).some(({ id }) => id === tab.id)) return { ...tab, elsewhere: 'window' };
      return other.includes(tab.id) ? { ...tab, elsewhere: 'other-side' } : tab;
    });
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

  /** Pop a panel tab surface into its own browser window (peer). */
  function popoutPanel(chatId: string, surfaceId: string): OpenSurfaceWindowResult | null {
    if (!chatId || !surfaceId) return null;
    return popOut(surfaceId, { surfaceId, chatId });
  }

  /**
   * Focus a popped window; if it is untracked/unreachable, reopen it from its
   * persisted record context (never silently tombstone it). Failures surface a
   * notice while the record stays open/retryable.
   */
  function focusPanel(chatId: string, side: ChatPanelSide, surfaceId = activeSurfaceFor(chatId, side)): void {
    if (!chatId || !surfaceId) return;
    const instanceKey = instanceKeyFor(chatId, surfaceId);
    const result = focusOrReopenSurfaceWindow(surfaceId, instanceKey);
    if (!result.ok) {
      const definition = getSurface(surfaceId);
      const label = definition ? definition.title({ surfaceId, chatId }) : surfaceId;
      toasts.notice(windowOpenFailureNotice(result, label));
    }
  }

  /**
   * Dock the popped active surface back into its panel slot from the main
   * window directly: close the tracked popup, apply the dock route/activation
   * (no redundant chat navigation), and write one dock-intent tombstone whose
   * transition the main-window watcher suppresses (no duplicate handling).
   */
  function dockPanel(chatId: string, side: ChatPanelSide, surfaceId = activeSurfaceFor(chatId, side)): void {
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

  return { sideTabs, floatingShown, tabChoices, activeSurfaceFor, popoutPanel, focusPanel, dockPanel };
}
