import { describe, expect, it } from 'vitest';
import type { PromptBuild, PromptBuilds, UsageCall, UsageTotals } from '@/contracts/wire.generated';
import {
  buildKinds,
  buildsLine,
  callRows,
  callSummary,
  callsCsv,
  purposeLabel,
  sentMessages,
  totalsLine,
  totalsStats,
  turnBuildLine,
} from '../usage-helpers';

const totals: UsageTotals = {
  calls: 2,
  errors: 0,
  canceled: 0,
  reported_calls: 1,
  prompt_tokens: 1000,
  completion_tokens: 100,
  cache_read_tokens: 800,
  cache_write_tokens: 0,
  reasoning_tokens: 0,
  cache_prompt_tokens: 1000,
  est_prompt_tokens: 1900,
  est_completion_tokens: 190,
  images: 0,
  input_chars: 0,
  audio_seconds: 0,
  cost_usd: 0,
  cost_calls: 0,
  est_cost_usd: 0.25,
  priced_calls: 2,
  duration_ms: 4000,
  first_token_ms: 900,
  first_token_calls: 2,
};

const call: UsageCall = {
  id: 'u1',
  created_at: 1_700_000_000_000,
  purpose: 'reply',
  connection_id: 'c',
  connection: 'Main, fast',
  model: 'm',
  status: 'ok',
  duration_ms: 3000,
  first_token_ms: 1000,
  reported: false,
  cache_reported: false,
  prompt_tokens: 0,
  completion_tokens: 0,
  cache_read_tokens: 0,
  cache_write_tokens: 0,
  reasoning_tokens: 0,
  est_prompt_tokens: 500,
  est_completion_tokens: 40,
};

const stat = (key: string, from: UsageTotals) => totalsStats(from).find((entry) => entry.key === key);

describe('prompt rebuilds', () => {
  const builds: PromptBuilds = {
    turns: 100,
    rebuilds: 12,
    appends: 88,
    turns_between: 8.2,
    reasons: [],
    rebuild_time: { build_ms: 35, first_token_ms: 2100, first_token_turns: 12 },
    append_time: { build_ms: 0.2, first_token_ms: 0, first_token_turns: 0 },
  };

  it('sums up the turns and leaves out what is not known', () => {
    expect(buildsLine(builds)).toBe('12 rebuilds, 88 appends, about 8 turns apart');
    expect(buildsLine({ ...builds, rebuilds: 1, appends: 0, turns_between: undefined })).toBe(
      '1 rebuild, 0 appends',
    );
    expect(buildKinds(builds)).toMatchObject([
      { key: 'rebuild', firstWords: '2.1 s', build: '35 ms' },
      { key: 'append', build: '<1 ms' },
    ]);
    expect(buildKinds(builds)[1]).not.toHaveProperty('firstWords');
    expect(buildKinds({ ...builds, rebuilds: 0 }).map(({ key }) => key)).toEqual(['append']);
  });

  it('says how the prompt of a turn came about', () => {
    const built = (build: Partial<PromptBuild>, purpose = 'reply'): UsageCall => ({
      ...call,
      purpose,
      build: { rebuilt: false, build_ms: 12, context_size: 8000, instructions: 1, lore: 0, ...build },
    });
    const expired = built({ rebuilt: true, reason: 'expired', build_ms: 40 });
    expect(turnBuildLine([built({})])).toBe('Appended, built in 12 ms');
    // Newest first: a swipe that only appended does not hide the rebuild.
    expect(turnBuildLine([built({}), expired])).toBe('Rebuilt: Cache expired, built in 40 ms');
    expect(turnBuildLine([built({ rebuilt: true, reason: 'new' }, 'party'), built({})])).toBe(
      'Appended, built in 12 ms',
    );
    expect(turnBuildLine([call])).toBeNull();
  });
});

describe('usage helpers', () => {
  it('shows what picture and speech calls are billed by, without token figures', () => {
    const picture: UsageCall = {
      ...call,
      purpose: 'image',
      images: 1,
      est_prompt_tokens: 0,
      est_completion_tokens: 0,
      first_token_ms: 0,
    };
    expect(callSummary(picture)).toBe('1 picture · total 3.0 s');
    expect(callRows(picture).map((row) => row.label)).not.toContain('Input (provider)');
    expect(callSummary({ ...picture, images: 0, purpose: 'speech', input_chars: 1200, audio_seconds: 8.25 }))
      .toContain('1,200 characters · 8.3 s audio');
    expect(purposeLabel('speech')).toBe('Speech');
    expect(stat('images', { ...totals, images: 2 })?.value).toBe('2');
    expect(callsCsv([picture]).split('\n')[0]).toContain('images,input_chars,audio_seconds');
  });

  it('labels cost as estimate unless the provider reported it', () => {
    expect(stat('cost', totals)).toMatchObject({ label: 'Cost (estimate)', value: '$0.250' });
    expect(stat('cost', { ...totals, cost_calls: 1, cost_usd: 0.002 })?.label).toBe('Cost (provider)');
    expect(stat('cache', totals)?.value).toBe('80.0%');
    expect(stat('cache', { ...totals, cache_prompt_tokens: 0 })?.value).toBe('not reported');
  });

  it('marks locally counted tokens as estimated', () => {
    expect(callSummary(call)).toContain('~500 in · ~40 out (estimated)');
    expect(callSummary(call)).toContain('20.0 tok/s');
  });

  it('names the upstream a router used, only when it was reported', () => {
    expect(callSummary({ ...call, served_provider: 'DeepInfra' })).toMatch(/^via DeepInfra · /);
    expect(callSummary(call)).not.toContain('via');
  });

  it('reads sent messages in both content shapes', () => {
    expect(
      sentMessages({
        messages: [
          { role: 'system', content: [{ type: 'text', text: 'rules', cache_control: {} }] },
          { role: 'user', content: 'hi' },
        ],
      }),
    ).toEqual([
      { role: 'system', text: 'rules', cached: true },
      { role: 'user', text: 'hi', cached: false },
    ]);
  });

  it('shows the opening text that a service takes apart from the messages', () => {
    const rest = [{ role: 'user', content: 'hi' }];
    const shown = (cached: boolean) => [{ role: 'system', text: 'rules', cached }, { role: 'user', text: 'hi', cached: false }];
    expect(sentMessages({ system: [{ type: 'text', text: 'rules', cache_control: {} }], messages: rest })).toEqual(shown(true));
    expect(sentMessages({ instructions: 'rules', input: rest })).toEqual(shown(false));
  });

  it('writes one CSV line per call', () => {
    const lines = callsCsv([call]).split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('2023-11-14T22:13:20.000Z,reply,ok,m');
  });
});

describe('purpose labels', () => {
  it('names the compression calls of the LLM method', () => {
    expect(purposeLabel('compression')).toBe('Compression');
  });
});

describe('totalsLine', () => {
  const none: UsageTotals = {
    ...totals,
    calls: 1,
    reported_calls: 0,
    prompt_tokens: 0,
    completion_tokens: 0,
    cache_read_tokens: 0,
    cache_prompt_tokens: 0,
    cost_calls: 0,
    priced_calls: 0,
  };
  it('says that the only call failed, and nothing else', () => {
    expect(totalsLine({ ...none, errors: 1 })).toBe('1 call \u00b7 failed');
  });
  it('counts failures beside the calls that answered', () => {
    expect(totalsLine({ ...none, calls: 3, errors: 1 })).toBe(
      '3 calls \u00b7 1 failed \u00b7 tokens not reported \u00b7 no price',
    );
  });
});
