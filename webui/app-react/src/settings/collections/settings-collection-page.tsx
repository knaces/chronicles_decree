// The settings collection host (ui-collections-guided.md 6.1, on top of
// ui-editor-shell.md 9.2.2). A second settings host for the four collection rows
// only: the same auth read (fail closed), the same grouped nav, the same
// redirect-on-unauthorized, and the same one error boundary, but the surface is a
// `CollectionWorkspace` with one active selection.
//
// Selection -> channels: `def.channels(ctx, selection)` returns the channels of
// the selected entity (ids `${surfaceId}#${entryKey}`, plan 5.2). A selection
// change is therefore a new channel key, and P4A's `useDraft` load effect (deps
// `[surfaceId, channelKey]`) loads it; this host never loads, saves, writes, or
// tracks dirtiness itself.
//
// Footer ownership: the collection detail footer is the one `ActionRegion`
// (ui-editor-shell.md 6), so the surface receives the full `ActionRegionProps`
// (including `destructive`) and places them in `CollectionDetail.footer`. The
// shell's own track is suppressed by `mode: "command"` with `destructive`
// omitted -- `command` only hides the shell footer; it does not change the
// surface's save model, whose footer stays a draft footer with Save/Cancel.
//
// The page host's `/defaults` read is absent here: a collection context has no
// defaults slice. Unknown, unregistered, or gated ids redirect to the first
// visible page with no copy, exactly like the page host. A non-admin request
// for a registered admin-scoped collection tab keeps its URL and renders the
// locked surface in place (no admin data read); admin-scoped page tabs still
// redirect through the page host contract.

import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { Stack } from "@mantine/core";
import { IconLock } from "@tabler/icons-react";
import { Navigate, useNavigate } from "@tanstack/react-router";
import { EditorShell } from "../../editor/editor-shell";
import type { ActionRegionProps } from "../../editor/action-region";
import { surfaceIdFor } from "../../editor/editor-surface";
import { useDraft, useDraftKeyBinding } from "../../editor/draft-controller";
import { requestLeave, requestNavigation } from "../../editor/leave-guard";
import { EmptyStateBlock } from "../../panels/state-blocks";
import { createTabRegistry } from "../../shell/tabs/registry";
import { registerBindings } from "../../shell/key-scope";
import { findRowStore } from "../../state/rows";
import { windowPath } from "../../host/url";
import { settingsRoute, useHost } from "../../host/router";
import { workspaceReturnPath } from "../../host/return-path";
import type { HostContext } from "../../host/host-boot";
import { actionRegionProps } from "../page-kit";
import { PageErrorBoundary, SettingsSkeleton, useAuthStatus } from "../settings-page";
import { SETTINGS_PAGES } from "../page-registry";
import { resolveSettingsTab, settingsTabEntry, visibleSettingsTabs } from "../tab-map";
import type { SettingsTabId } from "../tab-map";
import { SurfaceNav } from "../surface-nav";
import type { CollectionSelection } from "../../collections/selection";
import { COLLECTION_TAB_IDS, isCollectionTab } from "./collection-tabs";
import type { CollectionTabId } from "./collection-tabs";
import { COLLECTION_SURFACES } from "./registry";
import type { CollectionSurfaceContext, CollectionSurfaceDef } from "./surface";
import { UsersLocked } from "./users/surface";

/** The route entry: the live host and tab resolve here, never in the view. */
export interface SettingsCollectionHostProps {
  /** Defaults to the glob registry; tests mount the view with a fixture map. */
  surfaces?: ReadonlyMap<CollectionTabId, CollectionSurfaceDef>;
}

/**
 * `/<ui>/settings/<collection tab>`; the router sends only the four collection
 * ids here, and every other id stays with `SettingsPageHost`.
 */
export function SettingsCollectionHost({
  surfaces = COLLECTION_SURFACES,
}: SettingsCollectionHostProps = {}): ReactElement {
  const host = useHost();
  const { tab } = settingsRoute.useParams();
  return <SettingsCollectionView host={host} tab={tab} surfaces={surfaces} />;
}

export interface SettingsCollectionViewProps {
  host: HostContext;
  /** The requested tab id (already grammar-gated by the router). */
  tab: string;
  surfaces: ReadonlyMap<CollectionTabId, CollectionSurfaceDef>;
}

/**
 * The selection/draft-free half of the host: auth, resolution, and the one
 * boundary. A surface that throws is caught here; a failed auth read is "no
 * role" below (fail closed), never an error state.
 */
export function SettingsCollectionView({
  host,
  tab,
  surfaces,
}: SettingsCollectionViewProps): ReactElement {
  const auth = useAuthStatus(true);
  const isAdmin = auth.data?.user?.role === "admin";
  // "What this host can render" and "what the nav lists" are different
  // questions: the nav names the four planned destinations, while resolution
  // must not treat a tab whose module has not landed as renderable.
  const renderable = useMemo(
    () => [...SETTINGS_PAGES.keys(), ...surfaces.keys()],
    [surfaces],
  );
  const navRegistered = useMemo(
    () => [...SETTINGS_PAGES.keys(), ...COLLECTION_TAB_IDS],
    [],
  );

  if (auth.isPending) return <SettingsSkeleton />;

  // A non-admin requesting a registered admin-scoped collection tab keeps the
  // URL and renders the locked absence in place instead of redirecting.
  const requested = settingsTabEntry(tab);
  if (
    !isAdmin &&
    requested !== undefined &&
    requested.scope === "admin" &&
    requested.owner !== "gate" &&
    isCollectionTab(requested.id)
  ) {
    const lockedDef = surfaces.get(requested.id);
    if (lockedDef) {
      const surfaceId = surfaceIdFor("settings", requested.id);
      const lockedCtx: CollectionSurfaceContext = {
        uiId: host.uiId,
        isAdmin,
        entry: requested,
        surfaceId,
        host,
      };
      return (
        <PageErrorBoundary key={surfaceId}>
          <SettingsCollectionLocked
            ctx={lockedCtx}
            def={lockedDef}
            navRegistered={navRegistered}
          />
        </PageErrorBoundary>
      );
    }
  }

  const resolved = resolveSettingsTab(tab, { isAdmin, registered: renderable });
  if (resolved.redirect) {
    return <Navigate to={`/settings/${resolved.entry.id}`} replace />;
  }
  const entry = resolved.entry;
  // Not a collection id (never reached from the router): hand it back to the
  // page host instead of rendering a second, empty workspace.
  if (!isCollectionTab(entry.id)) {
    return <Navigate to={`/settings/${entry.id}`} replace />;
  }
  const def = surfaces.get(entry.id);
  if (!def) return <Navigate to={`/settings/${entry.id}`} replace />;

  const surfaceId = surfaceIdFor("settings", entry.id);
  const ctx: CollectionSurfaceContext = {
    uiId: host.uiId,
    isAdmin,
    entry,
    surfaceId,
    host,
  };
  return (
    // Keyed by surface, so a tab switch resets the selection and retries a
    // surface module that threw.
    <PageErrorBoundary key={surfaceId}>
      <SettingsCollectionBody ctx={ctx} def={def} navRegistered={navRegistered} />
    </PageErrorBoundary>
  );
}

interface SettingsCollectionFrameProps {
  ctx: CollectionSurfaceContext;
  def: CollectionSurfaceDef;
  navRegistered: readonly SettingsTabId[];
  actions: ActionRegionProps;
  children: ReactNode;
}

/** Shared EditorShell chrome for the collected surface and its locked state. */
function SettingsCollectionFrame({
  ctx,
  def,
  navRegistered,
  actions,
  children,
}: SettingsCollectionFrameProps): ReactElement {
  const { entry, host, surfaceId, isAdmin } = ctx;
  const navigate = useNavigate();
  const railsStore = findRowStore(host, "tabs", "rails");
  const tabs = useMemo(
    () => (railsStore ? createTabRegistry({ store: railsStore }) : null),
    [railsStore],
  );
  const openInWindow = useCallback(() => {
    if (tabs) {
      tabs.open(surfaceId, "window");
      return;
    }
    // No tab row: the popout host is the only remaining destination.
    if (typeof window !== "undefined") {
      window.open(windowPath(host.uiId, "settings", { tab: entry.id }));
    }
  }, [tabs, surfaceId, host.uiId, entry.id]);
  const entries = visibleSettingsTabs({ isAdmin, registered: navRegistered });

  return (
    <EditorShell
      host="page"
      title={def.title}
      scope={entry.scope}
      bounds={entry.bounds}
      surfaceId={surfaceId}
      scroll="panes"
      nav={
        <SurfaceNav
          uiId={host.uiId}
          entries={entries}
          activeId={entry.id}
          isAdmin={isAdmin}
          onNavigate={(event) => {
            void requestNavigation(() =>
              navigate({ to: `/settings/${event.id}` }),
            );
            // Always cancel the native anchor: the guard and the router own
            // navigation, and a browser default would bypass the blocker.
            return false;
          }}
        />
      }
      actions={actions}
      transfer={{
        onOpenInWindow: () => {
          void requestLeave(surfaceId, openInWindow);
        },
        onClose: () => {
          void requestLeave(surfaceId, () => {
            void navigate({ to: workspaceReturnPath() });
          });
        },
      }}
    >
      {children}
    </EditorShell>
  );
}

interface SettingsCollectionBodyProps {
  ctx: CollectionSurfaceContext;
  def: CollectionSurfaceDef;
  navRegistered: readonly SettingsTabId[];
}

/**
 * The collection body, mounted only after auth and resolution. The selection is
 * local state; the channels follow it, and the draft's own load effect does the
 * rest.
 */
function SettingsCollectionBody({
  ctx,
  def,
  navRegistered,
}: SettingsCollectionBodyProps): ReactElement {
  const { entry, surfaceId } = ctx;

  const [selection, setSelection] = useState<CollectionSelection>(null);
  const channels = def.channels?.(ctx, selection) ?? [];
  const draft = useDraft(surfaceId, channels, { title: def.title });

  // A-14: Ctrl/Cmd+S goes into the one document registry, never a second scope.
  const bindings = useDraftKeyBinding(draft);
  useEffect(() => registerBindings(bindings), [bindings]);

  const destructive = def.destructive?.(ctx, draft);
  // The surface's footer: one draft action region, destructive included.
  const fullActions: ActionRegionProps = actionRegionProps(surfaceId, draft, {
    saveModel: entry.saveModel,
    title: def.title,
    ...(destructive === undefined ? {} : { destructive }),
  });
  // The shell's track: no footer, no destructive action, so the grid track
  // collapses and the collection detail footer stays the only action region.
  const shellActions: ActionRegionProps = {
    ...actionRegionProps(surfaceId, draft, {
      saveModel: entry.saveModel,
      title: def.title,
    }),
    mode: "command",
  };

  return (
    <SettingsCollectionFrame
      ctx={ctx}
      def={def}
      navRegistered={navRegistered}
      actions={shellActions}
    >
      {def.render({
        ctx,
        draft,
        actions: fullActions,
        selection,
        onSelect: setSelection,
      })}
    </SettingsCollectionFrame>
  );
}

/**
 * The locked in-place view for an admin-scoped collection tab: no draft, no
 * admin data read, and no action region (mode command + no destructive).
 */
function SettingsCollectionLocked({
  ctx,
  def,
  navRegistered,
}: SettingsCollectionBodyProps): ReactElement {
  const actions: ActionRegionProps = {
    surfaceTitle: def.title,
    state: "clean",
    dirty: false,
    saving: false,
    canSave: false,
    mode: "command",
    onSave: () => {},
  };
  return (
    <SettingsCollectionFrame
      ctx={ctx}
      def={def}
      navRegistered={navRegistered}
      actions={actions}
    >
      <Stack gap="sm" data-ui-collection-locked="true">
        {ctx.entry.id === "users" ? (
          <UsersLocked />
        ) : (
          <EmptyStateBlock
            icon={<IconLock size={28} />}
            title="Admin required"
            description="This page is for admins only."
          />
        )}
      </Stack>
    </SettingsCollectionFrame>
  );
}
