// The tab map is the only settings id list in the React app, so these tests
// assert counts, memberships, and gate sets -- never a second flat id list.

import { describe, expect, it } from "vitest";
import { settingsPath } from "../host/url";
import {
  DEFAULT_SETTINGS_TAB,
  SETTINGS_GROUP_ORDER,
  SETTINGS_SPOTLIGHT_PREFIX,
  SETTINGS_TAB_COUNT,
  SETTINGS_TAB_MAP,
  groupSettingsTabs,
  isSettingsTabId,
  legacySettingsTab,
  resolveSettingsTab,
  settingsGroups,
  settingsSpotlightEntries,
  settingsTabEntry,
  settingsTabIds,
  visibleSettingsTabs,
} from "./tab-map";
import type { SettingsGroup, SettingsTabId } from "./tab-map";

/** Derived from the map itself; the "all pages registered" fixture. */
const ALL_IDS = SETTINGS_TAB_MAP.map((entry) => entry.id);

/** Plan 5.1 group membership; the map remains the runtime owner. */
const PLAN_GROUPS: ReadonlyArray<readonly [SettingsGroup, readonly SettingsTabId[]]> = [
  ["Profile", ["chat-config", "defaults", "compression", "scroll"]],
  ["Generation", ["connections", "connection-roles", "queue", "images"]],
  ["Data", ["quick-replies", "regex", "shared"]],
  ["Account", ["profile", "about", "debug"]],
  ["Admin", ["system", "compression-server", "companion", "backup", "users"]],
];

describe("settings tab map", () => {
  it("has one unique id per row and a count derived from the map", () => {
    const ids = settingsTabIds();
    expect(ids).toHaveLength(19);
    expect(SETTINGS_TAB_COUNT).toBe(19);
    expect(SETTINGS_TAB_COUNT).toBe(SETTINGS_TAB_MAP.length);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(settingsTabEntry(id)?.id).toBe(id);
      expect(isSettingsTabId(id)).toBe(true);
    }
    expect(isSettingsTabId("nope")).toBe(false);
    expect(isSettingsTabId("")).toBe(false);
    expect(settingsTabEntry("nope")).toBeUndefined();
  });

  it("gives every row a real bounds and an owner", () => {
    for (const entry of SETTINGS_TAB_MAP) {
      expect(["form", "page", "fill"], entry.id).toContain(entry.bounds);
      expect(["P4A", "P4B", "gate"], entry.id).toContain(entry.owner);
      expect(entry.label.length, entry.id).toBeGreaterThan(0);
    }
  });

  it("gates exactly two rows, leaving 17 reachable once P4B registers", () => {
    const gated = SETTINGS_TAB_MAP.filter((entry) => entry.owner === "gate");
    expect(gated.map((entry) => entry.id).sort()).toEqual(["companion", "compression-server"]);
    for (const entry of gated) expect(typeof entry.gate).toBe("string");

    const reachable = visibleSettingsTabs({ isAdmin: true, registered: ALL_IDS });
    expect(reachable).toHaveLength(17);
    expect(reachable.some((entry) => entry.owner === "gate")).toBe(false);
  });

  it("matches plan 5.1 group order and membership", () => {
    const groups = groupSettingsTabs(SETTINGS_TAB_MAP);
    expect(groups.map((bucket) => bucket.group)).toEqual([...SETTINGS_GROUP_ORDER]);
    for (const [group, ids] of PLAN_GROUPS) {
      const bucket = groups.find((candidate) => candidate.group === group);
      expect(bucket?.entries.map((entry) => entry.id), group).toEqual([...ids]);
    }

    // The visible grouping keeps that order and drops only the gated Admin rows.
    const visible = settingsGroups({ isAdmin: true, registered: ALL_IDS });
    expect(visible.map((bucket) => bucket.group)).toEqual([...SETTINGS_GROUP_ORDER]);
    expect(
      visible.find((bucket) => bucket.group === "Admin")?.entries.map((entry) => entry.id),
    ).toEqual(["system", "backup", "users"]);
  });

  it("keeps the plan's labels verbatim", () => {
    const verbatim: ReadonlyArray<readonly [SettingsTabId, string]> = [
      ["chat-config", "Chat Config"],
      ["defaults", "Defaults"],
      ["compression", "Compression (browser)"],
      ["scroll", "Scroll & context"],
      ["connection-roles", "Connection roles"],
      ["queue", "Global queue"],
      ["images", "Image defaults"],
      ["quick-replies", "Quick replies"],
      ["regex", "Regex rules"],
      ["shared", "Shared folders"],
      ["profile", "Profile & account"],
      ["compression-server", "Compression (server)"],
    ];
    for (const [id, label] of verbatim) expect(settingsTabEntry(id)?.label, id).toBe(label);
  });

  it("hides gated, unregistered, and admin rows without leaving empty groups", () => {
    // Without registration every row is absent: the registry is the answer.
    expect(visibleSettingsTabs({ isAdmin: true })).toHaveLength(0);

    const anonymous = visibleSettingsTabs({ isAdmin: false, registered: ALL_IDS });
    expect(anonymous).toHaveLength(14);
    expect(anonymous.some((entry) => entry.owner === "P4B")).toBe(true);
    expect(anonymous.some((entry) => entry.scope === "admin")).toBe(false);
    expect(anonymous.map((entry) => entry.id)).toEqual(
      SETTINGS_TAB_MAP.filter(
        (entry) => entry.owner !== "gate" && entry.scope === "profile",
      ).map((entry) => entry.id),
    );

    const admin = visibleSettingsTabs({ isAdmin: true, registered: ALL_IDS });
    expect(admin).toHaveLength(17);
    expect(admin.filter((entry) => entry.scope === "admin")).toHaveLength(3);

    // The Admin group is empty for a non-admin, so its bucket is dropped.
    expect(
      settingsGroups({ isAdmin: false, registered: ALL_IDS }).map((bucket) => bucket.group),
    ).not.toContain("Admin");
    expect(groupSettingsTabs([])).toEqual([]);
  });

  it("filters every non-gate row by registration", () => {
    const onlyDefaults = visibleSettingsTabs({ isAdmin: false, registered: ["defaults"] });
    expect(onlyDefaults.map((entry) => entry.id)).toEqual(["defaults"]);
    expect(visibleSettingsTabs({ isAdmin: false, registered: ["compression-server"] })).toEqual(
      [],
    );
  });

  it("registers P4B rows for any scope once registered", () => {
    const registered = visibleSettingsTabs({ isAdmin: false, registered: ["connections"] });
    expect(registered.map((entry) => entry.id)).toContain("connections");
    expect(registered.map((entry) => entry.id)).not.toContain("users");
  });

  it("redirects unknown, unauthorized, gated, and unregistered ids to the first page", () => {
    const anonymous = { isAdmin: false, registered: ALL_IDS };
    for (const raw of ["nope", "", null, undefined, "system", "compression-server"]) {
      const resolved = resolveSettingsTab(raw, anonymous);
      expect(resolved.entry.id, String(raw)).toBe(DEFAULT_SETTINGS_TAB);
      expect(resolved.redirect, String(raw)).toBe(true);
    }

    // A valid admin id is still unregistered until its page module exists.
    expect(resolveSettingsTab("system", { isAdmin: true })).toMatchObject({ redirect: true });

    expect(resolveSettingsTab("system", { isAdmin: true, registered: ALL_IDS })).toEqual({
      entry: settingsTabEntry("system"),
      redirect: false,
    });
    expect(resolveSettingsTab("connections", { isAdmin: false })).toMatchObject({
      redirect: true,
    });
    expect(
      resolveSettingsTab("connections", { isAdmin: false, registered: ["connections"] }),
    ).toMatchObject({ entry: { id: "connections" }, redirect: false });
    expect(resolveSettingsTab("users", { isAdmin: true })).toMatchObject({
      redirect: true,
    });
  });

  it("maps the legacy ids once, including the defaults collision", () => {
    expect(legacySettingsTab("appearance")).toBe("chat-config");
    expect(legacySettingsTab("history")).toBe("chat-config");
    expect(legacySettingsTab("generation")).toBe("connections");
    // The old `defaults` was connection roles; the new page is profile defaults.
    expect(legacySettingsTab("defaults")).toBe("connection-roles");
    expect(settingsTabEntry("defaults")?.group).toBe("Profile");
    for (const raw of ["nope", "", "chat-config", "users"]) {
      expect(legacySettingsTab(raw), raw).toBeNull();
    }
  });

  it("builds spotlight entries for visible pages only", () => {
    const ctx = { uiId: "react", isAdmin: true, registered: ALL_IDS };
    const visible = visibleSettingsTabs(ctx);
    const entries = settingsSpotlightEntries(ctx);
    expect(entries).toHaveLength(visible.length);
    expect(entries.map((entry) => entry.id)).toEqual(visible.map((entry) => entry.id));
    for (const entry of entries) {
      expect(entry.href).toBe(settingsPath("react", entry.id));
      expect(entry.label.startsWith(SETTINGS_SPOTLIGHT_PREFIX)).toBe(true);
    }
    const ids = entries.map((entry) => entry.id);
    expect(ids).not.toContain("compression-server");
    expect(ids).not.toContain("companion");
    expect(
      settingsSpotlightEntries({ uiId: "react", isAdmin: false, registered: ALL_IDS }),
    ).toHaveLength(14);
  });
});
