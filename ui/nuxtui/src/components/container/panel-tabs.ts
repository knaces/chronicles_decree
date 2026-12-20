/**
 * Pure overflow arithmetic for PanelRegion's tab strip (no DOM, deterministic).
 * PanelRegion feeds measured DOM widths; unmeasured (zero/non-finite) inputs
 * fall back to showing every tab so controls are never hidden before layout.
 */
export const PANEL_HEADER_CHROME_WIDTH = 184;
export const PANEL_MORE_BUTTON_WIDTH = 44;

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
  let total = 0;
  for (const width of tabWidths) total += width;
  if (total <= availableWidth) return count;
  const more = measurable(moreButtonWidth) ? moreButtonWidth : PANEL_MORE_BUTTON_WIDTH;
  let used = 0;
  let visible = 0;
  for (let index = 0; index < count - 1; index += 1) {
    const next = used + (tabWidths[index] ?? 0);
    if (next + more > availableWidth) break;
    used = next;
    visible = index + 1;
  }
  return visible;
}
