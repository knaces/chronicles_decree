// Registry structural invariants (ui-editor-shell.md 9.2.2/A-15): one page per
// tab-map id, tab-map order, and a loud failure for a broken module.
//
// The completeness gate below derives every expectation from `SETTINGS_TAB_MAP`
// and the registry itself, never from a second list: a P4A row without a gate
// must have its page, a P4B/gated row must not, and a page's channels must be
// stable for one context.

import { describe, expect, it } from "vitest";
import type { ReactElement } from "react";
import type { HostContext } from "../host/host-boot";
import type { UIStateClient } from "../host/ui-state-client";
import { fakeRowStore, fakeRows } from "../test/rows";
import {
  buildSettingsPages,
  registeredSettingsTabs,
  SETTINGS_PAGES,
  settingsPageFor,
} from "./page-registry";
import type { SettingsPageContext, SettingsPageDef, SettingsPageModule } from "./page-kit";
import {
  SETTINGS_TAB_COUNT,
  SETTINGS_TAB_MAP,
  isSettingsTabId,
  settingsTabEntry,
  visibleSettingsTabs,
} from "./tab-map";
import type { SettingsTabEntry, SettingsTabId } from "./tab-map";

/** The map widened to its row contract so `gate` is readable on every row. */
const TAB_ROWS: readonly SettingsTabEntry[] = SETTINGS_TAB_MAP;

/** A row this phase must ship: P4A-owned and not behind a gate. */
function isPhaseRow(entry: SettingsTabEntry): boolean {
  return entry.owner === "P4A" && entry.gate === undefined;
}

/**
 * The smallest context a page's `channels()` needs: the `theme/active` row store
 * for Chat Config and nothing network-backed. No production seam is added.
 */
function channelContext(id: SettingsTabId): SettingsPageContext {
  const entry = settingsTabEntry(id);
  if (!entry) throw new Error(`${id} is missing from the tab map`);
  const host = {
    uiId: "test",
    client: {} as UIStateClient,
    rows: fakeRows(fakeRowStore({ namespace: "theme", key: "active" }, undefined)),
    sync: {},
    profileName: "tester",
    chatId: null,
    read: async () => {},
  } as unknown as HostContext;
  return {
    uiId: "test",
    isAdmin: true,
    entry,
    surfaceId: `settings:${id}`,
    defaults: {},
    host,
  };
}

function fakePage(id: SettingsTabId): SettingsPageDef {
  return {
    id,
    title: id,
    render: (): ReactElement => <div />,
  };
}

function moduleFor(id: SettingsTabId): SettingsPageModule {
  return { page: fakePage(id) };
}

describe("settings page registry", () => {
  it("keeps tab-map order regardless of module discovery order", () => {
    const pages = buildSettingsPages({
      "./pages/z.tsx": moduleFor("system"),
      "./pages/a.tsx": moduleFor("chat-config"),
      "./pages/m.tsx": moduleFor("defaults"),
    });
    expect([...pages.keys()]).toEqual(["chat-config", "defaults", "system"]);
  });

  it("rejects a module without a page export", () => {
    expect(() =>
      buildSettingsPages({
        "./pages/bad.tsx": {} as SettingsPageModule,
      }),
    ).toThrow(/does not export `page`/);
  });

  it("rejects a duplicate page id", () => {
    expect(() =>
      buildSettingsPages({
        "./pages/a.tsx": moduleFor("defaults"),
        "./pages/b.tsx": moduleFor("defaults"),
      }),
    ).toThrow(/duplicate/);
  });

  it("rejects an id outside the tab map", () => {
    expect(() =>
      buildSettingsPages({
        "./pages/a.tsx": {
          page: { id: "nope", title: "Nope", render: () => null },
        } as unknown as SettingsPageModule,
      }),
    ).toThrow(/not in the tab map/);
  });

  it("exposes only tab-map ids and never a gated id by accident", () => {
    for (const id of SETTINGS_PAGES.keys()) {
      expect(isSettingsTabId(id)).toBe(true);
    }
    // The shipped registry may be empty in S1; every landed page must be in the
    // map, which is the only membership rule the registry can assert here.
    expect(SETTINGS_PAGES.size).toBeLessThanOrEqual(SETTINGS_TAB_MAP.length);
  });

  it("answers existence and id order from the one map", () => {
    expect(registeredSettingsTabs()).toEqual([...SETTINGS_PAGES.keys()]);
    for (const entry of SETTINGS_TAB_MAP) {
      const page = settingsPageFor(entry.id);
      expect(page === undefined).toBe(!SETTINGS_PAGES.has(entry.id));
      if (page) expect(page.id).toBe(entry.id);
    }
  });
});

describe("settings page registry completeness against the tab map", () => {
  const registered = registeredSettingsTabs();

  it("registers exactly the ungated P4A rows, each under its own id", () => {
    const expected = TAB_ROWS.filter(isPhaseRow).map((entry) => entry.id);
    expect(registered).toEqual(expected);
    expect(SETTINGS_TAB_COUNT).toBe(19);
    expect(registered).toHaveLength(13);

    for (const entry of TAB_ROWS.filter(isPhaseRow)) {
      expect(settingsPageFor(entry.id)?.id, entry.id).toBe(entry.id);
    }
  });

  it("leaves every P4B row and every gated row absent from the registry", () => {
    const absent = TAB_ROWS.filter(
      (entry) => entry.owner === "P4B" || entry.gate !== undefined,
    );
    expect(absent).toHaveLength(6);

    for (const entry of absent) {
      expect(registered, entry.id).not.toContain(entry.id);
      expect(settingsPageFor(entry.id), entry.id).toBeUndefined();
    }
  });

  it("hides admin rows from non-admins and includes them for admins", () => {
    const anonymous = visibleSettingsTabs({ isAdmin: false, registered });
    const admin = visibleSettingsTabs({ isAdmin: true, registered });
    const adminRows = TAB_ROWS.filter((entry) => entry.scope === "admin");
    const registeredAdmin = adminRows.filter((entry) => registered.includes(entry.id));

    // Only the ungated admin pages are registered this phase.
    expect(registeredAdmin.map((entry) => entry.id).sort()).toEqual(["backup", "system"]);

    const anonymousIds = anonymous.map((entry) => entry.id);
    for (const entry of adminRows) {
      expect(anonymousIds, entry.id).not.toContain(entry.id);
    }
    for (const entry of registeredAdmin) {
      expect(admin.map((row) => row.id), entry.id).toContain(entry.id);
    }

    expect(admin.map((entry) => entry.id)).toEqual(registered);
    expect(anonymous.filter((entry) => entry.scope === "admin")).toEqual([]);
    expect(anonymous).toHaveLength(registered.length - registeredAdmin.length);
  });

  it("gives every registered page a title, a render, and stable channel ids", () => {
    for (const [id, page] of SETTINGS_PAGES) {
      expect(page.id, id).toBe(id);
      expect(page.title.length, id).toBeGreaterThan(0);
      expect(typeof page.render, id).toBe("function");
    }

    for (const [id, page] of SETTINGS_PAGES) {
      const buildChannels = page.channels;
      if (buildChannels === undefined) continue;
      const ctx = channelContext(id);
      const first = buildChannels(ctx).map((channel) => channel.id);
      const second = buildChannels(ctx).map((channel) => channel.id);
      expect(second, id).toEqual(first);
      // Two channels under one id would make a save ambiguous.
      expect(new Set(first).size, id).toBe(first.length);
    }
  });
});
