// Main-window close/dock intent channel over the shared `ui.windows` records.
// Popout windows tombstone their record with `closeIntent` (`close` = close
// only; `dock` = return to the main app) and never navigate themselves. The
// main window watches post-hydration open true -> false transitions and owns
// the dock result: route push, connection selection, and panel tab activation.
// Own writes from the main window are suppressed so the watcher ignores them.
import { watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { RouteLocationNormalizedLoaded, Router } from 'vue-router';
import {
  CONNECTION_ENTITY_KINDS,
  connectionNewEntityId,
  useChatWorkspaceStore,
  useConnectionsStore,
  useUiStateStore,
} from '@/stores';
import type { ConnectionEntityKind, WindowRecord } from '@/stores';
import { getSurface } from '@/surfaces/registry';
import { nonEmptyTrimmed } from '@/surfaces/urls';
import { surfaceContextFromJson } from '@/surfaces/context-json';
import type { SurfaceContext } from '@/surfaces/types';
import {
  libraryKindForEntityKind,
  normalizeLibraryEntityKind,
} from '@/components/library/library-helpers';
import { openGuide } from '@/guide/state';
import { chatLorebooksPath, chatSettingsPath } from './chat-route';
import { CONNECTIONS_LIST_PATH } from '@/components/chat/connection-helpers';

/** Main-window effects a dock intent may invoke. */
export interface WindowDockRuntime {
  currentChatId(): string | null;
  pushPath(path: string): void;
  openPanelSurface(chatId: string, surfaceId: string): void;
  selectConnection(kind: ConnectionEntityKind, id: string, creating?: boolean): void;
}

export function createWindowDockRuntime(
  route: Pick<RouteLocationNormalizedLoaded, 'name' | 'params'>,
  router: Pick<Router, 'push'>,
  workspace: { openPanelSurface(chatId: string, surfaceId: string): void },
  connections: { select(kind: ConnectionEntityKind, id: string, creating?: boolean): void },
): WindowDockRuntime {
  return {
    currentChatId() {
      if (route.name !== 'chat') return null;
      const raw = route.params.id;
      const id = Array.isArray(raw) ? raw[0] ?? '' : String(raw ?? '');
      return id.length > 0 ? id : null;
    },
    pushPath(path) {
      void router.push(path).catch(() => undefined);
    },
    openPanelSurface(chatId, surfaceId) {
      workspace.openPanelSurface(chatId, surfaceId);
    },
    selectConnection(kind, id, creating) {
      if (creating === undefined) connections.select(kind, id);
      else connections.select(kind, id, creating);
    },
  };
}

function connectionKindOf(raw: unknown): ConnectionEntityKind | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return null;
  return (CONNECTION_ENTITY_KINDS as readonly string[]).includes(value)
    ? (value as ConnectionEntityKind)
    : null;
}

/**
 * Apply the dock result for one surface context in the main window. Missing
 * surface/context is a graceful no-op (the record stays tombstoned closed).
 */
export function applyDockIntent(
  surfaceId: string,
  context: Partial<SurfaceContext> | undefined,
  runtime: WindowDockRuntime,
): void {
  const definition = getSurface(surfaceId);
  if (!definition) return;
  const ctx: SurfaceContext = { ...(context ?? {}), surfaceId };

  if (surfaceId === 'library.editor') {
    const entityKind = normalizeLibraryEntityKind(ctx.entityKind);
    const entityId = nonEmptyTrimmed(ctx.entityId);
    if (!entityKind || !entityId) return;
    runtime.pushPath(
      `/library/${libraryKindForEntityKind(entityKind)}/${encodeURIComponent(entityId)}`,
    );
    return;
  }

  if (surfaceId === 'connection.editor') {
    const kind = connectionKindOf(ctx.entityKind);
    if (!kind) return;
    const rawId = nonEmptyTrimmed(ctx.entityId);
    const createFlag = ctx.extra?.create === '1';
    const syntheticId = connectionNewEntityId(kind);
    if (createFlag || rawId === syntheticId) {
      runtime.pushPath(CONNECTIONS_LIST_PATH);
      runtime.selectConnection(kind, syntheticId, true);
      return;
    }
    if (!rawId) return;
    runtime.pushPath(CONNECTIONS_LIST_PATH);
    runtime.selectConnection(kind, rawId);
    return;
  }

  if (surfaceId === 'chat.settings') {
    // Over its chat when that is open; else the chat opens.
    if (ctx.chatId) runtime.pushPath(chatSettingsPath(ctx.chatId));
    return;
  }

  if (surfaceId === 'chat.lorebooks') {
    if (ctx.chatId) runtime.pushPath(chatLorebooksPath(ctx.chatId, ctx.extra?.entry));
    return;
  }

  if (surfaceId === 'app.guide' && !ctx.chatId) {
    openGuide();
    return;
  }

  if (definition.hosts.includes('panel')) {
    if (!ctx.chatId) return;
    runtime.openPanelSurface(ctx.chatId, surfaceId);
    if (runtime.currentChatId() !== ctx.chatId) {
      runtime.pushPath(`/chat/${encodeURIComponent(ctx.chatId)}`);
    }
    return;
  }

  if (ctx.chatId) {
    runtime.pushPath(`/chat/${encodeURIComponent(ctx.chatId)}`);
  }
}

// Main-window own writes (panel Dock) register their tombstone transition so
// the watcher skips handling it; the entry is consumed on that transition.
const suppressedOwnIntents = new Set<string>();

function intentKey(surface: string, instanceKey: string): string {
  return `${surface}\u0000${instanceKey}`;
}

/** Suppress watcher handling for the next open -> closed transition of this record. */
export function suppressOwnWindowIntent(surface: string, instanceKey: string): void {
  suppressedOwnIntents.add(intentKey(surface, instanceKey));
}

/** Release a suppression when the own tombstone write did not accept. */
export function releaseOwnWindowIntent(surface: string, instanceKey: string): void {
  suppressedOwnIntents.delete(intentKey(surface, instanceKey));
}

/** Clear all suppression state (test isolation / main-window teardown). */
export function resetWindowIntentState(): void {
  suppressedOwnIntents.clear();
}

function consumeSuppressedWindowIntent(surface: string, instanceKey: string): boolean {
  return suppressedOwnIntents.delete(intentKey(surface, instanceKey));
}

/**
 * Main-window watcher over `ui.windows`: after UI-state hydration, handle
 * open true -> false transitions carrying `closeIntent: 'dock'`. Preexisting
 * closed rows, hydration-time rows, and suppressed own writes are ignored.
 * Close-intent tombstones need no main action (the host restores reactively).
 */
export function useWindowIntentHandler(): void {
  const route = useRoute();
  if (route.name === 'popout') return;
  const router = useRouter();
  const ui = useUiStateStore();
  const workspace = useChatWorkspaceStore();
  const connections = useConnectionsStore();
  const runtime = createWindowDockRuntime(route, router, workspace, connections);
  let baseline: Map<string, boolean> | null = null;

  watch(
    () => [ui.hydrated !== false, ui.windows ?? []] as const,
    ([hydrated, windows]) => {
      if (!hydrated) return;
      const records = windows as WindowRecord[];
      const next = new Map<string, WindowRecord>();
      for (const record of records) {
        next.set(intentKey(record.surface, record.instanceKey), record);
      }
      if (baseline === null) {
        baseline = new Map();
        for (const [key, record] of next) baseline.set(key, record.open === true);
        return;
      }
      for (const [key, record] of next) {
        const wasOpen = baseline.get(key) === true;
        const isOpen = record.open === true;
        if (isOpen) {
          suppressedOwnIntents.delete(key);
          baseline.set(key, true);
          continue;
        }
        if (wasOpen && record.open === false) {
          if (consumeSuppressedWindowIntent(record.surface, record.instanceKey)) {
            baseline.set(key, false);
            continue;
          }
          if (record.closeIntent === 'dock' && record.host === 'window') {
            const parsed = surfaceContextFromJson(record.context);
            applyDockIntent(record.surface, parsed, runtime);
          }
        }
        baseline.set(key, false);
      }
      for (const key of [...baseline.keys()]) {
        if (!next.has(key)) baseline.delete(key);
      }
    },
    { immediate: true },
  );
}
