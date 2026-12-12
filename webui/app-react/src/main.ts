// CSS import order is the cascade contract (ui-foundation.md 6.5): the layer
// statement first, then the Mantine layer sheets, then the two app layers.
// `@mantine/modals` ships no css of its own (9.9.1), so there is none to import.
import "./design/layers.css";
import "@mantine/core/styles.layer.css";
import "@mantine/notifications/styles.layer.css";
import "@mantine/spotlight/styles.layer.css";
import "@gfazioli/mantine-window/styles.layer.css";
import "@gfazioli/mantine-border-animate/styles.layer.css";
import "./design/tokens.css";
import "./design/app.css";

import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { AppProviders, findRowStore } from "./design/mantine-provider";
import { HostBootHalted, bootstrapHost } from "./host/host-boot";
import { isKitchenSinkPath } from "./dev/kitchen-sink-path";
import { createTabRegistry } from "./shell/tabs/registry";

// Placeholder shell class so the `[data-shell-class]` token rules are live
// before the shell exists; Phase 2's responsive ladder replaces it.
document.documentElement.dataset.shellClass ??= "wide";

// DEV-only primitive bed. The branch and the dynamic import are both folded
// out of the production entry; no static import of `./dev/kitchen-sink` exists.
const devKitchen = import.meta.env.DEV && isKitchenSinkPath(location.pathname);

void bootstrapHost({
  mount: (context) => {
    const el = document.getElementById("root");
    if (!el) return;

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
      });
      return;
    }

    createRoot(el).render(
      createElement(AppProviders, {
        themeStore: findRowStore(context, "theme", "active"),
        safeModeStore: findRowStore(context, "prefs", "safeMode"),
      }),
    );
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
