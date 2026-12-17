// Surface registry types (blueprint section 9): one definition per surface,
// usable in every host it allows (rail, overlay, page, browser window).

export type SurfaceHost = 'rail-left' | 'rail-right' | 'overlay' | 'page' | 'window';

/** Context carried by a surface instance; routes encode it as query params. */
export type SurfaceContextKind = 'chat' | 'entity' | 'profile' | 'none';

export interface SurfaceContext {
  surfaceId: string;
  chatId?: string;
  tab?: string;
  turn?: number;
  entityKind?: string;
  entityId?: string;
  extra?: Record<string, string>;
}

export interface SurfaceDefinition {
  id: string;
  title: (ctx?: SurfaceContext) => string;
  contexts: SurfaceContextKind[];
  hosts: SurfaceHost[];
  defaultHost: SurfaceHost;
  instanceKey: (ctx?: SurfaceContext) => string;
  /** Lazy body module; the default export is the Vue component. */
  load: () => Promise<unknown>;
  /**
   * True for dialogs that bind directly to store state (lightbox, inspector,
   * guided). They render themselves and are never wrapped by OverlayHost.
   */
  selfDialog?: boolean;
}

export type { SurfaceDefinition as SurfaceDef };
