import { describe, expect, it } from 'vitest';
import {
  chunkTokenSpans,
  cl100kTokenCount,
  compressText,
  DEFAULT_FORCE_TOKENS,
  convertTokensToString,
  findForcedOccurrences,
  insertLineBreaks,
  isBeginOfNewWord,
  keepProbability,
  mergeTokensToWords,
  numpyPercentile,
  pureToken,
  resolveCompressionOptions,
  tokenSimilarity,
} from '../algorithm';
import type {
  CompressionScorerPort,
  CompressionTokenizerPort,
} from '../algorithm';

function logitsFromProbs(probs: readonly number[]): number[] {
  const out: number[] = [];
  for (const p of probs) {
    const clipped = Math.min(0.999999, Math.max(0.000001, p));
    out.push(0, Math.log(clipped / (1 - clipped)));
  }
  return out;
}

function scriptedScorer(
  script: ReadonlyMap<string, { tokens: string[]; probs: number[] }>,
): CompressionScorerPort {
  return {
    async scoreChunk(text: string) {
      const hit = script.get(text);
      if (!hit) throw new Error(`no scripted scores for chunk ${JSON.stringify(text)}`);
      return { tokens: hit.tokens, logits: logitsFromProbs(hit.probs) };
    },
  };
}

function splitTokenizer(kind: CompressionTokenizerPort['kind']): CompressionTokenizerPort {
  return {
    kind,
    specialTokens: new Set(kind === 'bert' ? ['[CLS]', '[SEP]'] : ['<s>', '</s>']),
    tokenize: (text) => text.split(/\s+/).filter(Boolean),
  };
}

describe('numpyPercentile', () => {
  it('matches NumPy linear interpolation', () => {
    expect(numpyPercentile([0.1, 0.8, 0.9], 51)).toBeCloseTo(0.802, 10);
    expect(numpyPercentile([1, 0], 50)).toBe(0.5);
    expect(numpyPercentile([5], 90)).toBe(5);
    expect(numpyPercentile([], 50)).toBe(0);
    expect(numpyPercentile([3, 1, 2], 0)).toBe(1);
    expect(numpyPercentile([3, 1, 2], 100)).toBe(3);
  });
});

describe('cl100kTokenCount (Python tiktoken cl100k_base parity)', () => {
  // Counts pinned from the companion venv probe:
  // len(tiktoken.encoding_for_model("gpt-3.5-turbo").encode(word)).
  it('matches Python oai_tokenizer counts, including retained ▁ and Japanese', () => {
    expect(cl100kTokenCount('cat')).toBe(1);
    expect(cl100kTokenCount('▁cat')).toBe(3);
    expect(cl100kTokenCount('▁the')).toBe(3);
    expect(cl100kTokenCount('▁dog')).toBe(3);
    expect(cl100kTokenCount('lighthouse')).toBe(2);
    expect(cl100kTokenCount('▁lighthouse')).toBe(4);
    expect(cl100kTokenCount('oil-stained')).toBe(3);
    expect(cl100kTokenCount('▁oil-stained')).toBe(5);
    expect(cl100kTokenCount('.')).toBe(1);
    expect(cl100kTokenCount('"')).toBe(1);
    expect(cl100kTokenCount('')).toBe(0);
    expect(cl100kTokenCount('▁')).toBe(2);
    expect(cl100kTokenCount('港')).toBe(2);
    expect(cl100kTokenCount('▁港')).toBe(4);
    expect(cl100kTokenCount('の')).toBe(1);
    expect(cl100kTokenCount('揺れていた')).toBe(6);
  });
});

describe('resolveCompressionOptions (sidecar parity)', () => {
  it('defaults match the sidecar contract', () => {
    const resolved = resolveCompressionOptions();
    expect(resolved.rate).toBe(0.65);
    expect(resolved.forceTokens).toEqual([...DEFAULT_FORCE_TOKENS]);
    expect(resolved.dropConsecutive).toBe(true);
  });

  it('clamps rate to 0.1..0.95 and falls back on invalid shapes', () => {
    expect(resolveCompressionOptions({ rate: 2 }).rate).toBe(0.95);
    expect(resolveCompressionOptions({ rate: 0.001 }).rate).toBe(0.1);
    expect(resolveCompressionOptions({ rate: Number.NaN }).rate).toBe(0.65);
    expect(resolveCompressionOptions({ forceTokens: ['x', 3] as unknown as string[] }).forceTokens)
      .toEqual([...DEFAULT_FORCE_TOKENS]);
    expect(resolveCompressionOptions({ forceTokens: [] }).forceTokens).toEqual([]);
    expect(resolveCompressionOptions({ dropConsecutive: false }).dropConsecutive).toBe(false);
  });
});

describe('token helpers', () => {
  it('pureToken strips bert ## and xlm ▁ prefixes', () => {
    expect(pureToken('##cat', 'bert')).toBe('cat');
    expect(pureToken('▁cat', 'xlm-roberta')).toBe('cat');
    expect(pureToken('cat', 'bert')).toBe('cat');
  });

  it('isBeginOfNewWord follows llmlingua utils.py', () => {
    const force = new Set(['you']);
    expect(isBeginOfNewWord('##you', 'bert', force)).toBe(true);
    expect(isBeginOfNewWord('##cat', 'bert', force)).toBe(false);
    expect(isBeginOfNewWord('cat', 'bert', force)).toBe(true);
    expect(isBeginOfNewWord('.', 'xlm-roberta', force)).toBe(true);
    expect(isBeginOfNewWord('▁you', 'xlm-roberta', force)).toBe(true);
    expect(isBeginOfNewWord('▁cat', 'xlm-roberta', force)).toBe(true);
    expect(isBeginOfNewWord('cat', 'xlm-roberta', force)).toBe(false);
  });

  it('convertTokensToString mirrors HF for both kinds', () => {
    expect(convertTokensToString(['the', 'cat'], 'bert')).toBe('the cat');
    expect(convertTokensToString(['▁the', '▁cat', '.'], 'xlm-roberta')).toBe('the cat.');
  });

  it('xlm convertTokensToString mirrors Rust Metaspace (prepend always, no trim)', () => {
    // Pinned from the Python fast tokenizer (XLMRobertaTokenizerFast).
    expect(convertTokensToString(['▁cat', '▁'], 'xlm-roberta')).toBe('cat ');
    expect(convertTokensToString(['▁', '▁cat'], 'xlm-roberta')).toBe(' cat');
    expect(convertTokensToString(['▁a▁b'], 'xlm-roberta')).toBe('ab');
    expect(convertTokensToString(['a▁b', '▁c'], 'xlm-roberta')).toBe('ab c');
    expect(convertTokensToString(['▁▁cat', '▁dog'], 'xlm-roberta')).toBe('cat dog');
    expect(convertTokensToString(['▁a', '▁', '▁b'], 'xlm-roberta')).toBe('a  b');
    expect(convertTokensToString(['▁"', 'You'], 'xlm-roberta')).toBe('"You');
    expect(convertTokensToString(['▁oil', '-', 'stained'], 'xlm-roberta')).toBe('oil-stained');
    expect(convertTokensToString(['▁the', '▁old', '▁light', 'house', '▁', 'keeper'], 'xlm-roberta'))
      .toBe('the old lighthouse keeper');
    expect(convertTokensToString([], 'xlm-roberta')).toBe('');
    expect(convertTokensToString(['▁'], 'xlm-roberta')).toBe('');
  });

  it('bert convertTokensToString mirrors Rust WordPiece cleanup (no trim)', () => {
    // Pinned from the Python fast tokenizer (BertTokenizerFast, cleanup=True):
    // only ! , . ? and 's/'m/'re/'ve/n't attach; ':'/';'/'ll/'d stay spaced.
    expect(convertTokensToString(['the', 'cat', '.'], 'bert')).toBe('the cat.');
    expect(convertTokensToString(['the', 'cat', ','], 'bert')).toBe('the cat,');
    expect(convertTokensToString(['a', '!', '?', 'b'], 'bert')).toBe('a!? b');
    expect(convertTokensToString(['a', ':', 'b'], 'bert')).toBe('a : b');
    expect(convertTokensToString(['a', ';', 'b'], 'bert')).toBe('a ; b');
    expect(convertTokensToString(['a', "'s", 'b'], 'bert')).toBe("a's b");
    expect(convertTokensToString(['a', "'ll", 'b'], 'bert')).toBe("a 'll b");
    expect(convertTokensToString(['do', "n't", '.'], 'bert')).toBe("don't.");
    expect(convertTokensToString(['a', '...', 'b'], 'bert')).toBe('a... b');
    expect(convertTokensToString(['Hello', '##world', '.'], 'bert')).toBe('Helloworld.');
    expect(convertTokensToString(['', 'a'], 'bert')).toBe(' a');
    expect(convertTokensToString(['a', ''], 'bert')).toBe('a ');
    // Short-turn@0.5 keep set: Python and TS decode are char-identical here
    // (no attachable punctuation in the keep set; quotes stay spaced).
    expect(
      convertTokensToString(
        ['lower', '##ed', 'letter', 'f', '##old', '##ed', 'presse', '##d', '"', 'Burn', 'before', 'da', '##wn', '"', 'she', 'w', '##his', '##pere', '##d', '"', 'look', 'back', 'you', 'bell', '"'],
        'bert',
      ),
    ).toBe('lowered letter folded pressed " Burn before dawn " she whispered " look back you bell "');
  });

  it('keepProbability is the stable softmax p(LABEL_1)', () => {
    expect(keepProbability(0, 0)).toBe(0.5);
    expect(keepProbability(-20, 20)).toBeCloseTo(1, 6);
    expect(keepProbability(20, -20)).toBeCloseTo(0, 6);
    expect(keepProbability(1000, 1001)).toBeCloseTo(1 / (1 + Math.exp(-1)), 10);
  });

  it('tokenSimilarity is multiset Dice', () => {
    expect(tokenSimilarity(['a', 'b'], ['a', 'b'])).toBe(1);
    expect(tokenSimilarity(['a', 'b'], ['c', 'd'])).toBe(0);
    expect(tokenSimilarity([], [])).toBe(1);
    expect(tokenSimilarity(['a', 'a', 'b'], ['a', 'b'])).toBeCloseTo(0.8, 10);
  });
});

describe('findForcedOccurrences', () => {
  it('finds exact token-sequence matches', () => {
    const tokens = ['the', '▁you', '##ath', '▁you'];
    const occ = findForcedOccurrences(tokens, [['▁you'], ['▁you', '##ath']]);
    expect(occ).toEqual([
      { start: 1, end: 2, sequenceIndex: 0 },
      { start: 1, end: 3, sequenceIndex: 1 },
      { start: 3, end: 4, sequenceIndex: 0 },
    ]);
  });
});

describe('chunkTokenSpans (512 window, llmlingua semantics)', () => {
  const ends = new Set(['.', '\n']);

  it('single chunk when under the window', () => {
    const tokens = Array.from({ length: 20 }, (_, i) => `w${i}`);
    expect(chunkTokenSpans(tokens, ends, [])).toEqual([{ start: 0, end: 20 }]);
  });

  it('ends the chunk after the last chunk-end token in the window', () => {
    const tokens = Array.from({ length: 1200 }, (_, i) => `w${i}`);
    tokens[505] = '.';
    tokens[200] = '.';
    const spans = chunkTokenSpans(tokens, ends, []);
    expect(spans[0]).toEqual({ start: 0, end: 506 });
    expect(spans[1].start).toBe(506);
  });

  it('hard window when no end token exists (Python slice is inclusive: 511 wide)', () => {
    const tokens = Array.from({ length: 1200 }, (_, i) => `w${i}`);
    const spans = chunkTokenSpans(tokens, ends, []);
    // Python: ed = st + 510, chunk = tokens[st:ed+1] -> 511-token chunks.
    expect(spans).toEqual([
      { start: 0, end: 511 },
      { start: 511, end: 1022 },
      { start: 1022, end: 1200 },
    ]);
  });

  it('never splits a forced multi-token occurrence', () => {
    const tokens = Array.from({ length: 1200 }, (_, i) => `w${i}`);
    tokens[509] = '▁you';
    tokens[510] = '##ath';
    tokens[511] = '##lete';
    const occ = findForcedOccurrences(tokens, [['▁you', '##ath', '##lete']]);
    const spans = chunkTokenSpans(tokens, ends, occ);
    expect(spans[0]).toEqual({ start: 0, end: 509 });
    expect(spans[1].start).toBe(509);
  });
});

describe('mergeTokensToWords', () => {
  it('bert: continuations append pure tokens, specials skipped', () => {
    const merged = mergeTokensToWords({
      tokens: ['[CLS]', 'the', '##n', 'night', '[SEP]'],
      tokenProbs: [0.4, 0.8, 0.6, 0.7, 0.2],
      kind: 'bert',
      specialTokens: new Set(['[CLS]', '[SEP]']),
      forceTokenSet: new Set(),
      forcedOccurrences: [],
    });
    // '##n' continues 'the' (Python appends pure tokens to the last word);
    // 'night' without the marker begins a new word.
    expect(merged.words).toEqual(['then', 'night']);
    expect(merged.wordTokenCounts).toEqual([2, 1]);
    expect(merged.wordTokenProbs).toEqual([[0.8, 0.6], [0.7]]);
  });

  it('xlm: punctuation begins a word, force membership sets prob 1', () => {
    const merged = mergeTokensToWords({
      tokens: ['<s>', '▁the', '▁you', '.', '</s>'],
      tokenProbs: [0.3, 0.9, 0.05, 0.05, 0.3],
      kind: 'xlm-roberta',
      specialTokens: new Set(['<s>', '</s>']),
      forceTokenSet: new Set(['you']),
      forcedOccurrences: [],
    });
    expect(merged.words).toEqual(['▁the', '▁you', '.']);
    // '▁you' pure token is in the force set -> prob forced to 1.
    expect(merged.wordTokenProbs).toEqual([[0.9], [1.0], [0.05]]);
  });

  it('xlm: lone ▁ begins a word and continuations append pure tokens', () => {
    // Python tokenization of "lighthouse keeper" splits as below; the
    // lone '▁' token starts the 'keeper' word (probe-pinned boundaries).
    const merged = mergeTokensToWords({
      tokens: ['<s>', '▁light', 'house', '▁', 'keeper', '</s>'],
      tokenProbs: [0.3, 0.9, 0.7, 0.8, 0.6, 0.3],
      kind: 'xlm-roberta',
      specialTokens: new Set(['<s>', '</s>']),
      forceTokenSet: new Set(),
      forcedOccurrences: [],
    });
    expect(merged.words).toEqual(['▁lighthouse', '▁keeper']);
    expect(merged.wordTokenCounts).toEqual([2, 2]);
    expect(merged.wordTokenProbs).toEqual([[0.9, 0.7], [0.8, 0.6]]);
  });
});

describe('compressText (mocked logits)', () => {
  it('keeps words above the rate percentile', async () => {
    const tokenizer = splitTokenizer('bert');
    const scorer = scriptedScorer(new Map([
      ['the cat sat', { tokens: ['[CLS]', 'the', 'cat', 'sat', '[SEP]'], probs: [0.5, 0.9, 0.1, 0.8, 0.5] }],
    ]));
    const out = await compressText('the cat sat', tokenizer, scorer, {
      rate: 0.5,
      forceTokens: [],
      dropConsecutive: false,
    });
    expect(out).toBe('the');
  });

  it('weights the threshold percentile by cl100k counts per word (Python parity)', async () => {
    // Python sim (venv probe): words [▁the,▁cat,▁dog,.] probs
    // [0.9,0.4,0.85,0.8] at rate 0.5 -> cl100k threshold 0.85 keeps only
    // ▁the, while model-token weighting (threshold 0.8265) also keeps ▁dog.
    const tokenizer: CompressionTokenizerPort = {
      kind: 'xlm-roberta',
      specialTokens: new Set(['<s>', '</s>']),
      tokenize: () => ['▁the', '▁cat', '▁dog', '.'],
    };
    const scorer = scriptedScorer(new Map([
      ['the cat dog.', { tokens: ['<s>', '▁the', '▁cat', '▁dog', '.', '</s>'], probs: [0.5, 0.9, 0.4, 0.85, 0.8, 0.5] }],
    ]));
    const out = await compressText('the cat dog.', tokenizer, scorer, {
      rate: 0.5,
      forceTokens: [],
      dropConsecutive: false,
    });
    expect(out).toBe('the');
  });

  it('force_tokens are preserved regardless of probability', async () => {
    const tokenizer = splitTokenizer('bert');
    const scorer = scriptedScorer(new Map([
      ['the cat sat', { tokens: ['[CLS]', 'the', 'cat', 'sat', '[SEP]'], probs: [0.5, 0.9, 0.1, 0.8, 0.5] }],
    ]));
    const out = await compressText('the cat sat', tokenizer, scorer, {
      rate: 0.5,
      forceTokens: ['cat'],
      dropConsecutive: false,
    });
    // cat forced to prob 1; weighted threshold over [0.9, 1, 0.8] at 51st
    // percentile = 0.902 -> only cat (1.0) survives... 0.9 < 0.902.
    expect(out).toBe('cat');
  });

  it('keeps an XLM name that opens a line of speech', async () => {
    const pieces: Record<string, string[]> = {
      Ada: ['\u2581Ada'],
      '"Ada': ['\u2581"', 'A', 'da'],
      '"Ada ran': ['\u2581"', 'A', 'da', '\u2581ran'],
    };
    const tokenizer = {
      ...splitTokenizer('xlm-roberta'),
      tokenize: (text: string) => pieces[text] ?? [],
    };
    const scorer = {
      scoreChunk: async () => ({
        tokens: ['<s>', '\u2581"', 'A', 'da', '\u2581ran', '</s>'],
        logits: [0, 0, 0, 3, 3, 0, 3, 0, 0, 0, 0, 0],
      }),
    };
    const out = await compressText('"Ada ran', tokenizer, scorer, { rate: 0.5, forceTokens: ['Ada'] });
    expect(out).toContain('Ada');
  });

  it('drop_consecutive collapses repeated forced words with nothing kept between', async () => {
    const tokenizer = splitTokenizer('bert');
    const scorer = scriptedScorer(new Map([
      ['you you', { tokens: ['[CLS]', 'you', 'you', '[SEP]'], probs: [0.5, 0.99, 0.99, 0.5] }],
    ]));
    const out = await compressText('you you', tokenizer, scorer, {
      rate: 0.5,
      forceTokens: ['you'],
      dropConsecutive: true,
    });
    expect(out).toBe('you');
  });

  it('without drop_consecutive both forced copies survive', async () => {
    const tokenizer = splitTokenizer('bert');
    const scorer = scriptedScorer(new Map([
      ['you you', { tokens: ['[CLS]', 'you', 'you', '[SEP]'], probs: [0.5, 0.99, 0.99, 0.5] }],
    ]));
    const out = await compressText('you you', tokenizer, scorer, {
      rate: 0.5,
      forceTokens: ['you'],
      dropConsecutive: false,
    });
    expect(out).toBe('you you');
  });

  it('empty and whitespace-only text pass through unchanged', async () => {
    const tokenizer = splitTokenizer('bert');
    const scorer = scriptedScorer(new Map());
    expect(await compressText('', tokenizer, scorer)).toBe('');
    expect(await compressText('   ', tokenizer, scorer)).toBe('   ');
  });

  it('scores each 512-window chunk separately and joins chunk outputs', async () => {
    const words = Array.from({ length: 600 }, (_, i) => `w${i}`);
    words[505] = '.';
    const text = words.join(' ');
    // Chunk reconstruction now applies Rust WordPiece cleanup, so the
    // trailing '.' attaches ("w504.") instead of staying spaced.
    const chunk1Text = convertTokensToString(words.slice(0, 506), 'bert');
    const chunk2Text = words.slice(506).join(' ');
    const tokenizer = splitTokenizer('bert');
    const mk = (chunkWords: string[]) => ({
      tokens: ['[CLS]', ...chunkWords, '[SEP]'],
      probs: [0.5, ...chunkWords.map((w) => (w === 'keepme' ? 0.99 : 0.01)), 0.5],
    });
    const c1 = [...words.slice(0, 506)];
    c1[10] = 'keepme';
    // Chunk 1's reconstructed text still says w10 (the fake tokenizer's
    // round trip), while its scripted tokens carry 'keepme' at index 10.
    const scorer = scriptedScorer(new Map([
      [chunk1Text, mk(c1)],
      [chunk2Text, mk(words.slice(506))],
    ]));
    const out = await compressText(text, tokenizer, scorer, {
      rate: 0.5,
      forceTokens: [],
      dropConsecutive: false,
    });
    expect(out).toContain('keepme');
  });

  it('throws when scorer logits are misaligned with tokens', async () => {
    const tokenizer = splitTokenizer('bert');
    const scorer: CompressionScorerPort = {
      async scoreChunk() {
        return { tokens: ['[CLS]', 'a', '[SEP]'], logits: [0, 0] };
      },
    };
    await expect(compressText('a', tokenizer, scorer)).rejects.toThrow(/logits/);
  });
});

describe('forced line breaks', () => {
  it('keeps breaks the tokenizer drops as whitespace', () => {
    const out = insertLineBreaks(['Hi', 'there', '.', 'Bye'], [0.9, 0.2, 0.1, 0.5], [2, 8], 'bert');
    expect(out.words).toEqual(['Hi', '\n', 'there', '.', '\n', 'Bye']);
    expect(out.wordProbs).toEqual([0.9, 1, 0.2, 0.1, 1, 0.5]);
  });

  it('keeps a trailing break', () => {
    expect(insertLineBreaks(['▁a'], [0.5], [1], 'xlm-roberta').words).toEqual(['▁a', '\n']);
  });
});
