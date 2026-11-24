// Shared menu helpers for the browser smoke harnesses (D-027).
//
// The context menus live in nested shadow roots; this module installs one
// page-side helper object so harnesses stop traversing them inline. The stable
// contract is the `data-menu-id` / `data-panel-path` hooks emitted by
// `components/menu/` — not element classes or shadow-root depth.
//
// Usage:
//   import { installMenuHelpers, openMenu, clickMenuItem } from "./menu.mjs";
//   await installMenuHelpers(cdp);
//   const opened = await openMenu(cdp, "generation");
//   const picked = await clickMenuItem(cdp, "generation", "settings:images");

/** Page-side helper installed as `window.__e2eMenu`. */
export const MENU_HELPERS = `(() => {
  window.__e2eMenu = {
    /** The shared app-menu shadow root, whichever menu host is mounted. */
    app() {
      const shell = document.querySelector('app-shell')?.shadowRoot;
      const host = shell?.querySelector('landing-menu') ?? shell?.querySelector('chat-menu');
      // Chat hosts a compact More menu first; the page actions live in the
      // Global app-menu (and landing has only one).
      const menu =
        host?.shadowRoot?.querySelector('app-menu:not(.more)') ??
        host?.shadowRoot?.querySelector('app-menu');
      return menu?.shadowRoot ?? null;
    },
    /** Opens a top-level menu by id (settings, global, library:universes, ...). */
    open(menuId) {
      const app = this.app();
      const btn = app?.querySelector('.menubar [data-menu-id="' + menuId + '"]');
      if (!btn) return 'no-' + menuId + '-button';
      btn.click();
      return 'clicked';
    },
    /** Clicks one item inside an open submenu panel path (settings, global|settings). */
    item(panelPath, itemId) {
      const app = this.app();
      const panel = app?.querySelector('[data-panel-path="' + panelPath + '"]');
      const btn = panel?.querySelector('[data-menu-id="' + itemId + '"]');
      if (!btn) return 'no-' + itemId + '-item';
      btn.click();
      return 'clicked';
    },
    /** Whether an item is present in the open panel (no click). */
    has(panelPath, itemId) {
      const app = this.app();
      const panel = app?.querySelector('[data-panel-path="' + panelPath + '"]');
      return !!panel?.querySelector('[data-menu-id="' + itemId + '"]');
    },
    /** Direct child labels of a panel (for menu-shape assertions). */
    labels(panelPath) {
      const app = this.app();
      const panel = app?.querySelector('[data-panel-path="' + panelPath + '"]');
      if (!panel) return [];
      return [...panel.children]
        .map((child) => child.querySelector('button')?.textContent?.trim() ?? '')
        .filter(Boolean);
    },
  };
})()`;

/** Installs the page-side helpers; call once after the shell rendered. */
export async function installMenuHelpers(cdp) {
  await cdp.evaluate(MENU_HELPERS);
}

/** Opens a top-level menu; returns "clicked" or a failure token. */
export function openMenu(cdp, menuId) {
  return cdp.evaluate(`window.__e2eMenu.open(${JSON.stringify(menuId)})`);
}

/** Clicks an item inside an open submenu panel. */
export function clickMenuItem(cdp, panelPath, itemId) {
  return cdp.evaluate(`window.__e2eMenu.item(${JSON.stringify(panelPath)}, ${JSON.stringify(itemId)})`);
}

/** Reports whether an item exists in the open panel. */
export function menuHas(cdp, panelPath, itemId) {
  return cdp.evaluate(`window.__e2eMenu.has(${JSON.stringify(panelPath)}, ${JSON.stringify(itemId)})`);
}

/** Direct labels of an open panel. */
export function menuLabels(cdp, panelPath) {
  return cdp.evaluate(`window.__e2eMenu.labels(${JSON.stringify(panelPath)})`);
}
