// The only module that owns overlay constants (ui-foundation.md F-05, C-04).
// Everything else relies on a Mantine default and passes no `zIndex` prop:
// modal/dialog 200, popover/menu/tooltip 300, notifications/lightbox/spotlight
// 400, dev overlay 800. Windows live inline in the 100-149 band, so they always
// paint under menus, modals, toasts, lightbox, and spotlight. The settings page
// surface paints above windows (a settings page is not a window) and below every
// modal, so a leave-guard sheet still covers it (ui-editor-shell.md 9.2.1). The
// library page overlay sits below windows (librarySurface 90) so a guided or
// other window launched from the library floats above it and receives pointer
// events.

export const Z = {
  /** Library host overlay sits below windows so windows launched from library float above; settings remains routeSurface. */
  librarySurface: 90,
  window: 100,
  windowMax: 149,
  /** Page-over-workspace surface: above windows, below modal/dialog 200. */
  routeSurface: 160,
  contextMenu: 300,
} as const;
