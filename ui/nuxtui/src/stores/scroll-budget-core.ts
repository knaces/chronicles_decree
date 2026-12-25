// How a context is shared out, as the server resolves it (scroll/budget.go
// resolveShares, provider/scroll_adapter.go outputReserve). Display only: it
// puts numbers beside the settings, the server decides. No Vue/sync/DOM.

const RAMP_MIN = 8192;
const RAMP_MAX = 65536;
const RESERVE_SHARE = 4;
const RESERVE_FLOOR = 4096;

/** Fractions of the room for turns; they add up to 1. */
export interface BudgetSplit {
  reserved: number;
  verbatim: number;
  compression: number;
  summary: number;
}

type BudgetValue = (key: string) => unknown;

function positive(value: unknown, fallback: number): number {
  return typeof value === 'number' && value > 0 ? value : fallback;
}

/** The three shares as fractions, or null when they are incomplete or over 100%. */
function explicitShares(budget: BudgetValue): [number, number, number] | null {
  const shares = ['shares.reserved', 'shares.verbatim', 'shares.compression'].map(budget);
  if (!shares.every((share) => typeof share === 'number' && share >= 0)) return null;
  const values = shares as [number, number, number];
  const scale = values.every((share) => share <= 1) ? 1 : 100;
  const total = values[0] + values[1] + values[2];
  if (total > scale + 1e-6) return null;
  return [values[0] / scale, values[1] / scale, values[2] / scale];
}

/** The split in force for a prompt window; `budget` reads one budget setting. */
export function budgetSplit(windowTokens: number, budget: BudgetValue): BudgetSplit {
  const from = positive(budget('ramp_min'), RAMP_MIN);
  const end = positive(budget('ramp_max'), RAMP_MAX);
  const to = end > from ? end : RAMP_MAX;
  const scale = Math.min(1, Math.max(0, (windowTokens - from) / (to - from)));
  let reserved = 0.15 + 0.05 * scale;
  let verbatim = 0.55 - 0.1 * scale;
  let compression = 0.2 + 0.05 * scale;
  let summarized = true;
  const explicit = budget('mode') === 'advanced' ? explicitShares(budget) : null;
  if (explicit) [reserved, verbatim, compression] = explicit;
  else if (budget('preset') === 'traditional') {
    verbatim = 1 - reserved;
    compression = 0;
    summarized = false;
  }
  if (budget('compression') === 'off') compression = 0;
  const summary = summarized ? Math.max(0, 1 - reserved - verbatim - compression) : 0;
  return { reserved, verbatim, compression, summary };
}

/**
 * Tokens a connection keeps free for the reply of a new chat when no response
 * size is set. The server raises it with the chat's replies.
 */
export function replyReserve(contextSize: number, modelMaxOutput: number | null | undefined): number {
  const share = Math.min(RESERVE_FLOOR, Math.floor(contextSize / RESERVE_SHARE));
  return modelMaxOutput && modelMaxOutput > 0 ? Math.min(share, modelMaxOutput) : share;
}
