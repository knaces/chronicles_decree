// The single Mantine provider and the theme pipeline entry point
// (ui-foundation.md F-01/F-02/F-04/F-21). Reads one `theme/active` row and one
// `prefs/safeMode` row, projects the normalized UiConfig onto the Mantine theme,
// the CSS-variable resolver, and `<style id="ui-tokens">`. Reads never write: a
// missing row renders the shipped defaults with zero PUT requests.

import { lazy, Suspense, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { MantineProvider } from "@mantine/core";
import type { MantineColorScheme, MantineColorSchemeManager } from "@mantine/core";
import { ModalsProvider } from "@mantine/modals";
import { AnnounceHost } from "../a11y/announcer";
import { applyCustomCss } from "./custom-css";
import { AppNotifications } from "./notifications";
import { applyUiCssVars, buildCssVariablesResolver, buildMantineTheme } from "./theme-adapter";
import { getThemePreview, subscribeThemePreview } from "./theme-preview";
import { resolveThemeEnvelope } from "./ui-config";
import type { ColorScheme } from "./ui-config";
import type { RowStore } from "../host/ui-state-row";
import { findRowStore, useRowValue } from "../state/rows";
import { SpotlightShell } from "../shell/spotlight";

/** Keep the address lookup importable here for `main.ts`; the owner is rows.ts. */
export { findRowStore };

/**
 * The one fullscreen image viewer is document-global (a popout needs it too) and
 * belongs to its own chunk, so it mounts here beside the spotlight behind
 * `lazy()`. The store is module-level, so an open requested before the chunk
 * lands is painted as soon as the provider mounts.
 */
const LightboxHost = lazy(async () => {
  const module = await import("../media/lightbox");
  return { default: module.LightboxHost };
});

export interface AppProvidersProps {
  /** `theme/active` row store; absent renders the shipped envelope. */
  themeStore?: RowStore;
  /** `prefs/safeMode` row store; absent means custom CSS is enabled. */
  safeModeStore?: RowStore;
  children?: ReactNode;
}

/**
 * Mantine's color scheme manager only reads and writes its own localStorage
 * key; the `theme/active` row is the only owner. `get` reports the boot scheme
 * and every setter is a no-op, which is why the provider also passes
 * `forceColorScheme` -- the manager cannot switch at runtime.
 */
function createStaticColorSchemeManager(scheme: ColorScheme): MantineColorSchemeManager {
  const resolved: MantineColorScheme = scheme === "contrast" ? "dark" : scheme;
  return {
    get: () => resolved,
    set: () => {},
    subscribe: () => {},
    unsubscribe: () => {},
    clear: () => {},
  };
}

export function AppProviders({ themeStore, safeModeStore, children }: AppProvidersProps) {
  const themeValue = useRowValue(themeStore);
  const safeModeValue = useRowValue(safeModeStore);
  const safeMode = safeModeValue === true;
  // The Appearance form's runtime preview outranks the committed row; clearing
  // it (Discard, unmount, or after Save) paints the row again with no write.
  const preview = useSyncExternalStore(subscribeThemePreview, getThemePreview);

  const resolved = useMemo(
    () => resolveThemeEnvelope(preview ?? themeValue),
    [preview, themeValue],
  );
  const config = resolved.config;
  const theme = useMemo(() => buildMantineTheme(config), [config]);
  const resolver = useMemo(() => buildCssVariablesResolver(config), [config]);
  const colorSchemeManager = useMemo(
    () => createStaticColorSchemeManager(config.colorScheme),
    [config.colorScheme],
  );

  useLayoutEffect(() => {
    applyUiCssVars(config);
    applyCustomCss(config.customCss, { safeMode });
  }, [config, safeMode]);

  return (
    <MantineProvider
      theme={theme}
      cssVariablesResolver={resolver}
      colorSchemeManager={colorSchemeManager}
      forceColorScheme={config.colorScheme === "contrast" ? "dark" : config.colorScheme}
      defaultColorScheme="dark"
    >
      <ModalsProvider>
        <AppNotifications />
        <AnnounceHost />
        <SpotlightShell />
        <Suspense fallback={null}>
          <LightboxHost />
        </Suspense>
        {children}
      </ModalsProvider>
    </MantineProvider>
  );
}
