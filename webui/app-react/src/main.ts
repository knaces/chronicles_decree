// CSS import order is the cascade contract (ui-foundation.md 6.5): the layer
// statement first, then the Mantine layer sheets, then the two app layers. The
// global reduced-motion override is a `ui-base` sheet, so it lands between the
// tokens and the component styles.
// `@mantine/modals` ships no css of its own (9.9.1), so there is none to import.
// The contextmenu sheet is imported unconditionally because the layer order
// names it; its provider mounts per screen only (F-10a).
import "./design/layers.css";
import "@mantine/core/styles.layer.css";
import "mantine-contextmenu/styles.layer.css";
import "@mantine/notifications/styles.layer.css";
import "@mantine/spotlight/styles.layer.css";
import "@gfazioli/mantine-window/styles.layer.css";
import "@gfazioli/mantine-border-animate/styles.layer.css";
import "./design/tokens.css";
import "./a11y/reduced-motion.css";
import "./design/app.css";

import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { AppProviders, findRowStore } from "./design/mantine-provider";
import { HostBootHalted, bootstrapHost } from "./host/host-boot";
import { mountRouter } from "./host/router";
import { isKitchenSinkPath } from "./dev/kitchen-sink-path";
import { createTabRegistry } from "./shell/tabs/registry";
import { installEditorLeaveGuard } from "./editor/leave-guard";
import { installDirtyCountUnloadGuard } from "./editor/unload-guard";

// App-lifetime guard installs (ui-editor-shell.md 4.7/4.8). Both are
// module-level registries, not React state, so one install covers every surface
// mount/unmount. `host/host-boot.ts` stays UI-free: it is node-testable and must
// not import the dialog/React stack.
//
// Order matters for the leave guard: it also registers the router navigation
// blocker (close paths 3/4/5), so it must run AFTER `mountRouter` has created the
// router; installing at module scope would register against no router and leave
// those paths unguarded. The unload guard has no such dependency.
//
// Dirty state is NOT observable: `form.isDirty` has no change feed, so the
// listener cannot arm itself. `refreshUnloadGuard()` is the required driver for
// every dirty transition (0 -> N arms the `beforeunload` listener, N -> 0
// removes it); the draft store owns that call. Without a caller the guard stays
// inert, and no path here may hide that.
let releaseLeaveGuard: (() => void) | null = null;
const releaseUnloadGuard = installDirtyCountUnloadGuard();

// The mounted router, so a hot update can tear the React root down before the
// module re-runs and boots a second one over the same `#root`.
let mountedRouter: { unmount(): void } | null = null;

// Vite re-runs this module on edit; releasing first keeps a hot update from
// stacking a second guard or a second unload listener.
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    mountedRouter?.unmount();
    mountedRouter = null;
    releaseUnloadGuard();
    releaseLeaveGuard?.();
    releaseLeaveGuard = null;
  });
}

// Placeholder shell class so the `[data-shell-class]` token rules are live
// before the shell exists; Phase 2's responsive ladder replaces it.
document.documentElement.dataset.shellClass ??= "wide";

void bootstrapHost({
  // Runs after boot step 4, so `normalizeLegacyRoute` has already replaced the
  // url exactly once: the router reads the normalized pathname on creation.
  mount: (context) => {
    const el = document.getElementById("root");
    if (!el) return;

    // DEV-only primitive bed. The branch and the dynamic import are both folded
    // out of the production entry; no static import of `./dev/kitchen-sink`
    // exists. Read the path HERE, not before `bootstrapHost`: a legacy
    // `?window=ui-kit` deep link normalizes to the sink path during boot.
    const devKitchen = import.meta.env.DEV && isKitchenSinkPath(location.pathname);

    if (devKitchen) {
      const tabsStore = findRowStore(context, "tabs", "rails");
      if (!tabsStore) {
        console.error("kitchen sink: tabs/rails row missing");
        return;
      }
      void import("./dev/kitchen-sink").then(({ KitchenSink }) => {
        createRoot(el).render(
          createElement(
            AppProviders,
            {
              themeStore: findRowStore(context, "theme", "active"),
              safeModeStore: findRowStore(context, "prefs", "safeMode"),
            },
            createElement(KitchenSink, {
              context,
              tabs: createTabRegistry({ store: tabsStore }),
            }),
          ),
        );
        requestAnimationFrame(() => {
          el.dataset.uiReady = "surface";
        });
        releaseLeaveGuard = installEditorLeaveGuard();
      });
      return;
    }

    mountedRouter = mountRouter(el, context);
    // After the router exists: the guard registers the navigation blocker here.
    releaseLeaveGuard = installEditorLeaveGuard();
    requestAnimationFrame(() => {
      el.dataset.uiReady = "surface";
    });
  },
}).catch((err) => {
  // The gate is already on screen; one line is enough for the console.
  if (err instanceof HostBootHalted) {
    console.error(err.message);
    return;
  }
  console.error("host: boot failed", err);
});
