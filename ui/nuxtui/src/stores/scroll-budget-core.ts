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

export type SavedShare = 'reserved' | 'verbatim' | 'compression';

/** Whether COT is switched on. It is used only when the shares leave it room too. */
export function cotWanted(budget: BudgetValue): boolean {
  const own = budget('mode') === 'advanced' ? budget('cot') : undefined;
  return typeof own === 'boolean' ? own : budget('preset') !== 'traditional';
}

/** Whether compressed turns are switched on. Shares set by hand replace the preset. */
export function compressedWanted(budget: BudgetValue): boolean {
  const advanced = budget('mode') === 'advanced';
  if (advanced && budget('compression') === 'off') return false;
  return budget('preset') !== 'traditional' || (advanced && explicitShares(budget) !== null);
}

/** The shares as set or worked out, whether or not their part is switched on. */
function setShares(contextSize: number, budget: BudgetValue): BudgetSplit {
  const scale = Math.min(
    1,
    Math.max(0, (contextSize - SMALL_CONTEXT) / (LARGE_CONTEXT - SMALL_CONTEXT)),
  );
  const [reserved, verbatim, compression] = (budget('mode') === 'advanced' && explicitShares(budget)) || [
    0.15 + 0.05 * scale,
    0.55 - 0.1 * scale,
    0.2 + 0.05 * scale,
  ];
  return { reserved, verbatim, compression, summary: Math.max(0, 1 - reserved - verbatim - compression) };
}

/** The split in force for a context size; `budget` reads one budget setting. */
export function budgetSplit(contextSize: number, budget: BudgetValue): BudgetSplit {
  return inForce(setShares(contextSize, budget), budget, 1);
}

/** Verbatim takes the room of a part that is off. */
function inForce(shares: BudgetSplit, budget: BudgetValue, whole: number): BudgetSplit {
  const compression = compressedWanted(budget) ? shares.compression : 0;
  const summary = cotWanted(budget) && shares.summary > 1e-6 ? shares.summary : 0;
  const verbatim = tidy(whole - shares.reserved - compression - summary);
  return { reserved: shares.reserved, verbatim, compression, summary };
}

const tidy = (value: number): number => Number(value.toFixed(9));

/**
 * The shares in percent for the fields that set them. `set` keeps the share of a
 * part that is switched off, for when it comes back; `used` is what applies.
 * Both add up to 100.
 */
export function percentShares(
  contextSize: number,
  budget: BudgetValue,
): { set: BudgetSplit; used: BudgetSplit } {
  const own = budget('mode') === 'advanced' && explicitShares(budget) !== null;
  const percent = (share: number): number => Number((share * 100).toFixed(own ? 4 : 1));
  const shares = setShares(contextSize, budget);
  const set = {
    reserved: percent(shares.reserved),
    compression: percent(shares.compression),
    summary: percent(shares.summary),
    verbatim: 0,
  };
  set.verbatim = tidy(100 - set.reserved - set.compression - set.summary);
  return { set, used: inForce(set, budget, 100) };
}

/**
 * The three saved shares once one of them got another percent. COT is what they
 * leave of 100, and Verbatim takes that while COT is off. The share of a part
 * that is off is kept for when it comes back, as far as there is room.
 */
export function sharesWith(
  set: BudgetSplit,
  budget: BudgetValue,
  part: SavedShare,
  percent: number,
): Pick<BudgetSplit, SavedShare> {
  const next: BudgetSplit = { ...set, [part]: percent };
  let { verbatim, compression } = next;
  const { reserved } = next;
  if (!compressedWanted(budget)) {
    compression = Math.min(set.compression, part === 'verbatim' ? percent : tidy(100 - reserved));
    if (part === 'verbatim') verbatim = tidy(percent - compression);
  }
  if (!cotWanted(budget)) verbatim = Math.max(0, tidy(100 - reserved - compression - set.summary));
  return { reserved, verbatim, compression };
}

/** What an Advanced number is worked out to while nobody set it. */
export function calculatedBudgetValue(contextSize: number, key: string): number | undefined {
  if (key === 'recent_rounds') return 4;
  if (key === 'rebuild_turns') {
    return Math.min(32, Math.max(4, Math.floor((contextSize + 2000) / 4000)));
  }
  return undefined;
}
