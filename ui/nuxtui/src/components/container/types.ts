/**
 * Presentational types for the container skeleton layer (`components/container/`).
 * Vendor-free on purpose: the surfaces registry (sub-scope 1.7) and feature
 * surfaces reuse these shapes without importing Nuxt UI types.
 */
import type { IconRef } from '@/design/icons';

/** Top-level container chrome variant; drives header chrome defaults. */
export type ContainerVariant = 'page' | 'panel' | 'dialog' | 'window';

/** Side a docked panel region occupies inside the workspace. */
export type PanelSide = 'left' | 'right';

/** Tab entry rendered by ContainerTabs, PanelRegion, and EditorShell. */
export interface SurfaceTab {
  id: string;
  label: string;
  icon?: IconRef;
}

/** One pane descriptor for SplitPaneLayout (1-3 panes, widths owned by parent). */
export interface PaneDescriptor {
  id: string;
  title?: string;
  minWidth?: number;
  maxWidth?: number;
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
 * Minimal structural entry for the AppTopBar GlobalDropdownMenu placeholder.
 * Matches the shape UDropdownMenu consumes; the menu registry (1.7) feeds it.
 */
export interface TopBarMenuItem {
  label?: string;
  icon?: IconRef;
  type?: 'label' | 'separator' | 'link' | 'checkbox';
  disabled?: boolean;
  onSelect?: (event: Event) => void;
  children?: TopBarMenuItem[];
}
