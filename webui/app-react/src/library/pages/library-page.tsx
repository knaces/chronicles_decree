// The library page host (ui-collections-guided.md 5.5/6.7, on top of
// ui-editor-shell.md 9.2.2). `/<ui>/library/<kind>` is a page editor like a
// settings page, with no settings nav: one `LibrarySurfaceHost` around a
// `CollectionWorkspace`, one `useDraft` per surface, and one active selection.
//
// This module owns the page-only half: the auth read, the kind grammar already
// gated by the router, the landing redirect for a kind whose surface has not
// landed, and the page boundary. The shell, the draft, the selection, and the
// action regions live in `../surface-host`, which the chat-scoped `lorebook`
// window body mounts too (ui-remaining-surfaces.md 13 Phase 7, D-7-1/D-7-2), so
// the page never hands a window its redirect and the two hosts share one
// content path.
//
// Auth fails closed (a failed read is "no role") and an unregistered kind
// redirects to the landing route with no copy.

import type { ReactElement } from "react";
import { Navigate, useNavigate } from "@tanstack/react-router";
import { libraryRoute, useHost } from "../../host/router";
import { workspaceReturnPath } from "../../host/return-path";
import type { HostContext } from "../../host/host-boot";
import { PageErrorBoundary, SettingsSkeleton, useAuthStatus } from "../../settings/settings-page";
import { isLibraryKind, librarySurfaceId, libraryTitle } from "../kinds";
import type { LibraryKind } from "../kinds";
import { LIBRARY_SURFACES } from "../registry";
import { LibrarySurfaceHost } from "../surface-host";
import type { LibrarySurfaceContext, LibrarySurfaceDef } from "../surface";

/** The route entry: the live host and kind resolve here, never in the view. */
export interface LibraryPageHostProps {
  /** Defaults to the glob registry; tests mount the view with a fixture map. */
  surfaces?: ReadonlyMap<LibraryKind, LibrarySurfaceDef>;
}

/** `/<ui>/library/<kind>`; the router gates the kind grammar before this. */
export function LibraryPageHost({
  surfaces = LIBRARY_SURFACES,
}: LibraryPageHostProps = {}): ReactElement {
  const host = useHost();
  const { kind } = libraryRoute.useParams();
  return <LibraryPageView host={host} kind={kind} surfaces={surfaces} />;
}

export interface LibraryPageViewProps {
  host: HostContext;
  /** The requested kind (already grammar-gated by the router). */
  kind: string;
  surfaces: ReadonlyMap<LibraryKind, LibrarySurfaceDef>;
}

/**
 * Auth, resolution, and the one boundary. An unregistered kind is a replace to
 * `/` with no copy, so the page never advertises a surface that has not landed.
 */
export function LibraryPageView({
  host,
  kind,
  surfaces,
}: LibraryPageViewProps): ReactElement {
  const auth = useAuthStatus(true);
  const isAdmin = auth.data?.user?.role === "admin";

  if (auth.isPending) return <SettingsSkeleton nav={false} />;
  if (!isLibraryKind(kind)) return <Navigate to="/" replace />;
  const def = surfaces.get(kind);
  if (!def) return <Navigate to="/" replace />;

  const surfaceId = librarySurfaceId(kind);
  const ctx: LibrarySurfaceContext = {
    isAdmin,
    kind,
    surfaceId,
    chatId: host.chatId,
  };
  return (
    // Keyed by surface so a kind switch starts with no selection and retries a
    // surface module that threw.
    <PageErrorBoundary key={surfaceId} message="This library page could not be rendered.">
      <LibraryPageBody ctx={ctx} def={def} />
    </PageErrorBoundary>
  );
}

interface LibraryPageBodyProps {
  ctx: LibrarySurfaceContext;
  def: LibrarySurfaceDef;
}

/**
 * The page caller: the surface host at the page host, `profile` scope, and the
 * workspace return path as its close. `EditorShell` runs `onClose` through
 * `requestLeave(surfaceId, ...)` itself, so the guard is not wrapped twice.
 */
function LibraryPageBody({ ctx, def }: LibraryPageBodyProps): ReactElement {
  const navigate = useNavigate();
  return (
    <LibrarySurfaceHost
      ctx={ctx}
      def={def}
      host="page"
      scope="profile"
      title={libraryTitle(ctx.kind)}
      onClose={() => {
        void navigate({ to: workspaceReturnPath() });
      }}
    />
  );
}
