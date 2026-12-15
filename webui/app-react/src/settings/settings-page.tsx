// The settings page host (ui-editor-shell.md 9.2.2, A-15/A-16).
//
// One host for every settings page: it resolves the route's tab id against the
// registry, reads auth + defaults, binds the page's channels to one
// `DraftController`, and renders exactly one `EditorShell` with the grouped nav,
// the tab map's bounds/scope/title, and the one action region. A page module
// supplies only `channels` + `render`.
//
// The four collection tabs get their own host (`settings/collections/`), which
// reuses this module's auth read, skeleton, and error boundary; this host's nav
// still lists them, so a settings page always links to a collection page.
//
// Keep-alive: the router renders this inside the settings overlay above the one
// `AppShell` (`host/router.tsx`), so a settings navigation never unmounts the
// workspace. `Close` navigates to the remembered workspace path, never back().
//
// Redirects (gated/admin/unregistered, and an empty registry) are a replace with
// no copy, so an unauthorized page never advertises its existence; an id outside
// the tab map never reaches this host (the router's grammar gate).
//
// Fails soft: `auth` and `defaults` are optional reads, so a failed one is not
// an error state. A missing role fails closed (`isAdmin: false`, the same rule
// as absence, 5.4) and a missing defaults body is `{}`, because a missing
// optional read must never block a profile-scoped page. Only `pending` holds the
// skeleton. The one error boundary left covers a page module that throws.

import { Component, useCallback, useEffect, useMemo } from "react";
import type { ReactElement, ReactNode } from "react";
import { Skeleton } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { Navigate, useNavigate } from "@tanstack/react-router";
import { apiJSON } from "../api/http";
import { EditorShell } from "../editor/editor-shell";
import { surfaceIdFor } from "../editor/editor-surface";
import { useDraft, useDraftKeyBinding } from "../editor/draft-controller";
import { requestLeave, requestNavigation } from "../editor/leave-guard";
import { ErrorBlock } from "../panels/state-blocks";
import { createTabRegistry } from "../shell/tabs/registry";
import { registerBindings } from "../shell/key-scope";
import { findRowStore } from "../state/rows";
import { windowPath } from "../host/url";
import { settingsRoute, useHost } from "../host/router";
import { workspaceReturnPath } from "../host/return-path";
import { COLLECTION_TAB_IDS } from "./collections/collection-tabs";
import { actionRegionProps } from "./page-kit";
import type { DefaultsPayload, SettingsPageContext, SettingsPageDef } from "./page-kit";
import { SETTINGS_PAGES } from "./page-registry";
import { resolveSettingsTab, visibleSettingsTabs } from "./tab-map";
import type { SettingsTabId } from "./tab-map";
import { SurfaceNav } from "./surface-nav";

interface AuthStatusPayload {
  user?: { role?: string } | null;
  [key: string]: unknown;
}

const SETTINGS_QUERY_STALE = Infinity;

export interface SettingsPageHostProps {
  /** Defaults to the glob registry; tests may pass a fixture map. */
  pages?: ReadonlyMap<SettingsTabId, SettingsPageDef>;
}

export function SettingsPageHost({
  pages = SETTINGS_PAGES,
}: SettingsPageHostProps): ReactElement {
  const host = useHost();
  const { tab } = settingsRoute.useParams();

  // No registered page means there is nothing honest to render; redirect
  // without waiting for auth (also keeps an empty S1 registry inert).
  const hasPages = pages.size > 0;
  const auth = useAuthStatus(hasPages);
  // A failed auth read is the absence of a role, not an error: fail closed, so
  // admin pages stay absent while every profile-scoped page still mounts.
  const isAdmin = auth.data?.user?.role === "admin";
  const registered = useMemo(() => [...pages.keys()], [pages]);
  // The nav lists the four collection destinations too, even though their own
  // host renders them: a settings page must link to a collection page.
  const navRegistered = useMemo(
    () => [...registered, ...COLLECTION_TAB_IDS],
    [registered],
  );
  const resolved = auth.isPending
    ? null
    : resolveSettingsTab(tab, { isAdmin, registered });
  const needsDefaults = resolved !== null && !resolved.redirect;
  const defaults = useDefaults(needsDefaults);

  if (!hasPages) return <Navigate to="/" replace />;
  if (resolved === null) return <SettingsSkeleton />;
  if (resolved.redirect) {
    return <Navigate to={`/settings/${resolved.entry.id}`} replace />;
  }

  const def = pages.get(resolved.entry.id);
  if (!def) return <Navigate to="/" replace />;
  if (defaults.isPending) {
    return <SettingsSkeleton label={resolved.entry.label} />;
  }

  const surfaceId = surfaceIdFor("settings", resolved.entry.id);
  const ctx: SettingsPageContext = {
    uiId: host.uiId,
    isAdmin,
    entry: resolved.entry,
    surfaceId,
    // A failed read is an empty payload, not a blocked page.
    defaults: defaults.data ?? {},
    host,
  };
  return (
    // Keyed by surface so a tab switch retries a page module that threw.
    <PageErrorBoundary key={surfaceId}>
      <SettingsPageBody def={def} ctx={ctx} registered={navRegistered} />
    </PageErrorBoundary>
  );
}

/**
 * Auth/status with the settings host's one cache policy (never stale in-place).
 * Exported because every editor page host (settings, collection, library) reads
 * the one document query rather than opening a second auth read.
 */
export function useAuthStatus(enabled: boolean) {
  return useQuery<AuthStatusPayload>({
    queryKey: ["auth", "status"],
    queryFn: () => apiJSON<AuthStatusPayload>("/auth/status"),
    staleTime: SETTINGS_QUERY_STALE,
    // One attempt: a failure is "no role" below, so a retry would only delay
    // the page the read no longer blocks.
    retry: false,
    enabled,
  });
}

/** `GET /defaults` (the shipped defaults view), read once per document. */
function useDefaults(enabled: boolean) {
  return useQuery<DefaultsPayload>({
    queryKey: ["defaults"],
    queryFn: () => apiJSON<DefaultsPayload>("/defaults"),
    staleTime: SETTINGS_QUERY_STALE,
    // Same rule: an absent defaults body is `{}`, never a blocked page.
    retry: false,
    enabled,
  });
}

interface PageBoundaryProps {
  children: ReactNode;
  /** The empty-message copy; the library host names its own page. */
  message?: string;
}

interface PageBoundaryState {
  error: Error | null;
}

/**
 * The one error boundary a page host keeps: a page module that throws would
 * otherwise take the shell, the nav, and the action region with it. A failed
 * read never reaches here (see the module comment). Exported so the collection
 * and library hosts reuse the same boundary instead of a second implementation.
 */
export class PageErrorBoundary extends Component<PageBoundaryProps, PageBoundaryState> {
  state: PageBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): PageBoundaryState {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  render(): ReactNode {
    const { error } = this.state;
    if (error !== null) {
      return (
        <ErrorBlock
          title="Page unavailable"
          message={
            error.message === ""
              ? (this.props.message ?? "This settings page could not be rendered.")
              : error.message
          }
        />
      );
    }
    return this.props.children;
  }
}

interface SettingsSkeletonProps {
  /** The page label once auth resolved but defaults are still loading. */
  label?: string;
  /** `false` drops the nav column for a host with no settings nav (library). */
  nav?: boolean;
}

/**
 * Final-height frame while auth/defaults resolve: header, empty nav slot, body,
 * footer. The nav becomes interactive only after auth resolves (state coverage
 * 8), so an admin page is never hinted while the role is unknown. Exported so
 * the collection and library hosts paint the same frame.
 */
export function SettingsSkeleton({ label, nav = true }: SettingsSkeletonProps): ReactElement {
  return (
    <div
      data-ui-surface="settings-skeleton"
      aria-busy="true"
      style={{
        display: "grid",
        gridTemplateRows: "56px minmax(0, 1fr) 56px",
        height: "100%",
        minHeight: 0,
        background: "var(--ui-bg)",
      }}
    >
      <div
        style={{
          borderBottom: "1px solid var(--ui-border)",
          background: "var(--ui-panel)",
        }}
      />
      <div
        style={{
          display: "grid",
          gridTemplateColumns: nav
            ? "clamp(180px, 16vw, 240px) minmax(0, 1fr)"
            : "minmax(0, 1fr)",
          minHeight: 0,
          overflow: "hidden",
        }}
      >
        {nav ? (
          <div
            style={{
              borderInlineEnd: "1px solid var(--ui-border)",
              background: "var(--ui-panel)",
            }}
          />
        ) : null}
        <div style={{ minHeight: 0, overflow: "hidden", padding: 24 }}>
          {label ? (
            <Skeleton height={16} width="30%" mb={16} />
          ) : null}
          <Skeleton height={20} width="45%" />
          <Skeleton height={12} mt={20} />
          <Skeleton height={12} mt={8} />
          <Skeleton height={12} mt={8} width="70%" />
        </div>
      </div>
      <div
        style={{
          borderTop: "1px solid var(--ui-border)",
          background: "var(--ui-panel)",
        }}
      />
    </div>
  );
}

interface SettingsPageBodyProps {
  def: SettingsPageDef;
  ctx: SettingsPageContext;
  /** Nav ids: the registered pages plus the four collection destinations. */
  registered: readonly SettingsTabId[];
}

/**
 * The page body, mounted only after auth and defaults resolve. Hooks live here
 * (not in the host) so a not-yet-resolved page never binds channels or starts a
 * load with an incomplete context.
 */
function SettingsPageBody({
  def,
  ctx,
  registered,
}: SettingsPageBodyProps): ReactElement {
  const { entry, isAdmin, host, surfaceId } = ctx;
  const navigate = useNavigate();

  // One channel list per page id; the context is resolved before this mounts.
  const channels = useMemo(() => def.channels?.(ctx) ?? [], [def.id]);
  const draft = useDraft(surfaceId, channels, { title: def.title });

  // A-14: Ctrl/Cmd+S goes into the one document registry, never a second scope.
  const bindings = useDraftKeyBinding(draft);
  useEffect(() => registerBindings(bindings), [bindings]);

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

  const entries = visibleSettingsTabs({ isAdmin, registered });

  return (
    <EditorShell
      host="page"
      title={def.title}
      scope={entry.scope}
      bounds={entry.bounds}
      surfaceId={surfaceId}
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
      actions={actionRegionProps(surfaceId, draft, {
        saveModel: entry.saveModel,
        title: def.title,
        destructive: def.destructive?.(ctx, draft),
      })}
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
      {def.render(ctx, draft)}
    </EditorShell>
  );
}
