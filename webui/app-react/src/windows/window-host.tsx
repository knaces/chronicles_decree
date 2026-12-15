// The shell window layer (ui-foundation.md 6.7, 11, F-11). One standalone,
// pointer-events-none layer holds `Window.Group` and one `Window` per open key.
// It is a sibling of the shell regions, never inside a scrolling region, so
// windows paint above content and below Mantine menus/modals (z 100-149).
//
// The layer is a per-DOCUMENT service (ui-integration-remediation RM-1): the
// shell layout mounts the only one in the master document, and the popout route
// mounts its own in the popout document. A route or page never mounts a layer.
//
// Surface kinds come from `src/surfaces`: the frame's title and minimum size are
// the tab def's when the tab is registered, else the surface def's. The manager
// owns geometry and the open set; this file only renders controlled
// x/y/width/height and feeds drag/resize back. `Window.Group` owns z-order
// ("normalize"), so focus never writes a row. Reduced motion: no transition is
// applied on restore.
//
// Esc is delegated to the overlay stack: each mounted window pushes one entry
// and removes it on unmount, so only the topmost layer closes. Menus and
// popovers are not pushed (Mantine closes them itself). The layer also binds
// the stack's one document listener, so the app never attaches a second one.
// It publishes its `{manager, tabs}` pair to `windows/document-windows.ts` so a
// non-window module can open a key without a second manager or a context.
//
// Focus (a11y, P5 Phase 6): a frame is a non-modal `dialog` -- `aria-modal`
// false and its accessible name from `aria-labelledby` over a visually hidden
// title. The root is made programmatically focusable on mount, records the
// opener, and takes focus; on unmount it returns focus to the opener. A remount
// that already has focus inside the frame keeps it (dock/expand and a parent
// repaint never yank focus to the body).

import { useEffect, useId, useMemo, useReducer, useRef, useState, useSyncExternalStore } from "react";
import type { CSSProperties, ReactElement, ReactNode } from "react";
import { Window } from "@gfazioli/mantine-window";
import type { RowStore } from "../host/ui-state-row";
import type { UIStateClient } from "../host/ui-state-client";
import type { HostSync } from "../host/sync";
import {
  createPopoutGeometryPort,
  createPopoutRegistry,
  popoutRegistry,
} from "../host/popouts";
import type { PopoutGeometryPort, PopoutRegistry } from "../host/popouts";
import { findRowStore } from "../state/rows";
import { Z } from "../design/z-index";
import { SurfaceMenu, registerMenuSource } from "../shell/menu";
import type { TabRegistry } from "../shell/tabs/registry";
import { overlayStack } from "../shell/overlay-stack";
import { adoptSurfaceTabs } from "../surfaces/open";
import { popoutTargetFor } from "../surfaces/instances";
import { rememberFocus, restoreFocus } from "../a11y/focus-return";
import { bindDocumentWindows } from "./document-windows";
import { createGeometryPort, createWindowManager } from "./window-manager";
import type { GeometryPort, WindowManager } from "./window-manager";
import { windowActions } from "./window-actions";
import { showWindowLimit } from "./window-limit";
import { frameMinSize, surfaceDefFor, surfaceTitle } from "./window-surface";
import type { Geometry, WindowBounds } from "./window-geometry";

export interface WindowLayerContext {
  uiId?: string;
  client?: UIStateClient;
  sync?: HostSync;
  rows: Map<string, RowStore>;
}

export interface OverlayEntryLike {
  kind: "window" | "dialog" | "spotlight" | "lightbox";
  onEsc?: () => void;
}

export interface OverlayStackLike {
  push(entry: OverlayEntryLike): string;
  remove(id: string): void;
  /** Present on a real stack; the layer mounts the one document listener. */
  bind?(): () => void;
}

export interface WindowLayerProps {
  context: WindowLayerContext;
  tabs: TabRegistry;
  manager?: WindowManager;
  renderSurface?: (key: string) => ReactNode;
  overlay?: OverlayStackLike;
  /** Merged over the layer's root style; a mount supplies only its stacking. */
  style?: CSSProperties;
  /**
   * Reconciles the persisted open set into this tab registry whenever the
   * manager's open set changes (boot read, reload). Only the master layout
   * passes it: a popout or the dev sink must not adopt the master's row into its
   * own tab registry.
   */
  restoreOnMount?: boolean;
  /**
   * Popout-route single-window mode: a string renders exactly that key even
   * when the shared `windows/registry` row has no entry for it; `null` renders
   * none. Absent is the master/shell layer, which renders only keys whose host
   * is `"window"` and never a key handed to a popout.
   */
  onlyKey?: string | null;
}

const EMPTY_GEOMETRY: GeometryPort = {
  get: () => undefined,
  load: async () => {},
  save: () => {},
};

const EMPTY_SNAPSHOT = { open: [] as string[], host: {} as Record<string, "window" | "popout"> };

const ROOT_STYLE: CSSProperties = { position: "absolute", inset: 0, pointerEvents: "none" };

/** Visually hidden but still the `aria-labelledby` name source. */
const TITLE_STYLE: CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
};

function noopSubscribe(): () => void {
  return () => {};
}

function viewportBounds(): WindowBounds {
  if (typeof window === "undefined") return { width: 1280, height: 800 };
  return { width: window.innerWidth || 1280, height: window.innerHeight || 800 };
}

/**
 * Builds (or reuses) the manager bound to the `windows/registry` row. With a
 * `uiId`/`client`/`sync` context the popout registry persists its geometry in
 * the `windows/popouts` row; without one the module singleton keeps the
 * in-memory behavior.
 */
export function useWindowManager(
  context: WindowLayerContext,
  tabs: TabRegistry,
): WindowManager | undefined {
  const registry = findRowStore(context, "windows", "registry");
  const uiId = context.uiId;
  const client = context.client;
  const sync = context.sync;
  const rows = context.rows;
  const managerRef = useRef<WindowManager | null>(null);

  const created = useMemo(() => {
    if (!registry) return undefined;
    const wired = uiId !== undefined && client !== undefined && sync !== undefined;
    const geometry: GeometryPort = wired
      ? createGeometryPort({ uiId, client, rows, sync })
      : EMPTY_GEOMETRY;
    let popoutGeometry: PopoutGeometryPort | undefined;
    let popouts: Pick<PopoutRegistry, "open" | "focus" | "requestClose" | "isOpen" | "prune"> =
      popoutRegistry;
    if (wired) {
      popoutGeometry = createPopoutGeometryPort({ uiId, client, rows, sync });
      popouts = createPopoutRegistry({ uiId, geometry: popoutGeometry });
    }
    const manager = createWindowManager({
      registry,
      tabs,
      geometry,
      popouts,
      // The instance key's own projection: `party@chat:12` pops out as
      // `/window/party?chat=12`, and `turn-detail@chat:12#turn:7` keeps its turn
      // (R-1). No second serializer; `route: false` kinds yield no target.
      popoutTarget: popoutTargetFor,
      bounds: viewportBounds,
      sync,
      // The manager reports the cap without knowing what a dialog is; the layer
      // answers with the overflow sheet.
      onLimit: (key) => {
        const target = managerRef.current;
        if (target) showWindowLimit({ manager: target, key });
      },
    });
    return { manager, popoutGeometry };
  }, [registry, tabs, uiId, client, sync, rows]);

  const manager = created?.manager;

  useEffect(() => {
    managerRef.current = manager ?? null;
    return () => {
      if (managerRef.current === manager) managerRef.current = null;
    };
  }, [manager]);

  // Releases the geometry and popout subscriptions the memo created; an
  // injected manager is owned by its caller.
  useEffect(() => {
    if (!created) return;
    return () => {
      created.manager.dispose();
      created.popoutGeometry?.dispose?.();
    };
  }, [created]);

  useEffect(() => {
    if (!manager || typeof window === "undefined") return;
    const onResize = () => manager.boundsChanged();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [manager]);

  return manager;
}

interface WindowFrameProps {
  manager: WindowManager;
  windowKey: string;
  tabs: TabRegistry;
  renderSurface?: (key: string) => ReactNode;
  overlay: OverlayStackLike;
}

function WindowFrame({
  manager,
  windowKey,
  tabs,
  renderSurface,
  overlay,
}: WindowFrameProps): ReactElement | null {
  const [ready, setReady] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  // `useId` yields `:r0:`; the colons are stripped so the id is usable as a CSS
  // selector and matches the disclosure-body convention in the stream.
  const titleId = `window-title-${useId().replace(/:/g, "")}`;

  useEffect(() => {
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    const id = overlay.push({ kind: "window", onEsc: () => void manager.close(windowKey) });
    return () => overlay.remove(id);
  }, [overlay, manager, windowKey]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    rememberFocus(windowKey);
    // The library props type omits the div element props it forwards at runtime,
    // so the programmatic focus target marker is set here instead of as a prop.
    root.setAttribute("tabindex", "-1");
    // The library always emits its own `aria-label={title}` and Mantine's
    // `filterProps` drops an explicitly undefined prop, so the attribute cannot
    // be unset from JSX. Remove it here: `aria-labelledby` over the hidden title
    // span is the one name source, with no second, competing label.
    root.removeAttribute("aria-label");
    if (!root.contains(document.activeElement)) root.focus({ preventScroll: true });
    return () => restoreFocus(windowKey);
  }, [windowKey]);

  const geometry = manager.geometryOf(windowKey);
  if (!geometry) return null;

  const def = surfaceDefFor(windowKey);
  const title = tabs.def(windowKey)?.title ?? (def ? surfaceTitle(def, windowKey) : windowKey);
  const content = renderSurface ? renderSurface(windowKey) : (tabs.def(windowKey)?.render() ?? null);
  const min = frameMinSize(windowKey);

  const update = (next: Partial<Geometry>, persist: boolean): void => {
    const base = manager.geometryOf(windowKey);
    if (!base) return;
    manager.setGeometry(windowKey, { ...base, ...next }, { persist });
  };

  return (
    <SurfaceMenu kind="window" target={windowKey}>
      <Window
        ref={rootRef}
        opened
        title={title}
        withinPortal={false}
        initialZIndex={Z.window}
        maxZIndex={Z.windowMax}
        persistState={false}
        withScrollArea={false}
        withToolsButton={false}
        withCloseButton
        withCollapseButton
        keepInBounds
        draggable="both"
        resizable="both"
        collapsed={geometry.collapsed}
        x={geometry.x}
        y={geometry.y}
        width={geometry.width}
        height={geometry.height}
        minWidth={min.width}
        minHeight={min.height}
        maxWidth="92vw"
        maxHeight="88dvh"
        onPositionChange={({ x, y }) => update({ x, y }, false)}
        onSizeChange={({ width, height }) => update({ width, height }, false)}
        onDragEnd={() => {
          const current = manager.geometryOf(windowKey);
          if (current) manager.setGeometry(windowKey, current, { persist: true });
        }}
        onResizeEnd={() => {
          const current = manager.geometryOf(windowKey);
          if (current) manager.setGeometry(windowKey, current, { persist: true });
        }}
        onClose={() => void manager.close(windowKey)}
        aria-modal="false"
        aria-labelledby={titleId}
        // `minWidth` above is the library's gesture floor (it parses px/vw/%);
        // this is the CSS floor that can never exceed the viewport, which is what
        // resolves the 320px-versus-92vw contradiction on a narrow window.
        style={{ pointerEvents: "auto", minWidth: `min(${min.width}px, 92vw)` }}
        data-ui-surface={`window:${windowKey}`}
        data-ui-ready={ready ? "surface" : undefined}
      >
        <span id={titleId} data-ui-window-title style={TITLE_STYLE}>
          {title}
        </span>
        {content}
      </Window>
    </SurfaceMenu>
  );
}

/** The shell window layer. Render as a sibling of the shell regions. */
export function WindowLayer(props: WindowLayerProps): ReactElement {
  const created = useWindowManager(props.context, props.tabs);
  const manager = props.manager ?? created;
  const overlay = props.overlay ?? overlayStack;
  const injectedBind = overlay.bind;
  const snapshot = useSyncExternalStore(
    manager ? manager.subscribe : noopSubscribe,
    manager ? manager.snapshot : () => EMPTY_SNAPSHOT,
  );
  // The frames read `tabs.def(key)` while rendering, so the layer also repaints on
  // a registry change: a def registered after mount (the P5.1b bridge, on the reload
  // and popout paths) has to paint its window body. A counter, not the registry
  // snapshot, so a test double's uncached snapshot cannot loop the store hook.
  const [, repaint] = useReducer((tick: number) => tick + 1, 0);
  useEffect(() => props.tabs.subscribe(repaint), [props.tabs]);

  // The one document-level Esc owner: an injected stack that binds is used as
  // is, otherwise the shell singleton. Nothing else in the app calls `bind`.
  useEffect(() => {
    return injectedBind ? injectedBind.call(overlay) : overlayStack.bind();
  }, [overlay, injectedBind]);

  useEffect(() => {
    if (!manager) return;
    return registerMenuSource("window", (target) =>
      windowActions(manager, typeof target === "string" ? target : String(target)),
    );
  }, [manager]);

  // The persisted open set needs its tabs back after a reload. The boot read is
  // async, so the open set can arrive after mount: reconcile on every change of
  // the open keys (restore is idempotent and only opens missing tab hosts). The
  // defs land first so `tabs.open` can host a restored key (bridge).
  const openKey = snapshot.open.join("\n");
  useEffect(() => {
    if (!props.restoreOnMount || !manager) return;
    const open = manager.snapshot().open;
    adoptSurfaceTabs(props.tabs, open);
    manager.restore(open.map((key) => ({ key })));
  }, [manager, props.restoreOnMount, props.tabs, openKey]);

  // The one published port: the effective manager (injected or created) with
  // the registry that renders its bodies. A popout route pins its own key so
  // the adapter keeps that def even when the shared registry row has no entry.
  useEffect(() => {
    if (!manager) return undefined;
    const pinnedKeys = typeof props.onlyKey === "string" ? [props.onlyKey] : undefined;
    return bindDocumentWindows(
      pinnedKeys === undefined
        ? { manager, tabs: props.tabs }
        : { manager, tabs: props.tabs, pinnedKeys },
    );
  }, [manager, props.tabs, props.onlyKey]);

  const visibleKeys =
    props.onlyKey !== undefined
      ? props.onlyKey === null
        ? []
        : [props.onlyKey]
      : snapshot.open.filter((key) => snapshot.host[key] === "window");

  return (
    <div data-ui-surface="window-layer" style={{ ...ROOT_STYLE, ...props.style }}>
      {manager ? (
        <Window.Group
          id="main"
          withinPortal={false}
          initialZIndex={Z.window}
          maxZIndex={Z.windowMax}
          zIndexStrategy="normalize"
          showToolsButton={false}
          style={{ position: "relative", width: "100%", height: "100%" }}
        >
          {visibleKeys.map((key) => (
            <WindowFrame
              key={key}
              manager={manager}
              windowKey={key}
              tabs={props.tabs}
              renderSurface={props.renderSurface}
              overlay={overlay}
            />
          ))}
        </Window.Group>
      ) : null}
    </div>
  );
}
