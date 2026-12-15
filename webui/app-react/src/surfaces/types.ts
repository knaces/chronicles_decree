// Surface vocabulary (ui-remaining-surfaces.md 5.1, 5.3; ui-integration-remediation
// R1.1/RM-2/RM-3). One `SurfaceKind` per surface the app can host. The window
// manager, the window menu, the popout host, the tab registry, and the rail
// defaults all resolve a kind here; no other module defines the vocabulary.
//
// A def carries two groups of fields. The runtime group is what
// `windows/window-manager.ts` reads for one key: `title`, `defaultSize`,
// `minSize`, `transient`, `transfers`, and the lazy `load` module. The table
// group is the P5 row: `hosts`, `defaultHost`, `route`, `popout`, `legacy`,
// `instance`, and `usesDraft`.
//
// `transfers` is the manager's only gate (R1.2): the window menu offers Dock,
// Expand, and Pop out from it, and an absent or empty list is Close only. It must
// stay consistent with `hosts` -- `registerSurface` refuses a def whose transfer
// has no matching host, because a Dock entry without a rail host is a dead
// control. Sizes come from `sizes.ts` alone; a def spreads `sizeFor(kind)` and
// never names a width or height literal.

import type { ComponentType } from "react";

export type SurfaceKind =
  | "party"
  | "lore"
  | "queue"
  | "notifications"
  | "media"
  | "history"
  | "turn-detail"
  | "context"
  | "starred"
  | "lorebook"
  | "chat-settings"
  | "settings"
  | "guided"
  | "dev";

/** Every host a surface may be declared for (ui-remaining-surfaces.md 6). */
export type SurfaceHost = "rail-left" | "rail-right" | "window" | "page" | "popout";

/** A default host is always an in-app host: a popout is a transfer, never a default. */
export type SurfaceDefaultHost = Exclude<SurfaceHost, "popout">;

/**
 * How many live instances a kind may have (ui-remaining-surfaces.md 6, "Instance
 * rules"): one per chat, one per chat and turn, one global, or one session-only.
 */
export type SurfaceInstanceRule = "chat" | "chat+turn" | "global" | "transient";

/**
 * Host transfers the window menu may offer. `"page"` is expand-to-page: the tab
 * host the window moves to. The tokens are the manager's, not a second list.
 */
export type SurfaceTransfer = "left" | "right" | "page" | "popout";

export interface SurfaceSize {
  width: number;
  height: number;
}

/** The props a surface body receives from the host that renders it. */
export interface SurfaceProps {
  windowKey: string;
  kind: SurfaceKind;
}

/**
 * One surface instance, the identity `surfaces/instances.ts` serializes. `tab` is
 * the active in-surface tab (a search param), never part of the identity key: one
 * chat-settings window serves every tab. `chatId` is a number or the raw chat id
 * string the router accepts (`host/url.ts` `isChatId`), so an alphanumeric id is
 * never rewritten into something the router would reject.
 */
export interface SurfaceInstance {
  kind: SurfaceKind;
  chatId?: number | string;
  tab?: string;
  turnId?: number;
  /** Opaque segment for `transient` surfaces (`guided@chat:12#universe#greeting`). */
  key?: string;
}

export interface SurfaceDef {
  kind: SurfaceKind;
  /** A fixed title, or a per-instance projection of the window key. */
  title: string | ((key: string) => string);
  /**
   * One legacy `?window=` value (section 6/7). Absent for a surface that never had
   * one; the non-surface legacy values (`debug`, `global-lorebook`, `ui-kit`) stay
   * in `host/url.ts`, which owns the route grammar (RM-4).
   */
  legacy?: string;
  /** Declared hosts; never "all of them" (section 6). */
  hosts: readonly SurfaceHost[];
  defaultHost: SurfaceDefaultHost;
  /** Whether a URL or popout may address the surface. `false` is programmatic only. */
  route: boolean;
  /** Whether the surface may be popped out into its own document. */
  popout: boolean;
  instance: SurfaceInstanceRule;
  defaultSize: SurfaceSize;
  minSize?: SurfaceSize;
  /** Never persisted and never restored across a reload. */
  transient?: boolean;
  transfers?: readonly SurfaceTransfer[];
  /** Registers a dirty predicate and a save handler (P4A editor surfaces). */
  usesDraft?: boolean;
  load: () => Promise<{ default: ComponentType<SurfaceProps> }>;
}
