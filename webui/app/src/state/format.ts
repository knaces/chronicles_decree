// Display formatting shared by screens. Three shapes, one owner each:
// - `formatCount`: exact locale integer (never abbreviated).
// - `formatDateTime`: full local date and time.
// - `context.formatTokens` (compact `1.2k`) and `turn-format.formatTurnTime`
//   (short turn-header form) stay in their modules for budget/stat and row use.

/** Exact locale integer, e.g. `1234` -> `1,234`. */
export function formatCount(value: number): string {
  return (Number.isFinite(value) ? value : 0).toLocaleString();
}

/**
 * Full local date+time. Timestamps are unix seconds by default; pass
 * `"ms"` for millisecond values, or a `Date`.
 */
export function formatDateTime(value: Date | number, unit: "s" | "ms" = "s"): string {
  if (value instanceof Date) return value.toLocaleString();
  return new Date(unit === "ms" ? value : value * 1000).toLocaleString();
}
