// Pure view-model/formatting helpers for the chat.context panel and its shared
// context/payload subcomponents. No store access (only the guarded clipboard
// helper touches a browser global) so tests can cover every rule in Node.
import type {
  Block,
  BudgetReport,
  Payload,
  PromptContextResponse,
  PromptLoreActivation,
  PromptPayloadRequestStrict,
  PromptPayloadResponse,
} from '@/contracts/wire.generated';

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
  key: 'hard' | 'used' | 'targets';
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

export function budgetSummaryRows(report: BudgetReport | null | undefined): KeyValueRow[] {
  if (!report) return [];
  const rows: KeyValueRow[] = [
    { key: 'mcw', label: 'Usable context', value: String(report.mcw) },
    { key: 'available', label: 'Still free', value: String(report.available) },
    { key: 'mode', label: 'Settings mode', value: report.mode },
    { key: 'preset', label: 'Preset', value: report.preset },
  ];
  if (typeof report.scale === 'number' && Number.isFinite(report.scale)) {
    rows.push({ key: 'scale', label: 'Scaled by', value: String(report.scale) });
  }
  if (typeof report.lore_ceiling === 'number' && Number.isFinite(report.lore_ceiling)) {
    rows.push({ key: 'lore_ceiling', label: 'Most for lore', value: String(report.lore_ceiling) });
  }
  const dropped = stringArray(report.lore_dropped);
  if (dropped.length > 0) {
    rows.push({ key: 'lore_dropped', label: 'Lore left out', value: String(dropped.length) });
  }
  if (typeof report.compression === 'string' && report.compression.length > 0) {
    const value = ['light', 'balanced', 'strong', 'custom'].includes(report.compression) ? 'on' : report.compression;
    rows.push({ key: 'compression', label: 'Compression', value });
  }
  if (typeof report.summary_on === 'boolean') {
    rows.push({ key: 'summary_on', label: 'Summary', value: report.summary_on ? 'on' : 'off' });
  }
  if (typeof report.at === 'number' && Number.isFinite(report.at)) {
    rows.push({
      key: 'at',
      label: 'Compression starts at',
      value: `${report.at} tokens`,
    });
  }
  return rows;
}

export function budgetSections(report: BudgetReport | null | undefined): BudgetSectionVM[] {
  if (!report) return [];
  return [
    {
      key: 'hard',
      label: 'Has to fit',
      rows: [
        { key: 'current_turn', label: 'Your message', value: String(report.hard.current_turn) },
        { key: 'instructions', label: 'Instructions', value: String(report.hard.instructions) },
        { key: 'lore', label: 'Lore', value: String(report.hard.lore) },
        { key: 'recent_rounds', label: 'Latest turns', value: String(report.hard.recent_rounds) },
      ],
    },
    {
      key: 'used',
      label: 'Used',
      rows: [
        { key: 'compression', label: 'Compression', value: String(report.used.compression) },
        { key: 'lore', label: 'Lore', value: String(report.used.lore) },
        { key: 'summary', label: 'Summary', value: String(report.used.summary) },
        { key: 'verbatim', label: 'Turns, word for word', value: String(report.used.verbatim) },
      ],
    },
    {
      key: 'targets',
      label: 'Shares aimed for',
      rows: [
        { key: 'compression', label: 'Compression', value: String(report.targets.compression) },
        { key: 'reserved', label: 'Free for new turns', value: String(report.targets.reserved) },
        { key: 'summary', label: 'Summary', value: String(report.targets.summary) },
        { key: 'verbatim', label: 'Turns, word for word', value: String(report.targets.verbatim) },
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
    { key: 'baked', label: 'In a fixed place', items: stringArray(activation.baked) },
    { key: 'transient', label: 'At the end', items: stringArray(activation.transient) },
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
    usage: `${used} / ${budget} tokens`,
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
  badges.push({ label: `${block.tokens} tokens`, color: 'info' });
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
    { key: 'token_estimate', label: 'Token estimate', value: `~${response.token_estimate} tokens` },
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
    value: `~${response.token_estimate} tokens`,
  });
  rows.push({ key: 'total_tokens', label: 'Total tokens', value: String(response.total_tokens) });
  rows.push({ key: 'context_size', label: 'Context size', value: String(response.context_size) });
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
  if (tokenEstimate !== null) parts.push(`~${tokenEstimate} tokens`);
  if (totalTokens !== null) parts.push(`${totalTokens} total tokens`);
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
  key: 'instructions' | 'lore' | 'older' | 'turns' | 'free';
  label: string;
  value: number;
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
  const older = take(budget.used.compression + budget.used.summary);
  const unused = Math.max(0, size - used);
  const hints = (budget.hints ?? []).map((hint) => hint.message);
  return {
    used,
    size,
    parts: [
      { key: 'instructions', label: 'Instructions and cards', value: instructions },
      { key: 'lore', label: 'Lore', value: lore },
      { key: 'older', label: 'Older turns, shortened', value: older },
      { key: 'turns', label: 'Turns, word for word', value: left },
      { key: 'free', label: 'Free', value: unused },
    ],
    state: budget.hard_error || used > size ? 'full' : hints.length > 0 ? 'tight' : 'ok',
    // The server names them as the cause only once the prompt is tight; half of
    // the context, its own measure for blaming them, is a lot before that too.
    heavyInstructions:
      instructions * 2 >= size || (budget.hints ?? []).some((hint) => hint.cause === 'instructions'),
    hints,
  };
}
