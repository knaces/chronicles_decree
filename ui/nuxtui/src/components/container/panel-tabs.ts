/**
 * Pure overflow arithmetic for PanelRegion's tab strip (no DOM, deterministic).
 * PanelRegion feeds the measured tab-strip width and per-tab widths; unmeasured
 * (zero/non-finite) inputs fall back to showing every tab so controls are never
 * hidden before layout. Gap units match the strip's `gap-1` (4px).
 */
export const PANEL_MORE_BUTTON_WIDTH = 32;
export const PANEL_TAB_GAP = 4;
/** Below this panel width the header uses compact chrome (actions overflow). */
export const PANEL_HEADER_COMPACT_WIDTH = 360;

/**
 * Number of leading tabs that fit in `availableWidth` alongside the "More tabs"
 * trigger. Returns all tabs when widths are unmeasured or everything fits.
 */
export function computeTabOverflow(
  tabWidths: number[],
  availableWidth: number,
  moreButtonWidth: number,
): number {
  const count = tabWidths.length;
  if (count === 0) return 0;
  const measurable = (value: number): boolean => Number.isFinite(value) && value > 0;
  if (!measurable(availableWidth) || !tabWidths.every(measurable)) return count;
  const gap = PANEL_TAB_GAP;
  let total = gap * (count - 1);
  for (const width of tabWidths) total += width;
  if (total <= availableWidth) return count;
  const more = measurable(moreButtonWidth) ? moreButtonWidth : PANEL_MORE_BUTTON_WIDTH;
  let used = 0;
  let visible = 0;
  for (let index = 0; index < count - 1; index += 1) {
    const next = used + (visible > 0 ? gap : 0) + (tabWidths[index] ?? 0);
    const neededWithMore = next + gap + more;
    if (neededWithMore > availableWidth) break;
    used = next;
    visible = index + 1;
  }
  return visible;
}
