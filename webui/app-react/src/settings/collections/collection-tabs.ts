// The four settings-owned collection tabs (ui-collections-guided.md 5.6). This
// module is the one list of collection ids in the React app: the router picks the
// collection host by it, every settings nav appends it to the page rows, and the
// collection surface registry validates against it. The labels stay owned by
// `tab-map.ts`; this file only names the ids and reads the map for titles.

import { SETTINGS_TAB_MAP } from "../tab-map";

/** The collection-owned settings ids, in tab-map order. */
export const COLLECTION_TAB_IDS = ["connections", "quick-replies", "regex", "users"] as const;

export type CollectionTabId = (typeof COLLECTION_TAB_IDS)[number];

const TAB_IDS: ReadonlySet<string> = new Set(COLLECTION_TAB_IDS);

/** True only for the four collection-owned settings ids. */
export function isCollectionTab(id: string): id is CollectionTabId {
  return TAB_IDS.has(id);
}

/** The tab-map label of every collection id; a missing row fails loudly. */
export function collectionTitles(): Record<CollectionTabId, string> {
  const titles = {} as Record<CollectionTabId, string>;
  for (const id of COLLECTION_TAB_IDS) {
    const entry = SETTINGS_TAB_MAP.find((row) => row.id === id);
    if (!entry) {
      throw new Error(`collection tabs: "${id}" is missing from the settings tab map`);
    }
    titles[id] = entry.label;
  }
  return titles;
}
