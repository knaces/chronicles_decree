// Pure view-model/formatting helpers for the chat.context panel and its shared
// context/payload subcomponents. No store access (only the guarded clipboard
// helper touches a browser global) so tests can cover every rule in Node.
import type {
  Block,
  BudgetReport,
  HistoryReport,
  Payload,
  PromptContextResponse,
  PromptLoreActivation,
  PromptPayloadRequestStrict,
  PromptPayloadResponse,
} from '@/contracts/wire.generated';
import { SCROLL_BUDGET_MODE_OPTIONS, SCROLL_BUDGET_PRESET_OPTIONS } from '@/stores/profile-config-core';
import type { ProfileFieldOption } from '@/stores/profile-config-core';
import { PROMPT_PARTS } from './context-parts';
import type { PromptPart } from './context-parts';
import { formatCount } from './usage-helpers';

export type BadgeSeverity =
  | 'primary'
  | 'secondary'
  | 'success'
  | 'info'
  | 'warning'
  | 'error'
  | 'neutral';

export interface BadgeVM {
  label: string;
  color: BadgeSeverity;
}

export interface KeyValueRow {
  key: string;
  label: string;
  value: string;
  mono?: boolean;
  copyable?: boolean;
}

export interface BudgetSectionVM {
  key: 'hard' | 'history';
  label: string;
  rows: KeyValueRow[];
}

export interface BudgetViewVM {
  summary: KeyValueRow[];
  sections: BudgetSectionVM[];
  hardError: string | null;
  loreDropped: string[];
  warnings: string[];
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

/** Antd-free safe pretty printer: `JSON.stringify(value, null, 2)` fallback. */
export function prettyJson(value: unknown): string {
  try {
    const text = JSON.stringify(value, null, 2);
    return text === undefined ? String(value) : text;
  } catch {
    return String(value);
  }
}

/** Guarded clipboard write; returns false when unavailable or rejected. */
export async function copyToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    const clipboard =
      typeof navigator !== 'undefined' ? (navigator as Navigator).clipboard : undefined;
    if (!clipboard || typeof clipboard.writeText !== 'function') return false;
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// --- Budget report ---------------------------------------------------------

const optionLabel = (options: readonly ProfileFieldOption[], value: string): string =>
  options.find((option) => option.value === value)?.label ?? value;

/** The split in force, in the words of the context split settings. */
export function budgetSummaryRows(report: BudgetReport | null | undefined): KeyValueRow[] {
  if (!report) return [];
  const mode = optionLabel(SCROLL_BUDGET_MODE_OPTIONS, report.mode);
  const preset = optionLabel(SCROLL_BUDGET_PRESET_OPTIONS, report.preset);
  const rows: KeyValueRow[] = [
    // The preset only counts in Simple.
    { key: 'split', label: 'Context split', value: report.mode === 'advanced' ? mode : `${mode}, ${preset}` },
  ];
  if (report.lore_ceiling) {
    rows.push({ key: 'lore_ceiling', label: 'Lore, tokens at most', value: formatCount(report.lore_ceiling) });
  }
  return rows;
}

export function budgetSections(report: BudgetReport | null | undefined): BudgetSectionVM[] {
  if (!report) return [];
  const { hard, used, targets } = report;
  const share = (on: boolean, value: number, target: number): string =>
    on ? `${formatCount(value)} of ${formatCount(target)}` : 'Off';
  return [
    {
      key: 'hard',
      label: 'Comes off first',
      rows: [
        { key: 'instructions', label: 'Instructions and cards', value: formatCount(hard.instructions) },
        { key: 'lore', label: 'Lore', value: formatCount(hard.lore) },
        { key: 'recent_rounds', label: 'Newest rounds, sent whole', value: formatCount(hard.recent_rounds) },
        { key: 'current_turn', label: 'Your message', value: formatCount(hard.current_turn) },
      ],
    },
    {
      key: 'history',
      label: 'Left for older turns',
      rows: [
        { key: 'available', label: 'All together', value: formatCount(report.available) },
        { key: 'verbatim', label: PROMPT_PARTS.turns.label, value: share(true, used.verbatim, targets.verbatim) },
        {
          key: 'compression',
          label: PROMPT_PARTS.older.label,
          value: share(targets.compression > 0, used.compression, targets.compression),
        },
        { key: 'summary', label: PROMPT_PARTS.summary.label, value: share(Boolean(report.summary_on), used.summary, targets.summary) },
        { key: 'reserved', label: 'Kept free for new turns', value: formatCount(targets.reserved) },
      ],
    },
  ];
}

export function budgetView(report: BudgetReport | null | undefined): BudgetViewVM | null {
  if (!report) return null;
  return {
    summary: budgetSummaryRows(report),
    sections: budgetSections(report),
    hardError:
      typeof report.hard_error === 'string' && report.hard_error.length > 0
        ? report.hard_error
        : null,
    loreDropped: stringArray(report.lore_dropped),
    warnings: stringArray(report.warnings),
  };
}

// --- Lore activation -------------------------------------------------------

export type LoreGroupKey = 'baked' | 'transient' | 'appends' | 'deferred' | 'dropped';

export interface LoreGroupVM {
  key: LoreGroupKey;
  label: string;
  items: string[];
}

export interface LoreActivationView {
  usage: string;
  used: number;
  budget: number;
  warnings: string[];
  groups: LoreGroupVM[];
  hasItems: boolean;
}

export function loreActivationGroups(
  activation: PromptLoreActivation | null | undefined,
): LoreGroupVM[] {
  if (!activation) return [];
  return [
    { key: 'baked', label: 'In the prompt prefix', items: stringArray(activation.baked) },
    { key: 'transient', label: 'Transient, at the end', items: stringArray(activation.transient) },
    { key: 'appends', label: 'Added since the last rebuild', items: stringArray(activation.appends) },
    { key: 'deferred', label: 'Waiting for the next rebuild', items: stringArray(activation.deferred) },
    { key: 'dropped', label: 'Left out, no room', items: stringArray(activation.dropped) },
  ];
}

export function loreActivationView(
  activation: PromptLoreActivation | null | undefined,
): LoreActivationView | null {
  if (!activation) return null;
  const groups = loreActivationGroups(activation);
  const used = typeof activation.used === 'number' ? activation.used : 0;
  const budget = typeof activation.budget === 'number' ? activation.budget : 0;
  return {
    usage: `${formatCount(used)} of ${formatCount(budget)} tokens`,
    used,
    budget,
    warnings: stringArray(activation.warnings),
    groups,
    hasItems: groups.some((group) => group.items.length > 0),
  };
}

// --- Blocks ----------------------------------------------------------------

export interface BlockVM {
  key: string;
  title: string;
  badges: BadgeVM[];
  text: string;
  hasText: boolean;
}

// Sources whose block name is an internal tag, so the label stands in for both.
const SOURCE_LABELS: Record<string, string> = {
  'chat-recall': 'Recalled old turns',
  'cot-instruction': 'COT instruction',
};

export function blockTitle(index: number, block: Block): string {
  const name = typeof block.name === 'string' ? block.name.trim() : '';
  const source = typeof block.source === 'string' ? block.source.trim() : '';
  return `${index + 1}. ${SOURCE_LABELS[source] ?? (name || source || 'Block')}`;
}

export function blockBadges(block: Block): BadgeVM[] {
  const badges: BadgeVM[] = [];
  if (block.section) badges.push({ label: block.section, color: 'secondary' });
  if (block.source) {
    badges.push({ label: SOURCE_LABELS[block.source] ?? block.source, color: 'info' });
  }
  if (block.role) badges.push({ label: block.role, color: 'secondary' });
  for (const scope of stringArray(block.scope)) {
    if (scope) badges.push({ label: scope, color: 'neutral' });
  }
  if (block.member) badges.push({ label: `member ${block.member}`, color: 'neutral' });
  if (block.turn_id) badges.push({ label: `turn ${block.turn_id}`, color: 'neutral' });
  badges.push({ label: `${formatCount(block.tokens)} tokens`, color: 'info' });
  if (block.compressed) badges.push({ label: 'Compressed', color: 'warning' });
  return badges;
}

export function blockViews(blocks: readonly Block[] | null | undefined): BlockVM[] {
  if (!Array.isArray(blocks)) return [];
  return blocks.map((block, index) => ({
    key: `${index}:${block.section}:${block.name ?? block.source ?? ''}`,
    title: blockTitle(index, block),
    badges: blockBadges(block),
    text: typeof block.text === 'string' ? block.text : '',
    hasText: typeof block.text === 'string' && block.text.length > 0,
  }));
}

// --- Context / payload metadata rows ---------------------------------------

export function contextMetaRows(
  response: PromptContextResponse | null | undefined,
): KeyValueRow[] {
  if (!response) return [];
  const rows: KeyValueRow[] = [
    { key: 'token_estimate', label: 'Token estimate', value: `~${formatCount(response.token_estimate)} tokens` },
  ];
  if (response.prefix_hash) {
    rows.push({
      key: 'prefix_hash',
      label: 'Prefix fingerprint',
      value: response.prefix_hash,
      mono: true,
      copyable: true,
    });
  }
  if (response.prompt_cache_key) {
    rows.push({
      key: 'prompt_cache_key',
      label: 'Prompt cache key',
      value: response.prompt_cache_key,
      mono: true,
      copyable: true,
    });
  }
  if (response.previous_response_id) {
    rows.push({
      key: 'previous_response_id',
      label: 'Previous response id',
      value: response.previous_response_id,
      mono: true,
      copyable: true,
    });
  }
  return rows;
}

export function payloadMetaRows(
  response: PromptPayloadResponse | null | undefined,
): KeyValueRow[] {
  if (!response) return [];
  const rows: KeyValueRow[] = [];
  if (response.prefix_hash) {
    rows.push({
      key: 'prefix_hash',
      label: 'Prefix fingerprint',
      value: response.prefix_hash,
      mono: true,
      copyable: true,
    });
  }
  if (response.prompt_cache_key) {
    rows.push({
      key: 'prompt_cache_key',
      label: 'Prompt cache key',
      value: response.prompt_cache_key,
      mono: true,
      copyable: true,
    });
  }
  if (response.previous_response_id) {
    rows.push({
      key: 'previous_response_id',
      label: 'Previous response id',
      value: response.previous_response_id,
      mono: true,
      copyable: true,
    });
  }
  if (response.main_key) {
    rows.push({
      key: 'main_key',
      label: 'Main key',
      value: response.main_key,
      mono: true,
      copyable: true,
    });
  }
  rows.push({
    key: 'token_estimate',
    label: 'Token estimate',
    value: `~${formatCount(response.token_estimate)} tokens`,
  });
  rows.push({ key: 'total_tokens', label: 'Total tokens', value: formatCount(response.total_tokens) });
  rows.push({ key: 'context_size', label: 'Context size', value: formatCount(response.context_size) });
  rows.push({
    key: 'rebuild_turns',
    label: 'Rebuild turns',
    value: String(response.rebuild_turns),
  });
  rows.push({
    key: 'turns_since_rebuild',
    label: 'Turns since rebuild',
    value: String(response.turns_since_rebuild),
  });
  return rows;
}

export function payloadBadges(
  response: PromptPayloadResponse | null | undefined,
): BadgeVM[] {
  if (!response) return [];
  const badges: BadgeVM[] = [];
  if (response.profile) badges.push({ label: response.profile, color: 'secondary' });
  if (response.surface) badges.push({ label: response.surface, color: 'secondary' });
  if (response.grouping) badges.push({ label: response.grouping, color: 'secondary' });
  if (response.scope_id) badges.push({ label: `scope ${response.scope_id}`, color: 'secondary' });
  badges.push({
    label: `${Array.isArray(response.blocks) ? response.blocks.length : 0} blocks`,
    color: 'secondary',
  });
  badges.push({
    label: `${Array.isArray(response.main) ? response.main.length : 0} main blocks`,
    color: 'secondary',
  });
  if (response.cached) badges.push({ label: 'Cached', color: 'success' });
  if (response.rebuilt) badges.push({ label: 'Rebuilt', color: 'info' });
  return badges;
}

// --- Party prompt summaries (context preview `party_prompts`) ---------------

export interface PartyPromptSummary {
  key: string;
  blockCount: number;
  mainCount: number;
  tokenEstimate: number | null;
  totalTokens: number | null;
  prefixHash: string;
  warnings: string[];
  summary: string;
  json: string;
}

export function partyPromptSummary(
  key: string,
  payload: Payload | null | undefined,
): PartyPromptSummary {
  const blocks = Array.isArray(payload?.blocks) ? payload.blocks : [];
  const main = Array.isArray(payload?.main) ? payload.main : [];
  const tokenEstimate =
    typeof payload?.token_estimate === 'number' ? payload.token_estimate : null;
  const totalTokens = typeof payload?.total_tokens === 'number' ? payload.total_tokens : null;
  const parts = [`${blocks.length} blocks`, `${main.length} main blocks`];
  if (tokenEstimate !== null) parts.push(`~${formatCount(tokenEstimate)} tokens`);
  if (totalTokens !== null) parts.push(`${formatCount(totalTokens)} total tokens`);
  return {
    key,
    blockCount: blocks.length,
    mainCount: main.length,
    tokenEstimate,
    totalTokens,
    prefixHash: typeof payload?.prefix_hash === 'string' ? payload.prefix_hash : '',
    warnings: stringArray(payload?.warnings),
    summary: parts.join(' - '),
    json: prettyJson(payload ?? {}),
  };
}

/** A party member's name for lists; the id when the roster does not know it. */
export function partyMemberName(
  party: { members?: ReadonlyArray<{ id: string; name: string }> } | null | undefined,
  id: string,
): string {
  return party?.members?.find((member) => member.id === id)?.name || id;
}

/** Party prompts are keyed `party:group` or `party:<member id>`. */
export function partyPromptTitle(
  party: Parameters<typeof partyMemberName>[0],
  key: string,
): string {
  const id = key.replace(/^party:/, '');
  if (id === key) return key;
  return id === 'group' ? 'Party group' : partyMemberName(party, id);
}

export function partyPromptSummaries(
  partyPrompts: Record<string, Payload> | null | undefined,
): PartyPromptSummary[] {
  if (!partyPrompts || typeof partyPrompts !== 'object') return [];
  return Object.keys(partyPrompts)
    .sort((a, b) => a.localeCompare(b))
    .map((key) => partyPromptSummary(key, partyPrompts[key]));
}

// --- Payload request -------------------------------------------------------

export const PAYLOAD_SURFACES = ['user', 'party', 'universe'] as const;
export type PayloadSurface = (typeof PAYLOAD_SURFACES)[number];

export const PAYLOAD_SURFACE_OPTIONS: Array<{ label: string; value: PayloadSurface }> = [
  { label: 'User', value: 'user' },
  { label: 'Party', value: 'party' },
  { label: 'Universe', value: 'universe' },
];

export function isPayloadSurface(value: unknown): value is PayloadSurface {
  return typeof value === 'string' && (PAYLOAD_SURFACES as readonly string[]).includes(value);
}

/** Minimal payload request: valid surface included, empty/invalid omitted. */
export function buildPayloadRequest(
  surface: string | null | undefined,
): PromptPayloadRequestStrict {
  if (surface && isPayloadSurface(surface)) return { surface };
  return {};
}

// --- Context usage -----------------------------------------------------------

export type ContextState = 'ok' | 'tight' | 'full';

export interface ContextPart {
  key: PromptPart;
  label: string;
  value: number;
  /** What the name means, and what is worth knowing about it now. */
  help?: string;
}

export interface ContextUsage {
  used: number;
  /** The context size: what may be sent. */
  size: number;
  parts: ContextPart[];
  state: ContextState;
  /** Instructions and cards crowd out the story: worth a mark, not a message. */
  heavyInstructions: boolean;
  hints: string[];
  /** The history turns sent, by form, and how far back they reach. */
  turns?: string;
}

/** A part as a share of the context, in whole percent. */
export function contextShare(usage: ContextUsage, part: ContextPart): string {
  const percent = (part.value / usage.size) * 100;
  return percent > 0 && percent < 1 ? '<1%' : `${Math.round(percent)}%`;
}

/** Why the prompt is rebuilt unusually often; a prompt that is tight says that instead. */
export function rebuildHint(preview: PromptContextResponse | null): string | null {
  return contextUsage(preview)?.state === 'ok' ? (preview?.rebuild_hint?.message ?? null) : null;
}

/** "12 COT, 40 compressed, 18 verbatim (from turn 31 of 100)" */
export function historyTurns(history: HistoryReport | null | undefined): string {
  if (!history) return '';
  const counts = [
    [history.cot.turns, 'COT'],
    [history.compressed.turns, 'compressed'],
    [history.verbatim.turns, 'verbatim'],
  ] as const;
  const sent = counts.filter(([turns]) => turns > 0).map(([turns, form]) => `${formatCount(turns)} ${form}`);
  if (sent.length === 0) return '';
  return `${sent.join(', ')} (from turn ${formatCount(history.first_turn)} of ${formatCount(history.last_turn)})`;
}

function cotHelp(without: number): string {
  if (without === 0) return PROMPT_PARTS.summary.help ?? '';
  const turns = without === 1 ? '1 turn had no usable COT and was' : `${formatCount(without)} turns had no usable COT and were`;
  return `${PROMPT_PARTS.summary.help} Of them, ${turns} sent compressed or verbatim.`;
}

/** What fills the context, from the server's report of the built prompt. */
export function contextUsage(preview: PromptContextResponse | null): ContextUsage | null {
  const budget = preview?.budget;
  const used = preview?.token_estimate;
  if (!budget || typeof used !== 'number' || !(budget.mcw > 0)) return null;
  const size = budget.mcw;
  let left = used;
  const take = (value: number | undefined): number => {
    const part = Math.min(Math.max(value ?? 0, 0), left);
    left -= part;
    return part;
  };
  const instructions = take(budget.hard.instructions);
  const lore = take(budget.hard.lore);
  const history = budget.history;
  const cot = take(history?.cot.tokens);
  const older = take(history?.compressed.tokens);
  const unused = Math.max(0, size - used);
  const hints = (budget.hints ?? []).map((hint) => hint.message);
  const without = history?.without_cot ?? 0;
  const part = (key: PromptPart, value: number): ContextPart => {
    const { label, help } = PROMPT_PARTS[key];
    return { key, label, value, ...(help ? { help } : {}) };
  };
  return {
    used,
    size,
    parts: [
      part('instructions', instructions),
      part('lore', lore),
      // A chat whose old replies all lack a COT shows the row, to be noticed.
      ...(cot > 0 || without > 0 ? [{ ...part('summary', cot), help: cotHelp(without) }] : []),
      ...(older > 0 ? [part('older', older)] : []),
      part('turns', left),
      part('free', unused),
    ],
    turns: historyTurns(history),
    state: budget.hard_error || used > size ? 'full' : hints.length > 0 ? 'tight' : 'ok',
    // The server names them as the cause only once the prompt is tight; half of
    // the context, its own measure for blaming them, is a lot before that too.
    heavyInstructions:
      instructions * 2 >= size || (budget.hints ?? []).some((hint) => hint.cause === 'instructions'),
    hints,
  };
}
