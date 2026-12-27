/**
 * Vendor `link` tabs that wrap onto further rows. The vendor's sliding line only
 * knows one row, so the active tab carries its own.
 */
export const WRAPPING_TABS = {
  list: 'min-w-0 flex-wrap',
  indicator: 'hidden',
  trigger: 'touch-target shrink-0 rounded-none border-b-2 border-transparent data-[state=active]:border-primary',
};
