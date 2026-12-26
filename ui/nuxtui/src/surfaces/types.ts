// Surface registry types (blueprint section 9): one definition per surface,
// usable in every host it allows (menu, page, panel, overlay, browser window,
// inline strip, or auth route).
import type { IconRef } from '@/design/icons';

export type SurfaceHost =
  | 'menu'
  | 'page'
  | 'panel'
  | 'overlay'
  | 'window'
  | 'inline'
  | 'route';

/** Context carried by a surface instance; routes encode it as query params. */
export type SurfaceContextKind =
  | 'profile'
  | 'chat'
  | 'entity'
  | 'host-bound'
  | 'kind+id'
  | 'library'
  | 'app';

export interface SurfaceContext {
  surfaceId: string;
  chatId?: string;
  tab?: string;
  turn?: number;
  entityKind?: string;
  entityId?: string;
  extra?: Record<string, string>;
}

/**
 * Overlay-host presentation, owned by the registry: `dialog` (default) renders
 * the centered modal frame, `slideover` renders the full-height side drawer
 * (right edge). Non-overlay hosts ignore it (`SurfaceHost` has no `rail`
 * value: framing-doc "rail" is the panel/menu/inline host family).
 */
export type SurfaceOverlayVariant = 'dialog' | 'slideover';

export interface SurfaceDefinition {
  id: string;
  title: (ctx?: SurfaceContext) => string;
  contexts: SurfaceContextKind[];
  hosts: SurfaceHost[];
  defaultHost: SurfaceHost;
  instanceKey: (ctx?: SurfaceContext) => string;
  /** Panel tab icon; panel host tabs read this definition (no separate icon map). */
  icon?: IconRef;
  /** Size of its own window until the person changes it; the browser's usual size without it. */
  windowSize?: { width: number; height: number };
  /** Lazy body module; the default export is the Vue component. */
  load: () => Promise<unknown>;
  /**
   * Store/host-bound dialog surfaces (media lightbox/inspector, guided dialog,
   * command palette) that own their DialogContainer/chrome and are mounted by
   * their owning store/host (SelfDialogHost in-app, or the /popout window host
   * for window-hosted media surfaces). `hosts` declares where that owner may
   * render them; they are never wrapped by the generic flat overlay dialog.
   */
  selfDialog?: boolean;
  /**
   * Registry/route/title declaration only: owned by a dedicated non-generic
   * host (`auth.step-up` = session-bound StepUpDialog + the /step-up AuthView
   * route). Not generically hostable: canHostSurface returns false for every
   * host, isFlatOverlaySurface is false, and openOverlay rejects it.
   */
  declaredOnly?: boolean;
  /**
   * Overlay-host frame variant for flat overlay surfaces (`overlay` host): the
   * generic overlay host renders `dialog` (default) as a centered modal and
   * `slideover` as a full-height right side drawer. Only the frame changes;
   * body/footer/chrome contracts stay identical.
   */
  /** Overlay that only shows something: a click beside it closes it. */
  informational?: boolean;
  overlayVariant?: SurfaceOverlayVariant;
  /** Wider centered modal, for a body with things side by side. */
  wide?: boolean;
}

export type { SurfaceDefinition as SurfaceDef };
