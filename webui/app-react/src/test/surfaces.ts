// Test-only surfaces fixture (ui-remaining-surfaces.md 5.2, Phase 1 exit). It
// wires the real seams one `openSurface` call touches: a real `TabRegistry` over a
// row-store double, a real `WindowManager` over the `windows/registry` double, a
// popout registry stub, and the document port they publish to.
//
// `src/test/rows.ts` stays the row-selector fixture; this one owns the tab/window
// host so an opener test asserts hosts instead of mocks.

import type { PopoutTarget } from "../host/popouts";
import type { UIStateClient } from "../host/ui-state-client";
import { createRowStore } from "../host/ui-state-row";
import type { RowStore } from "../host/ui-state-row";
import { createTabRegistry } from "../shell/tabs/registry";
import type { TabDef, TabRegistry } from "../shell/tabs/registry";
import { popoutTargetFor } from "../surfaces/instances";
import { bindDocumentWindows } from "../windows/document-windows";
import { createWindowManager } from "../windows/window-manager";
import type { GeometryPort, WindowManager } from "../windows/window-manager";

const NO_CLIENT = {
  get: async () => undefined,
  queue: () => {},
  flush: async () => {},
} as unknown as UIStateClient;

const NO_GEOMETRY: GeometryPort = {
  get: () => undefined,
  load: async () => {},
  save: () => {},
};

const BOUNDS = { width: 1280, height: 900 };

function rowStore(namespace: string, key: string, value: unknown): RowStore {
  const store = createRowStore({ uiId: "test-ui", namespace, key, client: NO_CLIENT });
  store.set(value);
  return store;
}

export interface SurfaceHarness {
  tabs: TabRegistry;
  manager: WindowManager;
  windows: RowStore;
  /** Every target the manager handed to the popout registry, in order. */
  popoutTargets: PopoutTarget[];
  /** One tab def per instance key, so `open`/`move` have a record to host. */
  registerTab(key: string, kind: string): void;
  dispose(): void;
}

/** Binds the document port `openSurface` reads; call `dispose` in `afterEach`. */
export function surfaceHarness(): SurfaceHarness {
  const windows = rowStore("windows", "registry", { open: [], host: {} });
  const tabs = createTabRegistry({ store: rowStore("tabs", "rails", undefined) });
  const popoutTargets: PopoutTarget[] = [];
  const manager = createWindowManager({
    registry: windows,
    tabs,
    geometry: NO_GEOMETRY,
    // The production projection, so a popout assertion covers the real
    // instance-key -> P1-target path instead of the manager's raw-key fallback.
    popoutTarget: popoutTargetFor,
    bounds: () => BOUNDS,
    popouts: {
      open: (target) => {
        popoutTargets.push(target);
        return "opened";
      },
      focus: () => true,
      requestClose: () => {},
      isOpen: () => false,
      prune: () => [],
    },
  });
  const unbind = bindDocumentWindows({ manager, tabs });
  return {
    tabs,
    manager,
    windows,
    popoutTargets,
    registerTab(key, kind) {
      const def: TabDef = {
        id: key,
        kind,
        title: key,
        render: () => null,
        defaultHost: "window",
      };
      tabs.register(def);
    },
    dispose() {
      unbind();
      manager.dispose();
    },
  };
}
