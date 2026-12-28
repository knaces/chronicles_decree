// Pure view-model helpers for recorded model call usage. Provider-reported
// numbers and local estimates are never mixed in one figure without saying so.
import type { BuildTiming, PromptBuild, PromptBuilds, UsageCall, UsageTotals } from '@/contracts/wire.generated';

export interface UsageStat {
  key: string;
  label: string;
  value: string;
  hint?: string;
}

export function formatCount(value: number): string {
  return Math.round(value).toLocaleString('en-US');
}

export function formatMs(ms: number): string {
  if (ms > 0 && ms < 0.5) return '<1 ms';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 59_950) return `${(ms / 1000).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export function formatUsd(value: number): string {
  if (value === 0) return '$0';
  return value < 0.01 ? `$${value.toFixed(5)}` : `$${value.toFixed(3)}`;
}

/** Cache hit rate over the prompt tokens of calls that reported a cache field. */
export function cacheHitRate(read: number, prompt: number): string {
  return prompt > 0 ? `${((read / prompt) * 100).toFixed(1)}%` : 'not reported';
}

/** Output speed after the first token, in tokens per second (null if unknown). */
const MIN_SPEED_WINDOW_MS = 500;

export function outputSpeed(call: UsageCall): number | null {
  const tokens = call.reported ? call.completion_tokens : call.est_completion_tokens;
  const ms = call.duration_ms - (call.first_token_ms ?? 0);
  // A reply that arrives in one burst leaves no window to measure a rate over.
  return call.first_token_ms && tokens > 0 && ms >= MIN_SPEED_WINDOW_MS ? tokens / (ms / 1000) : null;
}

/** Provider charge when reported, otherwise the catalog-price estimate. */
function costStat(totals: UsageTotals): UsageStat {
  if (totals.cost_calls > 0) {
    return {
      key: 'cost',
      label: 'Cost (provider)',
      value: formatUsd(totals.cost_usd),
      hint: `${totals.cost_calls} of ${totals.calls} calls`,
    };
  }
  return {
    key: 'cost',
    label: 'Cost (estimate)',
    value: totals.priced_calls > 0 ? formatUsd(totals.est_cost_usd) : 'no price',
    hint: totals.priced_calls > 0 ? `${totals.priced_calls} of ${totals.calls} calls` : undefined,
  };
}

/** What picture and speech calls are billed by, for calls or totals that have any. */
export function mediaParts(of: {
  images?: number;
  input_chars?: number;
  audio_seconds?: number;
}): string[] {
  const parts: string[] = [];
  if (of.images) parts.push(`${formatCount(of.images)} ${of.images === 1 ? 'picture' : 'pictures'}`);
  if (of.input_chars) parts.push(`${formatCount(of.input_chars)} characters`);
  if (of.audio_seconds) parts.push(`${Number(of.audio_seconds.toFixed(1))} s audio`);
  return parts;
}

/** Picture and speech calls carry no token counts unless the provider sent some. */
function hasTokens(call: UsageCall): boolean {
  return call.reported || call.est_prompt_tokens > 0 || call.est_completion_tokens > 0;
}

export function totalsStats(totals: UsageTotals): UsageStat[] {
  const reported = `${totals.reported_calls} of ${totals.calls} calls reported`;
  const media: Array<[string, string, number]> = [
    ['images', 'Pictures', totals.images],
    ['chars', 'Characters spoken', totals.input_chars],
    ['audio', 'Audio seconds', Math.round(totals.audio_seconds * 10) / 10],
  ];
  return [
    ...media
      .filter(([, , value]) => value > 0)
      .map(([key, label, value]) => ({ key, label, value: formatCount(value) })),
    {
      key: 'calls',
      label: 'Calls',
      value: formatCount(totals.calls),
      hint: `${totals.errors} failed, ${totals.canceled} stopped`,
    },
    {
      key: 'input',
      label: 'Input tokens',
      value: totals.reported_calls > 0 ? formatCount(totals.prompt_tokens) : 'not reported',
      hint: reported,
    },
    {
      key: 'output',
      label: 'Output tokens',
      value: totals.reported_calls > 0 ? formatCount(totals.completion_tokens) : 'not reported',
      hint: totals.reasoning_tokens > 0 ? `${formatCount(totals.reasoning_tokens)} reasoning` : reported,
    },
    {
      key: 'cache',
      label: 'Cache hit rate',
      value: cacheHitRate(totals.cache_read_tokens, totals.cache_prompt_tokens),
      hint:
        totals.cache_prompt_tokens > 0 || totals.cache_write_tokens > 0
          ? `${formatCount(totals.cache_read_tokens)} read, ${formatCount(totals.cache_write_tokens)} written`
          : 'the provider sent no cache counts',
    },
    costStat(totals),
    {
      key: 'estimate',
      label: 'Local estimate',
      value: `~${formatCount(totals.est_prompt_tokens)} in`,
      hint: `~${formatCount(totals.est_completion_tokens)} out`,
    },
    {
      key: 'ttft',
      label: 'Avg first token',
      value:
        totals.first_token_calls > 0
          ? formatMs(totals.first_token_ms / totals.first_token_calls)
          : 'none',
    },
    {
      key: 'time',
      label: 'Total model time',
      value: formatMs(totals.duration_ms),
      hint: totals.calls > 0 ? `${formatMs(totals.duration_ms / totals.calls)} per call` : undefined,
    },
  ];
}

/** One line for a group of calls. A figure that says nothing is left out. */
export function totalsLine(totals: UsageTotals): string {
  const parts = [`${formatCount(totals.calls)} ${totals.calls === 1 ? 'call' : 'calls'}`];
  const ended = totals.errors + totals.canceled;
  if (totals.errors > 0) {
    parts.push(totals.errors === totals.calls ? 'failed' : `${formatCount(totals.errors)} failed`);
  }
  if (totals.canceled > 0) {
    parts.push(totals.canceled === totals.calls ? 'stopped' : `${formatCount(totals.canceled)} stopped`);
  }
  const media = mediaParts(totals);
  parts.push(...media);
  const answered = totals.calls > ended;
  if (totals.prompt_tokens > 0 || totals.completion_tokens > 0) {
    parts.push(`${formatCount(totals.prompt_tokens)} in`, `${formatCount(totals.completion_tokens)} out`);
    parts.push(
      totals.cache_prompt_tokens > 0
        ? `${cacheHitRate(totals.cache_read_tokens, totals.cache_prompt_tokens)} cached`
        : 'cache not reported',
    );
  } else if (answered && media.length === 0) {
    parts.push('tokens not reported');
  }
  if (totals.cost_calls > 0) parts.push(formatUsd(totals.cost_usd));
  else if (totals.priced_calls > 0) parts.push(`~${formatUsd(totals.est_cost_usd)}`);
  else if (answered) parts.push('no price');
  return parts.join(' \u00b7 ');
}

const PURPOSE_LABELS: Record<string, string> = {
  reply: 'Reply',
  draft: 'Message draft',
  reword: 'Rewording',
  party: 'Party',
  universe: 'Universe',
  keepalive: 'Cache keepalive',
  image_prompt: 'Image prompt',
  image: 'Picture',
  speech: 'Speech',
  guided: 'Guided',
  compression: 'Compression',
};

export function purposeLabel(purpose: string): string {
  return PURPOSE_LABELS[purpose] ?? (purpose || 'Other');
}

const REBUILD_REASONS: Record<string, string> = {
  new: 'First prompt, app restart or other model',
  expired: 'Cache expired',
  history: 'Older turns changed',
  summary: 'Summary updated',
  lore: 'Lore switched off or deleted',
  settings: 'Settings or instructions changed',
  interval: 'Planned',
  room: 'Room used up (normal)',
};

export function rebuildReason(reason: string): string {
  return REBUILD_REASONS[reason] ?? reason;
}

/** "12 rebuilds, 88 appends, about 8 turns apart" */
export function buildsLine(builds: PromptBuilds): string {
  const count = (value: number, word: string) => `${formatCount(value)} ${word}${value === 1 ? '' : 's'}`;
  const parts = [count(builds.rebuilds, 'rebuild'), count(builds.appends, 'append')];
  if (builds.turns_between) {
    parts.push(`about ${count(Math.round(builds.turns_between), 'turn')} apart`);
  }
  return parts.join(', ');
}

export interface BuildKind {
  key: 'rebuild' | 'append';
  label: string;
  /** Absent when no turn of this kind brought text. */
  firstWords?: string;
  build: string;
}

/** Average times of rebuilt and appended turns, for the kinds the chat has. */
export function buildKinds(builds: PromptBuilds): BuildKind[] {
  const kind = (key: BuildKind['key'], label: string, time: BuildTiming): BuildKind => ({
    key,
    label,
    ...(time.first_token_turns > 0 ? { firstWords: formatMs(time.first_token_ms) } : {}),
    build: formatMs(time.build_ms),
  });
  return [
    ...(builds.rebuilds > 0 ? [kind('rebuild', 'Rebuilt, average', builds.rebuild_time)] : []),
    ...(builds.appends > 0 ? [kind('append', 'Appended, average', builds.append_time)] : []),
  ];
}

/**
 * How the prompt of a turn came about, from its calls (newest first): the call
 * that rebuilt stands for the turn, else the first one. Older calls say nothing.
 */
export function turnBuildLine(calls: readonly UsageCall[]): string | null {
  const builds = calls
    .filter((call) => call.purpose === 'reply')
    .map((call) => call.build)
    .filter((build): build is PromptBuild => Boolean(build));
  const build = builds.filter((entry) => entry.rebuilt).at(-1) ?? builds.at(-1);
  if (!build) return null;
  const how = !build.rebuilt
    ? 'Appended'
    : build.reason
      ? `Rebuilt: ${rebuildReason(build.reason)}`
      : 'Rebuilt';
  return `${how}, built in ${formatMs(build.build_ms)}`;
}

/** One-line token/timing summary of a call. */
export function callSummary(call: UsageCall): string {
  // A router says which company answered; a change of it explains a lost cache.
  const parts: string[] = [...(call.served_provider ? [`via ${call.served_provider}`] : []), ...mediaParts(call)];
  if (!hasTokens(call)) {
    // nothing to say about tokens
  } else if (call.reported) {
    parts.push(`${formatCount(call.prompt_tokens)} in`, `${formatCount(call.completion_tokens)} out`);
    if (call.cache_reported) {
      parts.push(`${cacheHitRate(call.cache_read_tokens, call.prompt_tokens)} cached`);
    }
  } else {
    parts.push(
      `~${formatCount(call.est_prompt_tokens)} in`,
      `~${formatCount(call.est_completion_tokens)} out (estimated)`,
    );
  }
  if (call.first_token_ms) parts.push(`first token ${formatMs(call.first_token_ms)}`);
  parts.push(`total ${formatMs(call.duration_ms)}`);
  const speed = outputSpeed(call);
  if (speed !== null) parts.push(`${speed.toFixed(1)} tok/s`);
  if (call.cost_usd !== undefined && call.cost_usd !== null) parts.push(formatUsd(call.cost_usd));
  else if (call.est_cost_usd !== undefined && call.est_cost_usd !== null) {
    parts.push(`~${formatUsd(call.est_cost_usd)}`);
  }
  return parts.join(' · ');
}

/** Every recorded field of a call, for comparing with provider records. */
export function callRows(call: UsageCall): Array<{ label: string; value: string }> {
  const tokens = hasTokens(call);
  const counted = (value: number) =>
    !tokens ? undefined : call.reported ? formatCount(value) : 'not reported';
  const rows: Array<[string, string | undefined]> = [
    ['Time', new Date(call.created_at).toISOString()],
    ['Response id', call.response_id],
    ['Connection', call.connection],
    ['Model', call.model],
    ['Served model', call.served_model],
    ['Served by', call.served_provider],
    ['Finish reason', call.finish_reason],
    ['Error', call.error],
    ['Pictures', call.images ? formatCount(call.images) : undefined],
    ['Input characters', call.input_chars ? formatCount(call.input_chars) : undefined],
    ['Audio seconds', call.audio_seconds ? String(call.audio_seconds) : undefined],
    ['Input (provider)', counted(call.prompt_tokens)],
    ['Input (estimate)', tokens ? `~${formatCount(call.est_prompt_tokens)}` : undefined],
    ['Output (provider)', counted(call.completion_tokens)],
    ['Output (estimate)', tokens ? `~${formatCount(call.est_completion_tokens)}` : undefined],
    ['Reasoning tokens', call.reasoning_tokens > 0 ? formatCount(call.reasoning_tokens) : undefined],
    ['Cache read', !tokens ? undefined : call.cache_reported ? formatCount(call.cache_read_tokens) : 'not reported'],
    ['Cache write', counted(call.cache_write_tokens)],
    ['Cost (provider)', call.cost_usd != null ? formatUsd(call.cost_usd) : undefined],
    ['Cost (estimate)', call.est_cost_usd != null ? formatUsd(call.est_cost_usd) : undefined],
    ['Prefix hash', call.prefix_hash],
    ['Cache key', call.cache_key],
  ];
  return rows
    .filter((row): row is [string, string] => Boolean(row[1]))
    .map(([label, value]) => ({ label, value }));
}

export interface SentMessage {
  role: string;
  text: string;
  cached: boolean;
}

/** Messages of a sent request body, flattening content parts. */
export function sentMessages(request: unknown): SentMessage[] {
  // Anthropic takes the opening text as `system`, a ChatGPT plan as
  // `instructions` with the messages under `input`.
  const body = (request ?? {}) as Record<'messages' | 'input' | 'system' | 'instructions', unknown>;
  const messages = body.messages ?? body.input;
  if (!Array.isArray(messages)) return [];
  const opening = body.system ?? body.instructions;
  return [...(opening ? [{ role: 'system', content: opening }] : []), ...messages].map((entry) => {
    const message = entry as { role?: unknown; content?: unknown };
    const parts = Array.isArray(message.content)
      ? (message.content as Array<{ text?: unknown; cache_control?: unknown }>)
      : [];
    return {
      role: typeof message.role === 'string' ? message.role : 'unknown',
      text: Array.isArray(message.content)
        ? parts.map((part) => (typeof part.text === 'string' ? part.text : '')).join('')
        : typeof message.content === 'string'
          ? message.content
          : '',
      cached: parts.some((part) => Boolean(part.cache_control)),
    };
  });
}

const CSV_COLUMNS = [
  'created_at', 'purpose', 'status', 'model', 'served_model', 'served_provider', 'response_id',
  'reported', 'prompt_tokens', 'completion_tokens', 'cache_read_tokens', 'cache_write_tokens',
  'reasoning_tokens', 'cost_usd', 'est_prompt_tokens', 'est_completion_tokens', 'est_cost_usd',
  'first_token_ms', 'duration_ms', 'finish_reason', 'images', 'input_chars', 'audio_seconds',
] as const;

/** Calls as CSV, for lining up against a provider's export. */
export function callsCsv(calls: readonly UsageCall[]): string {
  const cell = (value: unknown): string => {
    const text = value === undefined || value === null ? '' : String(value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const lines = calls.map((call) =>
    CSV_COLUMNS.map((column) =>
      cell(column === 'created_at' ? new Date(call.created_at).toISOString() : call[column]),
    ).join(','),
  );
  return [CSV_COLUMNS.join(','), ...lines].join('\n');
}
