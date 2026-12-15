// The settings page registry (ui-editor-shell.md 9.2.2, A-15).
//
// Adding a page is one new file under `src/settings/pages/` plus one tab-map row
// -- never an edit to a shared module. This is what lets S2-S5 add pages in
// parallel. `src/settings/pages/` may be empty (S1 lands the host before the
// first page), and an empty registry redirects `/settings/<tab>` to `/`.
//
// The glob excludes `*.test.tsx`: page tests live beside their page (one test
// per page), and a test module is not a page declaration.
//
// The registry is the single answer to "does this page exist": `visibleSettingsTabs`
// filters every non-gate row by these ids, so an id whose module has not landed
// is absent and redirecting instead of a live link to a missing component.
// Structural failures (no `page` export, duplicate id, id outside the tab map)
// throw at module load instead of rendering a broken nav.

import { SETTINGS_TAB_MAP, isSettingsTabId } from "./tab-map";
import type { SettingsTabId } from "./tab-map";
import type { SettingsPageDef, SettingsPageModule } from "./page-kit";

const modules = import.meta.glob<SettingsPageModule>(
  ["./pages/*.tsx", "!./pages/*.test.tsx"],
  { eager: true },
);

/**
 * Validates discovered modules into a tab-map-ordered map. Exported so the
 * registry invariants are testable without touching the file system.
 */
export function buildSettingsPages(
  discovered: Readonly<Record<string, SettingsPageModule>>,
): ReadonlyMap<SettingsTabId, SettingsPageDef> {
  const found = new Map<SettingsTabId, SettingsPageDef>();
  for (const [path, module] of Object.entries(discovered)) {
    const page = module?.page;
    if (!page || typeof page !== "object") {
      throw new Error(`settings page registry: ${path} does not export \`page\``);
    }
    const id: unknown = page.id;
    if (typeof id !== "string" || !isSettingsTabId(id)) {
      throw new Error(
        `settings page registry: ${path} declares id "${String(id)}" that is not in the tab map`,
      );
    }
    if (found.has(id)) {
      throw new Error(`settings page registry: duplicate page id "${id}"`);
    }
    found.set(id, page);
  }

  const ordered = new Map<SettingsTabId, SettingsPageDef>();
  for (const entry of SETTINGS_TAB_MAP) {
    const page = found.get(entry.id);
    if (page) ordered.set(entry.id, page);
  }
  return ordered;
}

export const SETTINGS_PAGES: ReadonlyMap<SettingsTabId, SettingsPageDef> =
  buildSettingsPages(modules);

/** Registered ids in tab-map order (nav, Spotlight, and `?tab=` all read it). */
export function registeredSettingsTabs(): SettingsTabId[] {
  return [...SETTINGS_PAGES.keys()];
}

export function settingsPageFor(id: SettingsTabId): SettingsPageDef | undefined {
  return SETTINGS_PAGES.get(id);
}
