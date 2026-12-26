// How a context is shared out, as the server resolves it (scroll/budget.go
// resolveShares). Display only: it puts numbers beside the settings, the
// server decides. Everything follows from the one context size of the
// connection. The server's tests write the cases this copy is checked against
// (server/internal/scroll/testdata/budget_split.json). No Vue/sync/DOM.

// Where the Auto split has its small and its large form (budget.go).
const SMALL_CONTEXT = 8192;
const LARGE_CONTEXT = 65536;

/** Fractions of the room for turns; they add up to 1. */
export interface BudgetSplit {
  reserved: number;
  verbatim: number;
  compression: number;
  summary: number;
}

type BudgetValue = (key: string) => unknown;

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

/** The split in force for a context size; `budget` reads one budget setting. */
export function budgetSplit(contextSize: number, budget: BudgetValue): BudgetSplit {
  const scale = Math.min(
    1,
    Math.max(0, (contextSize - SMALL_CONTEXT) / (LARGE_CONTEXT - SMALL_CONTEXT)),
  );
  let reserved = 0.15 + 0.05 * scale;
  let verbatim = 0.55 - 0.1 * scale;
  let compression = 0.2 + 0.05 * scale;
  let summarized = true;
  const advanced = budget('mode') === 'advanced';
  const explicit = advanced ? explicitShares(budget) : null;
  if (explicit) [reserved, verbatim, compression] = explicit;
  else if (budget('preset') === 'traditional') {
    verbatim = 1 - reserved;
    compression = 0;
    summarized = false;
  }
  if (advanced && budget('compression') === 'off') compression = 0;
  const summary = summarized ? Math.max(0, 1 - reserved - verbatim - compression) : 0;
  return { reserved, verbatim, compression, summary };
}

/**
 * What an Advanced number is worked out to while nobody set it, in the unit of
 * its field. Rounded down, so shares never add up to more than 100.
 */
export function calculatedBudgetValue(
  contextSize: number,
  key: string,
  budget: BudgetValue,
): number | undefined {
  if (key === 'recent_rounds') return 4;
  if (key === 'rebuild_turns') {
    return Math.min(32, Math.max(4, Math.floor((contextSize + 2000) / 4000)));
  }
  if (!key.startsWith('shares.')) return undefined;
  const split = budgetSplit(contextSize, (name) =>
    name.startsWith('shares.') ? undefined : budget(name),
  );
  const share = split[key.slice('shares.'.length) as keyof BudgetSplit];
  return Math.floor(share * 1000 + 1e-6) / 10;
}
