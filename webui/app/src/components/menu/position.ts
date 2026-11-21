// Top-layer panel positioning for the menus. Panels live in the popover top
// layer so an ancestor's `overflow: hidden` cannot clip them; these helpers
// place each panel next to its anchor with viewport clamping and flipping.
const MARGIN = 8;

/** Opens every rendered panel as a top-layer popover. */
export function openPanels(root: ParentNode): void {
  const panels = root.querySelectorAll<HTMLElement>(".panel");
  for (const panel of panels) {
    if (typeof panel.showPopover !== "function") continue;
    if (panel.matches(":popover-open")) continue;
    try {
      panel.showPopover();
    } catch {
      // Fall back to a normal fixed-position panel rather than leaving the
      // element hidden by the popover UA rule.
      panel.removeAttribute("popover");
    }
  }
}

/** Positions every rendered panel next to its anchor and clamps to the viewport. */
export function adjustPanels(root: ParentNode): void {
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const panels = root.querySelectorAll<HTMLElement>(".panel");
  for (const panel of panels) {
    panel.classList.remove("flip-x", "flip-y");
    const anchorEl = panel.parentElement;
    if (!anchorEl) continue;
    const anchor = anchorEl.getBoundingClientRect();
    const submenu = panel.classList.contains("submenu");
    const alignRight = panel.classList.contains("align-right");
    const up = panel.classList.contains("up");
    panel.style.maxHeight = `${Math.max(160, viewportHeight - MARGIN * 2)}px`;
    const measured = panel.getBoundingClientRect();
    if (measured.width === 0 && measured.height === 0) continue;
    const width = measured.width;
    const height = Math.min(measured.height, viewportHeight - MARGIN * 2);

    // Vertical: below the anchor, above it for drop-up menus, clamped.
    let top = submenu ? anchor.top - 6 : anchor.bottom + 4;
    if (up) top = anchor.top - height - 4;
    if (top + height > viewportHeight - MARGIN) {
      panel.classList.add("flip-y");
      top = anchor.top - height - 4;
    }
    if (top + height > viewportHeight - MARGIN) top = viewportHeight - height - MARGIN;
    if (top < MARGIN) top = MARGIN;

    // Horizontal: left of the anchor, right-aligned for right roots;
    // submenus open to the right and flip to the left when short on room.
    let left = submenu ? anchor.right + 4 : anchor.left;
    if (alignRight) left = anchor.right - width;
    if (left + width > viewportWidth - MARGIN) {
      panel.classList.add("flip-x");
      left = submenu ? anchor.left - width - 4 : anchor.right - width;
    }
    if (left < MARGIN) left = MARGIN;

    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
  }
}
