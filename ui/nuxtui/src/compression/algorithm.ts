// LLMLingua-2 token-level compression algorithm (pure port).
//
// Faithful port of the Python llmlingua package `use_llmlingua2` path
// (prompt_compressor.py: compress_prompt_llmlingua2 -> __chunk_context ->
// __compress -> __merge_token_to_word, utils.py: get_pure_token /
// is_begin_of_new_word), cross-checked against atjsh/llmlingua-2-js (MIT,
// reference only). The sidecar calls compress_prompt with a single context
// string, which disables the context-level filter, so the ported path is:
// tokenize -> 512-position window chunking -> per-token p(keep) from the
// LABEL_1 logit -> token-to-word merge -> force_tokens -> drop_consecutive
// -> percentile threshold search -> recombination.
//
// Deviations forced by the browser seam (covered by the parity gate):
// - Python's token_map rewrite (multi-token force_tokens replaced by
//   [NEWi] added tokens in the raw text) becomes exact token-sequence
//   matching over the token stream; chunk boundaries never split a match.
// The threshold percentile is weighted by cl100k_base counts per word via
// js-tiktoken, mirroring Python `len(oai_tokenizer.encode(word))` per
// merged word (prompt_compressor.py __compress; encoding_for_model
// gpt-3.5-turbo = cl100k_base), including the retained leading ▁ on XLM
// words. The Node sidecar (companion/) bundles this module.

import { getEncoding } from 'js-tiktoken';

export type TokenizerKind = 'bert' | 'xlm-roberta';

export interface CompressionTokenizerPort {
  kind: TokenizerKind;
  /** Token strings without special tokens (HF `tokenize`). */
  tokenize(text: string): string[];
  /** Special token strings skipped during word merging (CLS/SEP/...). */
  specialTokens: ReadonlySet<string>;
}

export interface ScoredChunk {
  /** Token strings including specials, aligned with `logits`. */
  tokens: string[];
  /** Flat [label0, label1] logit pairs, LABEL_1 = keep. */
  logits: readonly number[];
}

export interface CompressionScorerPort {
  scoreChunk(text: string): Promise<ScoredChunk>;
}

export interface CompressionOptions {
  rate?: number;
  forceTokens?: string[];
  dropConsecutive?: boolean;
  chunkEndTokens?: string[];
}

export interface ResolvedCompressionOptions {
  rate: number;
  forceTokens: string[];
  dropConsecutive: boolean;
  chunkEndTokens: string[];
}

export const DEFAULT_RATE = 0.65;
export const RATE_MIN = 0.1;
export const RATE_MAX = 0.95;
export const DEFAULT_FORCE_TOKENS: readonly string[] = [
  '\n',
  '"',
  '*',
  '!',
  '?',
  'I',
  'you',
  'he',
  'she',
  'they',
  'not',
  'no',
  'never',
  'nor',
  'neither',
  'none',
  'nobody',
  'nothing',
  'without',
  'Not',
  'No',
  'Never',
  'Nor',
  'Neither',
  'None',
  'Nobody',
  'Nothing',
  'Without',
  'NOT',
  'NO',
  'NEVER',
];
export const DEFAULT_DROP_CONSECUTIVE = true;
export const MAX_SEQ_LEN = 512;
export const DEFAULT_CHUNK_END_TOKENS: readonly string[] = ['.', '\n'];

// Python string.punctuation (utils.py is_begin_of_new_word substring test).
const STRING_PUNCTUATION = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~';

/** Sidecar-parity validation: invalid shapes fall back to the defaults. */
export function resolveCompressionOptions(
  raw?: CompressionOptions | null,
): ResolvedCompressionOptions {
  const rate =
    typeof raw?.rate === 'number' && Number.isFinite(raw.rate)
      ? Math.min(RATE_MAX, Math.max(RATE_MIN, raw.rate))
      : DEFAULT_RATE;
  const forceTokens =
    Array.isArray(raw?.forceTokens) &&
    raw.forceTokens.every((t) => typeof t === 'string')
      ? [...raw.forceTokens]
      : [...DEFAULT_FORCE_TOKENS];
  const dropConsecutive =
    typeof raw?.dropConsecutive === 'boolean'
      ? raw.dropConsecutive
      : DEFAULT_DROP_CONSECUTIVE;
  const chunkEndTokens =
    Array.isArray(raw?.chunkEndTokens) &&
    raw.chunkEndTokens.every((t) => typeof t === 'string') &&
    raw.chunkEndTokens.length > 0
      ? [...raw.chunkEndTokens]
      : [...DEFAULT_CHUNK_END_TOKENS];
  return { rate, forceTokens, dropConsecutive, chunkEndTokens };
}

/** NumPy default (linear interpolation) percentile; empty input -> 0. */
export function numpyPercentile(values: readonly number[], percentile: number): number {
  if (values.length === 0) return 0;
  const p = Math.min(100, Math.max(0, percentile));
  const sorted = [...values].sort((a, b) => a - b);
  const rank = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  if (lo === hi) return sorted[lo];
  const frac = rank - lo;
  return sorted[lo] + frac * (sorted[hi] - sorted[lo]);
}

let cl100kEncoding: ReturnType<typeof getEncoding> | null = null;

/**
 * Python `len(self.oai_tokenizer.encode(word))` with the cl100k_base
 * encoding (gpt-3.5-turbo), per merged word exactly as __compress weighs
 * it -- XLM words keep their leading ▁, BERT words are pure strings.
 */
export function cl100kTokenCount(word: string): number {
  cl100kEncoding ??= getEncoding('cl100k_base');
  return cl100kEncoding.encode(word).length;
}

/** Python get_pure_token: bert strips leading '#', xlm strips leading '▁'. */
export function pureToken(token: string, kind: TokenizerKind): string {
  return kind === 'bert' ? token.replace(/^#+/, '') : token.replace(/^▁+/, '');
}

/** Python is_begin_of_new_word (force-token set = pure-token membership). */
export function isBeginOfNewWord(
  token: string,
  kind: TokenizerKind,
  forceTokenSet: ReadonlySet<string>,
): boolean {
  if (kind === 'bert') {
    if (forceTokenSet.has(pureToken(token, kind))) return true;
    return !token.startsWith('##');
  }
  if (token.length > 0 && STRING_PUNCTUATION.includes(token)) return true;
  if (forceTokenSet.has(token)) return true;
  return token.startsWith('▁');
}

/**
 * HF convert_tokens_to_string semantics for the two tokenizer kinds.
 * Both models load fast tokenizers, so this mirrors the Rust decoders.
 * WordPiece (cleanup=true) joins with spaces, drops ' ##', then applies
 * the cleanup replacements below in order (only ! , . ? and the listed
 * contractions attach; ':'/';'/'ll/'d stay spaced) and does not trim.
 * The XLM-RoBERTa Metaspace decoder (prepend_scheme=always) removes
 * every '▁' from the first token, replaces '▁' with a space in every
 * later token, and does not trim (a lone trailing '▁' word therefore
 * leaves a trailing space).
 */
const BERT_CLEANUP_REPLACEMENTS: readonly (readonly [string, string])[] = [
  [' .', '.'],
  [' ,', ','],
  [' !', '!'],
  [' ?', '?'],
  [" 's", "'s"],
  [" 'm", "'m"],
  [" 're", "'re"],
  [" 've", "'ve"],
  [" n't", "n't"],
];

export function convertTokensToString(words: readonly string[], kind: TokenizerKind): string {
  if (kind === 'bert') {
    let out = words.join(' ').replaceAll(' ##', '');
    for (const [from, to] of BERT_CLEANUP_REPLACEMENTS) {
      out = out.replaceAll(from, to);
    }
    return out;
  }
  return words
    .map((w, i) => (i === 0 ? w.replaceAll('▁', '') : w.replaceAll('▁', ' ')))
    .join('');
}

export interface ForcedOccurrence {
  start: number;
  end: number;
  sequenceIndex: number;
}

/** Exact token-sequence occurrences of every force-token encoding. */
export function findForcedOccurrences(
  tokens: readonly string[],
  sequences: readonly (readonly string[])[],
): ForcedOccurrence[] {
  const occurrences: ForcedOccurrence[] = [];
  sequences.forEach((seq, sequenceIndex) => {
    if (seq.length === 0 || seq.length > tokens.length) return;
    for (let start = 0; start + seq.length <= tokens.length; start++) {
      let match = true;
      for (let i = 0; i < seq.length; i++) {
        if (tokens[start + i] !== seq[i]) {
          match = false;
          break;
        }
      }
      if (match) occurrences.push({ start, end: start + seq.length, sequenceIndex });
    }
  });
  occurrences.sort((a, b) => a.start - b.start || a.end - b.end);
  return occurrences;
}

export interface TokenSpan {
  start: number;
  /** Exclusive. */
  end: number;
}

/**
 * Python __chunk_context over a token slice: content window is
 * MAX_SEQ_LEN-2 (CLS/SEP reserve); a chunk prefers to end right after the
 * last chunk-end token inside the window, and never splits a forced
 * occurrence (the Python token_map replacement made occurrences atomic
 * single tokens and appended them to the chunk-end set).
 */
export function chunkTokenSpans(
  tokens: readonly string[],
  chunkEndTokens: ReadonlySet<string>,
  forcedOccurrences: readonly ForcedOccurrence[],
): TokenSpan[] {
  const maxContent = MAX_SEQ_LEN - 2;
  const n = tokens.length;
  const spans: TokenSpan[] = [];
  const forcedStarts = new Set(forcedOccurrences.map((o) => o.start));
  const insideForced = (boundary: number): boolean =>
    forcedOccurrences.some((o) => o.start < boundary && boundary < o.end);

  let st = 0;
  while (st < n) {
    if (st + maxContent >= n) {
      spans.push({ start: st, end: n });
      break;
    }
    const ed = st + maxContent; // Python inclusive candidate index.
    let found = -1;
    for (let idx = ed; idx > st; idx--) {
      const endsHere =
        (chunkEndTokens.has(tokens[idx]) || forcedStarts.has(idx)) &&
        !insideForced(idx + 1);
      if (endsHere) {
        found = idx;
        break;
      }
    }
    let endExclusive: number;
    if (found >= 0) {
      endExclusive = found + 1;
    } else {
      endExclusive = ed + 1;
      const straddled = forcedOccurrences.find(
        (o) => o.start < endExclusive && endExclusive < o.end,
      );
      if (straddled) {
        endExclusive = straddled.start > st ? straddled.start : straddled.end;
      }
      if (endExclusive <= st) endExclusive = Math.min(n, st + maxContent);
    }
    spans.push({ start: st, end: endExclusive });
    st = endExclusive;
  }
  return spans;
}

export interface MergedWords {
  words: string[];
  /** Per-word token probabilities with force logic applied (prob 1.0). */
  wordTokenProbs: number[][];
  /** Model tokens per word (specials excluded); selection weights by cl100k counts instead. */
  wordTokenCounts: number[];
}

/** Python __merge_token_to_word with probs already force-adjusted per token. */
export function mergeTokensToWords(args: {
  tokens: readonly string[];
  tokenProbs: readonly number[];
  kind: TokenizerKind;
  specialTokens: ReadonlySet<string>;
  forceTokenSet: ReadonlySet<string>;
  forcedOccurrences: readonly ForcedOccurrence[];
}): MergedWords {
  const { tokens, tokenProbs, kind, specialTokens, forceTokenSet } = args;
  const forcedMask = new Array<boolean>(tokens.length).fill(false);
  const forcedStarts = new Set<number>();
  for (const occ of args.forcedOccurrences) {
    forcedStarts.add(occ.start);
    for (let i = occ.start; i < occ.end; i++) forcedMask[i] = true;
  }

  const words: string[] = [];
  const wordTokenProbs: number[][] = [];
  const wordTokenCounts: number[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (specialTokens.has(token)) continue;
    const pure = pureToken(token, kind);
    const prob = forcedMask[i] || forceTokenSet.has(pure) ? 1.0 : tokenProbs[i];
    const begins =
      words.length === 0 ||
      forcedStarts.has(i) ||
      isBeginOfNewWord(token, kind, forceTokenSet);
    if (begins) {
      words.push(token);
      wordTokenProbs.push([prob]);
      wordTokenCounts.push(1);
    } else {
      const last = words.length - 1;
      words[last] += pure;
      wordTokenProbs[last].push(prob);
      wordTokenCounts[last] += 1;
    }
  }
  return { words, wordTokenProbs, wordTokenCounts };
}

/** Stable softmax p(label1) for one logit pair. */
export function keepProbability(logit0: number, logit1: number): number {
  const max = Math.max(logit0, logit1);
  const e0 = Math.exp(logit0 - max);
  const e1 = Math.exp(logit1 - max);
  return e1 / (e0 + e1);
}

/**
 * Python __compress selection for one chunk: drop_consecutive pre-pass,
 * cl100k-weighted percentile threshold at int(100*reduceRate + 1), keep
 * words above it (all words when the threshold is exactly 1.0), then the
 * consecutive-force-token dedupe during recombination. `wordWeights` are
 * the per-word cl100k counts from cl100kTokenCount (a word weighing 0
 * contributes no copies, as in Python).
 */
export function compressMergedWords(args: {
  words: readonly string[];
  wordProbs: readonly number[];
  wordWeights: readonly number[];
  forceTokenSet: ReadonlySet<string>;
  dropConsecutive: boolean;
  reduceRate: number;
  kind: TokenizerKind;
}): string {
  const { words, forceTokenSet, dropConsecutive, reduceRate, kind } = args;
  const wordProbs = [...args.wordProbs];

  if (dropConsecutive && words.length > 0) {
    const threshold = numpyPercentile(wordProbs, Math.trunc(100 * reduceRate));
    let isTokenBetween = false;
    let prev: string | undefined;
    for (let i = 0; i < words.length; i++) {
      const word = words[i];
      if (forceTokenSet.has(word)) {
        if (isTokenBetween) {
          isTokenBetween = false;
        } else if (word === prev) {
          wordProbs[i] = 0.0;
        }
        prev = word;
      } else {
        isTokenBetween = isTokenBetween || wordProbs[i] > threshold;
      }
    }
  }

  const weighted: number[] = [];
  for (let i = 0; i < words.length; i++) {
    for (let k = 0; k < args.wordWeights[i]; k++) weighted.push(wordProbs[i]);
  }
  const threshold = numpyPercentile(weighted, Math.trunc(100 * reduceRate + 1));

  const keepWords: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const wordProb = wordProbs[i];
    if (wordProb > threshold || (threshold === 1.0 && wordProb === 1.0)) {
      if (
        dropConsecutive &&
        forceTokenSet.has(words[i]) &&
        keepWords.length > 0 &&
        keepWords[keepWords.length - 1] === words[i]
      ) {
        continue;
      }
      keepWords.push(words[i]);
    }
  }
  return convertTokensToString(keepWords, kind);
}

/**
 * Puts forced line breaks back into a chunk's words. Positions are counted in
 * token characters, which survive the chunk's re-tokenization; `breaks` holds
 * ascending character offsets within the chunk.
 */
export function insertLineBreaks(
  words: readonly string[],
  wordProbs: readonly number[],
  breaks: readonly number[],
  kind: TokenizerKind,
): { words: string[]; wordProbs: number[] } {
  const out: string[] = [];
  const probs: number[] = [];
  let seen = 0;
  let next = 0;
  const addBreaks = (upTo: number): void => {
    for (; next < breaks.length && breaks[next] <= upTo; next++) {
      out.push('\n');
      probs.push(1);
    }
  };
  words.forEach((word, i) => {
    addBreaks(seen);
    out.push(word);
    probs.push(wordProbs[i]);
    seen += pureToken(word, kind).length;
  });
  addBreaks(Number.POSITIVE_INFINITY);
  return { words: out, wordProbs: probs };
}

/** Multiset Dice similarity over token strings (canary + parity helper). */
export function tokenSimilarity(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 && b.length === 0) return 1;
  if (a.length === 0 || b.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const t of a) counts.set(t, (counts.get(t) ?? 0) + 1);
  let intersection = 0;
  for (const t of b) {
    const available = counts.get(t) ?? 0;
    if (available > 0) {
      intersection += 1;
      counts.set(t, available - 1);
    }
  }
  return (2 * intersection) / (a.length + b.length);
}

/**
 * Full single-context compression (the sidecar call shape): chunk the
 * token stream, score each chunk, merge/select per chunk, and join the
 * compressed chunks directly (Python "".join semantics).
 */
export async function compressText(
  text: string,
  tokenizer: CompressionTokenizerPort,
  scorer: CompressionScorerPort,
  options?: CompressionOptions | null,
): Promise<string> {
  const resolved = resolveCompressionOptions(options);
  if (!text) return text;
  const reduceRate = Math.max(0, 1 - resolved.rate);
  if (reduceRate <= 0) return text;

  const forceTokenSet = new Set(resolved.forceTokens);
  // Both tokenizers treat a line break as plain whitespace, so it would never
  // reach the output. Python swaps it for an added token; here the lines are
  // tokenized one by one and the breaks are remembered by token index.
  const keepBreaks = forceTokenSet.has('\n') && tokenizer.tokenize('\n').length === 0;
  const tokens: string[] = [];
  const breakAt: number[] = [];
  (keepBreaks ? text.split('\n') : [text]).forEach((line, i) => {
    if (i > 0) breakAt.push(tokens.length);
    if (line !== '') tokens.push(...tokenizer.tokenize(line));
  });
  if (tokens.length === 0) return text;

  const sequences: string[][] = [];
  const seenSequences = new Set<string>();
  const addSequence = (seq: string[]): void => {
    if (seq.length === 0) return;
    const key = seq.join('\u0000');
    if (!seenSequences.has(key)) {
      seenSequences.add(key);
      sequences.push(seq);
    }
  };
  for (const literal of resolved.forceTokens) {
    addSequence(tokenizer.tokenize(literal));
    // XLM-RoBERTa marks a word start only after a space, and cuts a word that
    // follows a quotation mark differently (a name opening a line of speech).
    if (tokenizer.kind !== 'xlm-roberta') continue;
    const [quote, ...rest] = tokenizer.tokenize(`"${literal}`);
    if (quote === '\u2581"' && rest.length > 1) addSequence(rest);
  }

  const spans = chunkTokenSpans(
    tokens,
    new Set(resolved.chunkEndTokens),
    findForcedOccurrences(tokens, sequences),
  );

  let output = '';
  for (const [spanIndex, span] of spans.entries()) {
    const chunkTokens = tokens.slice(span.start, span.end);
    // Python converts the token slice back to a chunk string and the
    // dataset re-tokenizes it; the scorer port mirrors that round trip.
    const chunkText = convertTokensToString(chunkTokens, tokenizer.kind);
    const scored = await scorer.scoreChunk(chunkText);
    if (scored.logits.length !== scored.tokens.length * 2) {
      throw new Error(
        `scorer returned ${scored.logits.length} logits for ${scored.tokens.length} tokens`,
      );
    }
    const tokenProbs = scored.tokens.map((_, i) =>
      keepProbability(scored.logits[2 * i], scored.logits[2 * i + 1]),
    );
    const merged = mergeTokensToWords({
      tokens: scored.tokens,
      tokenProbs,
      kind: tokenizer.kind,
      specialTokens: tokenizer.specialTokens,
      forceTokenSet,
      forcedOccurrences: findForcedOccurrences(scored.tokens, sequences),
    });
    const breaks = breakAt
      .filter((at) => (spanIndex === 0 ? at >= span.start : at > span.start) && at <= span.end)
      .map((at) =>
        tokens
          .slice(span.start, at)
          .reduce((sum, t) => sum + pureToken(t, tokenizer.kind).length, 0),
      );
    const { words, wordProbs } = insertLineBreaks(
      merged.words,
      merged.wordTokenProbs.map((probs) => probs.reduce((sum, p) => sum + p, 0) / probs.length),
      breaks,
      tokenizer.kind,
    );
    output += compressMergedWords({
      words,
      wordProbs,
      wordWeights: words.map((w) => cl100kTokenCount(w)),
      forceTokenSet,
      dropConsecutive: resolved.dropConsecutive,
      reduceRate,
      kind: tokenizer.kind,
    });
  }
  return output;
}

/**
 * Rewrite "n't" contractions and "cannot" before compression so the negation is a whole word
 * the force-token list can keep (mirrors the server's expandNegations).
 */
export function expandNegations(text: string): string {
  const spaced = text.replace(/\b(can)(not)\b/gi, '$1 $2');
  return spaced.replace(/\b([a-z]+)n['\u2019]t\b/gi, (_, stem: string) => {
    const special: Record<string, string> = { ca: 'can', wo: 'will', sha: 'shall', ai: 'is' };
    const full = special[stem.toLowerCase()];
    if (!full) return `${stem} not`;
    const capital = stem[0] !== stem[0]?.toLowerCase();
    return `${capital ? full[0]!.toUpperCase() + full.slice(1) : full} not`;
  });
}
