// The collection id list (ui-collections-guided.md 5.6): four ids that the tab
// map already carries, labels read from the map rather than restated.

import { describe, expect, it } from "vitest";
import {
  COLLECTION_TAB_IDS,
  collectionTitles,
  isCollectionTab,
} from "./collection-tabs";
import { SETTINGS_TAB_MAP, settingsTabEntry } from "../tab-map";

describe("collection tabs", () => {
  it("names exactly the four collection-owned rows", () => {
    expect([...COLLECTION_TAB_IDS]).toEqual([
      "connections",
      "quick-replies",
      "regex",
      "users",
    ]);
    for (const id of COLLECTION_TAB_IDS) {
      expect(isCollectionTab(id), id).toBe(true);
    }
  });

  it("rejects every other settings id and unknown input", () => {
    for (const entry of SETTINGS_TAB_MAP) {
      if ((COLLECTION_TAB_IDS as readonly string[]).includes(entry.id)) continue;
      expect(isCollectionTab(entry.id), entry.id).toBe(false);
    }
    expect(isCollectionTab("bogus")).toBe(false);
    expect(isCollectionTab("")).toBe(false);
  });

  it("reads every title from the one tab map", () => {
    const titles = collectionTitles();
    expect(titles).toEqual({
      connections: "Connections",
      "quick-replies": "Quick replies",
      regex: "Regex rules",
      users: "Users",
    });
    for (const id of COLLECTION_TAB_IDS) {
      expect(titles[id]).toBe(settingsTabEntry(id)?.label);
    }
  });
});
