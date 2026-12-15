// The collection surface contract (ui-collections-guided.md 6.1, on top of
// ui-editor-shell.md 9.2.2). A collection surface declares what a settings page
// declares -- `channels` + `render` (+ an optional destructive action) -- plus
// the selection:
//
// - The host owns one `useDraft` per surface and one active selection (C-02), so
//   `channels(ctx, selection)` returns the channels of the selected entity only
//   (ids `${surfaceId}#${entryKey}`, plan 5.2). A selection change is a new
//   channel key, which the controller's own load effect picks up.
// - The surface owns the `CollectionWorkspace` layout and places the full
//   `actions` prop in `CollectionDetail.footer`; the shell renders no second
//   action region (ui-editor-shell.md 6).
//
// Type-only: no React, no registry, no I/O.

import type { ReactNode } from "react";
import type { CollectionSelection } from "../../collections/selection";
import type { ActionRegionDestructive, ActionRegionProps } from "../../editor/action-region";
import type { DraftChannel, DraftController } from "../../editor/draft-controller";
import type { HostContext } from "../../host/host-boot";
import type { SettingsTabEntry } from "../tab-map";
import type { CollectionTabId } from "./collection-tabs";

/** What every collection surface receives; the host resolves all of it. */
export interface CollectionSurfaceContext {
  uiId: string;
  isAdmin: boolean;
  entry: SettingsTabEntry;
  /** `settings:<tab>`; channels add `#<entryKey>`. */
  surfaceId: string;
  /** rows + UIStateClient (tab transfer and row reads). */
  host: HostContext;
}

/** One surface render: the draft, the footer props, and the live selection. */
export interface CollectionSurfaceProps {
  ctx: CollectionSurfaceContext;
  draft: DraftController;
  /** The un-suppressed footer props (including `destructive`). */
  actions: ActionRegionProps;
  selection: CollectionSelection;
  onSelect(key: string | null): void;
}

/** One collection declaration (E-02 on top of the collection workspace). */
export interface CollectionSurfaceDef {
  id: CollectionTabId;
  title: string;
  /** Channels for the current selection; `[]` for no selection. */
  channels?(ctx: CollectionSurfaceContext, selection: CollectionSelection): DraftChannel<unknown>[];
  destructive?(
    ctx: CollectionSurfaceContext,
    draft: DraftController,
  ): ActionRegionDestructive | undefined;
  render(props: CollectionSurfaceProps): ReactNode;
}

/** The file contract discovered by `settings/collections/registry.ts`. */
export type CollectionSurfaceModule = { surface: CollectionSurfaceDef };
