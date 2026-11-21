// Bounded numeric normalization shared by the settings normalizers.
//
// `clampTo` assumes a number already parsed (sliders, editor fields);
// `clampNumber` also parses an untrusted config value and falls back when it
// is not finite. Callers apply floor/round for their own semantics.

/** Clamp a trusted number into [min,max]. */
export function clampTo(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Parse a possibly-untrusted value and clamp it; fallback when not finite. */
export function clampNumber(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return clampTo(parsed, min, max);
}
