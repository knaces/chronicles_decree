// The library surface contract (ui-collections-guided.md 6.7, on top of
// ui-editor-shell.md 9.2.2). Same shape as the settings collection surface --
// `channels` + `render` (+ an optional destructive action) -- keyed by
// `LibraryKind` instead of a settings tab. The library host owns the one
// `useDraft` and the selection; the surface owns the workspace layout and places
// the full `actions` prop in `CollectionDetail.footer`.
//
// Type-only: no React, no registry, no I/O.

import type { ReactNode } from "react";
import type { CollectionSelection } from "../collections/selection";
import type { ActionRegionDestructive, ActionRegionProps } from "../editor/action-region";
import type { DraftChannel, DraftController } from "../editor/draft-controller";
import type { LibraryKind } from "./kinds";

/**
 * What every library surface receives; the host resolves all of it. The two host
 * forms (library page, chat-scoped window/popout) disagree on exactly two things
 * -- the identity and the chat -- so the context carries those as plain values
 * and no `HostContext`: a window body has no shell host to hand over, and the
 * content never read one (ui-remaining-surfaces.md 13 Phase 7, C-28).
 */
export interface LibrarySurfaceContext {
  /** Fail closed: an absent or failed role read is `false`. */
  isAdmin: boolean;
  kind: LibraryKind;
  /**
   * The draft, channel, and guard identity: `library:<kind>` on the page host,
   * the surface instance key (`lorebook@chat:12`) on a window/popout host, so the
   * two hosts never share a draft or a dirty verdict (ui-remaining-surfaces.md
   * D-7-4). Channels add `#<entryKey>` to it.
   */
  surfaceId: string;
  /**
   * The chat beneath the surface as the wire spells it: the page host passes the
   * shell's `HostContext.chatId`, a window/popout body passes its instance key's
   * numeric chat. `null` means no chat, and a chat-scoped strip is absent rather
   * than disabled (D-7-3).
   */
  chatId: string | null;
}

/** One surface render: the draft, the footer props, and the live selection. */
export interface LibrarySurfaceProps {
  ctx: LibrarySurfaceContext;
  draft: DraftController;
  /** The un-suppressed footer props (including `destructive`). */
  actions: ActionRegionProps;
  selection: CollectionSelection;
  onSelect(key: string | null): void;
}

/** One library declaration. */
export interface LibrarySurfaceDef {
  id: LibraryKind;
  title: string;
  /** Channels for the current selection; `[]` for no selection. */
  channels?(ctx: LibrarySurfaceContext, selection: CollectionSelection): DraftChannel<unknown>[];
  destructive?(
    ctx: LibrarySurfaceContext,
    draft: DraftController,
  ): ActionRegionDestructive | undefined;
  render(props: LibrarySurfaceProps): ReactNode;
}

/** The file contract discovered by `library/registry.ts`. */
export type LibrarySurfaceModule = { surface: LibrarySurfaceDef };
