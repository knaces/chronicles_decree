// Runtime constants for the generic namespaced UI-state datastore. The server
// never interprets values; wire shapes live in wire.generated.ts. This UI
// project uses the id of its folder (shared/ui-id.ts) and the namespaces below.

/** Namespaces owned by this UI (scope `ui` rows unless entity-scoped). */
export const UI_NAMESPACES = {
  layout: 'ui.layout',
  prefs: 'ui.prefs',
  editor: 'ui.editor',
  surfaces: 'ui.surfaces',
  windows: 'ui.windows',
} as const;
