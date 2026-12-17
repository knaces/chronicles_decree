// Runtime constants for the generic namespaced UI-state datastore. The server
// never interprets values; wire shapes live in wire.generated.ts. This UI
// project uses owner id `default` and the namespaces below.

/** This UI project's owner id in the generic datastore. */
export const UI_OWNER_ID = 'default' as const;

/** Namespaces owned by this UI (scope `ui` rows unless entity-scoped). */
export const UI_NAMESPACES = {
  layout: 'ui.layout',
  prefs: 'ui.prefs',
  editor: 'ui.editor',
  surfaces: 'ui.surfaces',
  windows: 'ui.windows',
} as const;
