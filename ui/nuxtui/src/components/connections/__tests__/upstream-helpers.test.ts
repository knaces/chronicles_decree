import { describe, expect, it } from 'vitest';
import { readUpstream, upstreamFacts, writeUpstream } from '../upstream-helpers';
import type { RouterProtocol } from '../upstream-helpers';

describe('upstream choices', () => {
  it('starts from what each router does by itself', () => {
    expect(readUpstream('openrouter', {})).toEqual({ kind: 'auto', sticky: true, onFailure: 'error' });
    expect(readUpstream('nanogpt', {})).toEqual({ kind: 'auto', sticky: false, onFailure: 'error' });
  });

  it('writes and reads back every choice of the form', () => {
    const cases: Array<[RouterProtocol, Record<string, unknown>]> = [
      ['openrouter', {}],
      ['openrouter', { sticky: false }],
      ['openrouter', { allow: ['a/fp4'] }],
      ['openrouter', { order: ['a/fp4'] }],
      ['openrouter', { order: ['b', 'a/fp4'] }],
      ['openrouter', { order: ['b', 'a/fp4'], allow_fallbacks: false }],
      ['nanogpt', {}],
      ['nanogpt', { sticky: true }],
      ['nanogpt', { sticky: true, allow_fallbacks: true }],
      ['nanogpt', { allow: ['a'] }],
    ];
    for (const [router, config] of cases) {
      expect(writeUpstream(router, readUpstream(router, config))).toEqual(config);
    }
  });

  it('leaves what the form cannot show to the JSON field', () => {
    for (const config of [{ allow: ['a', 'b'] }, { allow: ['a'], order: ['b'] }, { fallback: ['a'] }, { allow_fallbacks: false }]) {
      expect(readUpstream('openrouter', config)).toEqual({ kind: 'custom' });
    }
    expect(readUpstream('openrouter', { order: ['a'], allow_fallbacks: false })).toMatchObject({ onFailure: 'error' });
  });

  it('says only what the router lists about a provider', () => {
    expect(upstreamFacts({ id: 'a' })).toBe('');
    expect(upstreamFacts({ id: 'a', available: false, context_window: 131072, input_cost_per_million: 0.5 })).toBe(
      'Listed as unavailable · Context 131,072 · $0.50 in per million tokens',
    );
    expect(upstreamFacts({ id: 'a', prompt_cache: false })).toBe('No prompt cache');
    expect(upstreamFacts({ id: 'a', prompt_cache: true })).toBe('Prompt cache');
    expect(upstreamFacts({ id: 'a', prompt_cache: true, cached_input_cost_per_million: 0.05 })).toBe('$0.05 cached per million tokens');
  });
});
