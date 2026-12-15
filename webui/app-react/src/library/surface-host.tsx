// The one library surface host (ui-remaining-surfaces.md 13 Phase 7, D-7-1).
// `/<ui>/library/<kind>` and the chat-scoped `lorebook` window/popout mount the
// same `LibrarySurfaceDef` through this component: one `EditorShell`, one
// `useDraft`, one active selection, and the surface's footer as the only action
// region.
//
// The host takes the three things the two callers disagree on and nothing else:
// `host` (page/window/popout), `scope` (the shell's scope badge) and `onClose`
// (the caller's close action, which `EditorShell` runs through `requestLeave`).
// Auth, kind resolution, and the page's landing redirect stay in the page
// caller, so a window body never inherits a page redirect.
//
// Identity is the caller's: the page passes `library:<kind>`, a window passes its
// instance key (`lorebook@chat:12`), so the two hosts never share a draft, a
// dirty verdict, or a channel id (D-7-4). A `window` host renders no transfer
// control because the P2 title bar owns Close; `page` and `popout` do.
//
// Layout is the page's: `bounds="fill"` and `scroll="panes"`, because a library
// surface owns its own scroll regions (`CollectionWorkspace` panes, the
// lorebook's three lists). The shell's track stays `mode: "command"` so the
// detail footer is the one region (D-P4B-3).

import { useEffect, useState } from "react";
import type { CSSProperties, ReactElement } from "react";
import type { CollectionSelection } from "../collections/selection";
import { useDraft, useDraftKeyBinding } from "../editor/draft-controller";
import { EditorShell } from "../editor/editor-shell";
import type { ActionRegionProps } from "../editor/action-region";
import type { EditorTransferHost } from "../editor/editor-surface";
import type { EditorScope } from "../editor/types";
import { actionRegionProps } from "../settings/page-kit";
import { registerBindings } from "../shell/key-scope";
import type { LibrarySurfaceContext, LibrarySurfaceDef } from "./surface";

const ROOT_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  height: "100%",
  minHeight: 0,
  minWidth: 0,
};

export interface LibrarySurfaceHostProps {
  /** The surface context; its `surfaceId` is the draft and guard identity. */
  ctx: LibrarySurfaceContext;
  def: LibrarySurfaceDef;
  /** The editor host: `page` on the route, `window`/`popout` in a surface body. */
  host: EditorTransferHost;
  scope: EditorScope;
  /** The shell title and the action region's `surfaceTitle`. */
  title: string;
  /** The caller's close action; `EditorShell` runs it through `requestLeave`. */
  onClose(): void;
}

export function LibrarySurfaceHost({
  ctx,
  def,
  host,
  scope,
  title,
  onClose,
}: LibrarySurfaceHostProps): ReactElement {
  const { surfaceId } = ctx;
  const [selection, setSelection] = useState<CollectionSelection>(null);
  const channels = def.channels?.(ctx, selection) ?? [];
  const draft = useDraft(surfaceId, channels, { title });

  // A-14: Ctrl/Cmd+S goes into the one document registry, never a second scope.
  const bindings = useDraftKeyBinding(draft);
  useEffect(() => registerBindings(bindings), [bindings]);

  const destructive = def.destructive?.(ctx, draft);
  // The surface's footer: one draft action region, destructive included.
  const fullActions: ActionRegionProps = actionRegionProps(surfaceId, draft, {
    saveModel: "draft",
    title,
    ...(destructive === undefined ? {} : { destructive }),
  });
  // The shell's track: no footer, so the detail footer is the only region.
  const shellActions: ActionRegionProps = {
    ...actionRegionProps(surfaceId, draft, { saveModel: "draft", title }),
    mode: "command",
  };

  return (
    <div data-ui-library-surface-host={host} style={ROOT_STYLE}>
      <EditorShell
        host={host}
        title={title}
        scope={scope}
        bounds="fill"
        surfaceId={surfaceId}
        scroll="panes"
        actions={shellActions}
        transfer={host === "window" ? undefined : { onClose }}
      >
        {def.render({
          ctx,
          draft,
          actions: fullActions,
          selection,
          onSelect: setSelection,
        })}
      </EditorShell>
    </div>
  );
}
