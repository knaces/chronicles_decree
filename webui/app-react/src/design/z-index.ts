// The only module that owns overlay constants (ui-foundation.md F-05, C-04).
// Everything else relies on a Mantine default and passes no `zIndex` prop:
// modal/dialog 200, popover/menu/tooltip 300, notifications/lightbox/spotlight
// 400, dev overlay 800. Windows live inline in the 100-149 band, so they always
// paint under menus, modals, toasts, lightbox, and spotlight.

export const Z = {
  window: 100,
  windowMax: 149,
  contextMenu: 300,
} as const;
