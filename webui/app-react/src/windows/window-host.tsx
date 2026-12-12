// The shell window layer (ui-foundation.md 6.7, 11, F-11). One standalone,
// pointer-events-none layer holds `Window.Group` and one `Window` per open key.
// It is a sibling of the shell regions, never inside a scrolling region, so
// windows paint above content and below Mantine menus/modals (z 100-149).
//
// Geometry is owned by `window-manager.ts`; this file only renders controlled
// x/y/width/height and feeds drag/resize back. `Window.Group` owns z-order
// ("normalize"), so focus never writes a row. Reduced motion: no transition is
// applied on restore.
//
// Esc is delegated to the overlay stack: each mounted window pushes one entry
// and removes it on unmount, so only the topmost layer closes. Menus and
// popovers are not pushed (Mantine closes them itself). The layer also binds
// the stack's one document listener, so the app never attaches a second one.

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ReactElement, ReactNode } from "react";
import { Window } from "@gfazioli/mantine-window";
import type { RowStore } from "../host/ui-state-row";
import type { UIStateClient } from "../host/ui-state-client";
import type { HostSync } from "../host/sync";
import { popoutRegistry } from "../host/popouts";
import { findRowStore } from "../state/rows";
import { Z } from "../design/z-index";
import { SurfaceMenu, registerMenuSource } from "../shell/menu";
import type { MenuAction } from "../shell/menu";
import type { TabRegistry } from "../shell/tabs/registry";
import { overlayStack } from "../shell/overlay-stack";
import { createGeometryPort, createWindowManager } from "./window-manager";
import type { GeometryPort, WindowManager } from "./window-manager";
import { MIN_SIZE } from "./window-geometry";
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
}

const EMPTY_GEOMETRY: GeometryPort = {
  get: () => undefined,
  load: async () => {},
  save: () => {},
};

const EMPTY_SNAPSHOT = { open: [] as string[], host: {} as Record<string, "window" | "popout"> };

function noopSubscribe(): () => void {
  return () => {};
}

function viewportBounds(): WindowBounds {
  if (typeof window === "undefined") return { width: 1280, height: 800 };
  return { width: window.innerWidth || 1280, height: window.innerHeight || 800 };
}

/** Builds (or reuses) the manager bound to the `windows/registry` row. */
export function useWindowManager(
  context: WindowLayerContext,
  tabs: TabRegistry,
): WindowManager | undefined {
  const registry = findRowStore(context, "windows", "registry");
  const uiId = context.uiId;
  const client = context.client;
  const sync = context.sync;
  const rows = context.rows;

  const manager = useMemo(() => {
    if (!registry) return undefined;
    const geometry =
      uiId !== undefined && client !== undefined && sync !== undefined
        ? createGeometryPort({ uiId, client, rows, sync })
        : EMPTY_GEOMETRY;
    return createWindowManager({
      registry,
      tabs,
      geometry,
      popouts: popoutRegistry,
      bounds: viewportBounds,
      sync,
    });
  }, [registry, tabs, uiId, client, sync, rows]);

  // Releases the geometry-port and popout subscriptions that the memo created;
  // an injected manager is owned by its caller.
  useEffect(() => {
    if (!manager) return;
    return () => manager.dispose();
  }, [manager]);

  useEffect(() => {
    if (!manager || typeof window === "undefined") return;
    const onResize = () => manager.boundsChanged();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [manager]);

  return manager;
}

function windowActions(manager: WindowManager, key: string): MenuAction[] {
  return [
    { id: "window.dockLeft", label: "Dock left", run: () => void manager.dock(key, "left") },
    { id: "window.dockRight", label: "Dock right", run: () => void manager.dock(key, "right") },
    { id: "window.expand", label: "Expand to page", run: () => void manager.expand(key) },
    { id: "window.popout", label: "Pop out", run: () => void manager.popout(key) },
    { id: "window.close", label: "Close", danger: true, run: () => void manager.close(key) },
  ];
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

  useEffect(() => {
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    const id = overlay.push({ kind: "window", onEsc: () => void manager.close(windowKey) });
    return () => overlay.remove(id);
  }, [overlay, manager, windowKey]);

  const geometry = manager.geometryOf(windowKey);
  if (!geometry) return null;

  const title = tabs.def(windowKey)?.title ?? windowKey;
  const content = renderSurface ? renderSurface(windowKey) : (tabs.def(windowKey)?.render() ?? null);

  const update = (next: Partial<Geometry>, persist: boolean): void => {
    const base = manager.geometryOf(windowKey);
    if (!base) return;
    manager.setGeometry(windowKey, { ...base, ...next }, { persist });
  };

  return (
    <SurfaceMenu kind="window" target={windowKey}>
      <Window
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
        minWidth={MIN_SIZE.width}
        minHeight={MIN_SIZE.height}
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
        style={{ pointerEvents: "auto" }}
        data-ui-surface={`window:${windowKey}`}
        data-ui-ready={ready ? "surface" : undefined}
      >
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

  return (
    <div
      data-ui-surface="window-layer"
      style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
    >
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
          {snapshot.open.map((key) => (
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
