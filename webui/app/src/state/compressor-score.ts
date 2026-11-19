// Token salience for the browser compressor.
//
// LLMLingua-2 checkpoints emit 2-class keep/drop logits. The DistilBERT /
// DistilRoBERTa MaskedLM checkpoints emit vocabulary logits instead; for
// those we use the token distribution entropy as a model-based salience
// score (uncertain positions carry more information). Both paths keep the
// highest `rate` fraction of tokens, so one worker can host either family.

export interface LogitsTensor {
  /** Flat row-major data, dims [batch, sequence, width]. */
  data: ArrayLike<number>;
  dims: number[];
}

export function sigmoidKeep(logitDrop: number, logitKeep: number): number {
  const max = Math.max(logitDrop, logitKeep);
  const eDrop = Math.exp(logitDrop - max);
  const eKeep = Math.exp(logitKeep - max);
  return eKeep / (eDrop + eKeep);
}

/** Per-token salience; higher is more likely to be kept. */
export function tokenSalience(
  logits: LogitsTensor,
  ids: readonly number[],
  specialIds: ReadonlySet<number> = new Set(),
): number[] {
  const sequence = Math.min(logits.dims[1] ?? 0, ids.length);
  const width = logits.dims[2] ?? 0;
  const scores = new Array<number>(sequence);
  if (width <= 2) {
    for (let i = 0; i < sequence; i++) {
      const offset = i * width;
      scores[i] = sigmoidKeep(logits.data[offset] ?? 0, logits.data[offset + 1] ?? 0);
      if (specialIds.has(ids[i] ?? 0)) scores[i] = Infinity;
    }
    return scores;
  }
  // MaskedLM vocabulary logits: entropy of the predicted distribution.
  // High entropy means the model is unsure, which is where information is.
  for (let i = 0; i < sequence; i++) {
    const offset = i * width;
    let best = -Infinity;
    for (let j = 0; j < width; j++) {
      const value = logits.data[offset + j];
      if (value > best) best = value;
    }
    let sum = 0;
    for (let j = 0; j < width; j++) {
      sum += Math.exp(logits.data[offset + j] - best);
    }
    const logZ = Math.log(sum) + best;
    let entropy = 0;
    for (let j = 0; j < width; j++) {
      const p = Math.exp(logits.data[offset + j] - logZ);
      if (p > 1e-9) entropy -= p * Math.log(p);
    }
    scores[i] = entropy;
    if (specialIds.has(ids[i] ?? 0)) scores[i] = Infinity;
  }
  return scores;
}

/** Keeps the top `rate` fraction of tokens (specials are always kept). */
export function keepFlags(
  logits: LogitsTensor,
  ids: readonly number[],
  rate: number,
  specialIds: ReadonlySet<number> = new Set(),
): boolean[] {
  const sequence = Math.min(logits.dims[1] ?? 0, ids.length);
  const scores = tokenSalience(logits, ids, specialIds);
  const sorted = [...scores].sort((a, b) => b - a);
  const keep = Math.max(1, Math.floor(rate * sorted.length));
  const threshold = sorted[Math.min(keep - 1, sorted.length - 1)] ?? 0;
  return ids.slice(0, sequence).map(
    (id, index) => specialIds.has(id) || (scores[index] ?? -Infinity) >= threshold,
  );
}

/** Token ids selected from one model window. */
export function keepTokenIds(
  logits: LogitsTensor,
  ids: readonly number[],
  rate: number,
  specialIds: ReadonlySet<number> = new Set(),
): number[] {
  const sequence = Math.min(logits.dims[1] ?? 0, ids.length);
  if (sequence === 0) return [...ids];
  const flags = keepFlags(logits, ids, rate, specialIds);
  return ids.filter((_, index) => index >= sequence || flags[index]);
}

export interface TokenWindow {
  start: number;
  end: number;
}

/**
 * Splits `total` tokens into windows of at most `size`, stepping by the
 * non-overlap portion. Overlap is a percentage of the window (0..30).
 * Overlap is context only: callers emit each token at most once.
 */
export function chunkWindows(total: number, size: number, overlapPct: number): TokenWindow[] {
  if (total <= 0) return [];
  const chunk = Math.max(1, Math.floor(size));
  const pct = Math.max(0, Math.min(30, overlapPct));
  const overlap = Math.min(chunk - 1, Math.round((chunk * pct) / 100));
  const step = Math.max(1, chunk - overlap);
  const windows: TokenWindow[] = [];
  for (let start = 0; start < total; start += step) {
    const end = Math.min(start + chunk, total);
    windows.push({ start, end });
    if (end >= total) break;
  }
  return windows;
}
