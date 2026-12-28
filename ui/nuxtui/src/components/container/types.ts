/**
 * Presentational types for the container skeleton layer (`components/container/`).
 * Vendor-free on purpose: the surfaces registry (sub-scope 1.7) and feature
 * surfaces reuse these shapes without importing Nuxt UI types.
 */
import type { IconRef } from '@/design/icons';

/** Top-level container chrome variant; drives header chrome defaults. */
export type ContainerVariant = 'page' | 'panel' | 'dialog' | 'window';

/** Room one field of a FieldGroup gets. */
export type FieldCell = 'short' | 'line' | 'text';

/** Side a docked panel region occupies inside the workspace. */
export type PanelSide = 'left' | 'right';

/** Tab entry rendered by ContainerTabs, PanelRegion, and EditorShell. */
export interface SurfaceTab {
  id: string;
  label: string;
  icon?: IconRef;
}

/** A tab a panel can show, and where it is open now if not here. */
export interface PanelTabChoice extends SurfaceTab {
  elsewhere?: 'other-side' | 'window';
}

/** One pane descriptor for USplitter composition; fixed widths are parent-owned. */
export interface PaneDescriptor {
  id: string;
  title?: string;
  minWidth?: number;
  maxWidth?: number;
  /** Defined only for a collapsible fixed pane; expanded width stays in widths. */
  collapsed?: boolean;
  /**
   * Flexible pane (typically the last detail pane): min-width only, grows to
   * fill remaining layout space with no max clamp while other panes stay
   * px-clamped.
   */
  flex?: boolean;
}

/** Draft conflict state rendered inline by FormFooter/EditorShell. */
export interface FooterConflict {
  message: string;
  current?: unknown;
}

/** Footer action descriptor (extra / destructive footer buttons). */
export interface FooterAction {
  id: string;
  label: string;
  icon?: IconRef;
  disabled?: boolean;
}

/**
 * Minimal structural entry for AppTopBar/shell dropdown menus. Matches the
 * shape UDropdownMenu consumes; the menu registry feeds it.
 */
export interface TopBarMenuItem {
  label?: string;
  icon?: IconRef;
  type?: 'label' | 'separator' | 'link' | 'checkbox';
  disabled?: boolean;
  to?: string;
  /** Force the link active independent of the route (vendor item `active`). */
  active?: boolean;
  /** Current-destination marker forwarded to the rendered link anchor. */
  'aria-current'?: 'page';
  onSelect?: (event: Event) => void;
  children?: TopBarMenuItem[];
}

/**
 * One primary destination in the AppTopBar inline nav (md+) and the
 * below-md hamburger dropdown. `active` is resolved by the owner from the
 * current route path; this layer only renders the descriptor.
 */
export interface TopBarNavItem {
  id: string;
  label: string;
  path: string;
  /** A line stands between two neighbours of different groups. */
  group?: string;
  active: boolean;
}
