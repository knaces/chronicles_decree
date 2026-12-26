// Common values offered beside a number field.
export interface NumberPick {
  label: string;
  /** null empties the field. */
  value: number | null;
  /** Marked among the others as a good choice for most. */
  recommended?: boolean;
}

/** Picks named the way context and reply sizes are named: 2k, 4k, 128k. */
export function tokenPicks(values: readonly number[]): NumberPick[] {
  return values.map((value) => ({
    label: `${Math.round(value / (value % 1000 === 0 ? 1000 : 1024))}k`,
    value,
  }));
}

/** The size of a new connection while the maximum of its model is not known. */
export const DEFAULT_CONTEXT_SIZE = 32768;

/** The most a new connection starts with; larger sizes are set by hand. */
export const RECOMMENDED_CONTEXT_SIZE = 65536;

/** Up to 64k in powers of two; above that the round sizes services state. */
export const CONTEXT_SIZE_PICKS: readonly NumberPick[] = tokenPicks([
  2048, 4096, 8192, 16384, 32768, 65536, 128000, 200000,
]).map((pick) =>
  pick.value === DEFAULT_CONTEXT_SIZE || pick.value === RECOMMENDED_CONTEXT_SIZE
    ? { ...pick, recommended: true }
    : pick,
);

/** What a new connection starts with: the recommended size, or all a smaller model takes. */
export function startingContextSize(modelMax: number): number {
  return modelMax > 0 ? Math.min(modelMax, RECOMMENDED_CONTEXT_SIZE) : DEFAULT_CONTEXT_SIZE;
}

/** Why the recommended sizes are recommended, or a quiet word above them. */
export function contextSizeAdvice(size: number): string {
  return size > RECOMMENDED_CONTEXT_SIZE
    ? 'More than 64k is fine to use, but models lose track of the middle of a very long context. 32k to 64k is enough for most roleplay.'
    : '32k to 64k is recommended: enough for most roleplay, while in a very long context models lose track of the middle.';
}

/** Said at a context size field after a larger number was replaced. */
export function contextSizeLimitText(model: string, limit: number): string {
  return `${model.trim() || 'This model'} takes at most ${limit.toLocaleString('en-US')} tokens, so the size is set to that.`;
}

export const REPLY_SIZE_PICKS: readonly NumberPick[] = tokenPicks([
  1024, 2048, 4096, 8192, 16384, 32768,
]);

/**
 * The picks that fit below a limit, with the limit itself last under its own
 * name. Without a known limit every pick is offered.
 */
export function picksWithin(
  picks: readonly NumberPick[],
  limit: number | null | undefined,
  limitLabel: string,
): NumberPick[] {
  if (!limit || limit <= 0) return [...picks];
  return [
    ...picks.filter(({ value }) => value === null || value < limit),
    { label: limitLabel, value: limit },
  ];
}
