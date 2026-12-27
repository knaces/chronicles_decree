// Pure helpers for the guided generation dialog: host draft normalization and
// context projection (ONE function consumed by preview and card generation),
// catalog reachability (`next_kinds`), connection resolution, shared payload
// builder, request gating, fit/diagnostics parsing, host snapshot/stale rules,
// and Finish merges. No sync/Dexie/DOM/store imports so unit tests cover every
// rule in Node.

import type {
  Card,
  CardData,
  Character,
  GuidedCatalogResponse,
  GuidedPreviewResponse,
  GuidedScopeResponse,
  GuidedSource,
  Sheet,
  SheetData,
  CardInputStrict,
  JSONBundleStrict,
  SheetInputStrict,
} from '../contracts/wire.generated';
import type { JsonObject } from '../contracts/common';
import { cloneValue, isRecord, jsonEqual } from './helpers';
import { errorMessage } from '@/shared/errors';
import { bundledCharacterKey } from '@/shared/universe-characters';
import type { ChatStyle } from '@/shared/chat-style';
import type { EntityOwnerKind } from '@/shared/entity-kinds';
import type { UiError } from './types';

export const GUIDED_CONNECTION_ROLE = 'guided.connection_id';
export const GUIDED_PREVIEW_DEBOUNCE_MS = 300;
export const GUIDED_SCENARIO_KIND = 'scenario';
export const GUIDED_GREETING_KIND = 'greeting';
export const GUIDED_LOREBOOK_KIND = 'lorebook';
export const GUIDED_CHARACTER_KIND = 'character';
export const GUIDED_LORE_ENTRY_KIND = 'lore_entry';

/** Steps that only need the universe as reference context. */
export function isGuidedUniverseContentKind(kind: string): boolean {
  return kind === GUIDED_LOREBOOK_KIND || kind === GUIDED_CHARACTER_KIND;
}

/** Per-step dialog inputs (kinds are catalog-driven; inputs keyed by kind). */
export interface GuidedStepInput {
  kind: string;
  brief: string;
  /** Empty string resolves the Guided role default when it is a loaded chat connection. */
  connectionId: string;
  /** The edited instructions; null follows Settings. */
  templateOverride: string | null;
  /** The edited result format; null follows Settings. */
  schemaOverride: string | null;
  greetingTargetScenario: string;
  /** Place of the greeting to rewrite in its scenario; null writes a new one. */
  greetingIndex: number | null;
  /** Material for the brief, in the order it was added. */
  sources: GuidedSourceInput[];
  webSearch: boolean;
  /** Style of chat to write for; empty for none in particular. */
  style: ChatStyle | '';
}

/** A web page read by the server, or pasted text (`url` is then empty). */
export interface GuidedSourceInput {
  id: string;
  url: string;
  title: string;
  text: string;
  truncated: boolean;
}

/** A page behind a result, safe to offer as a link. */
export interface GuidedResultSource {
  url: string;
  title: string;
}

/** Pages listed on a result; anything but http and https is dropped. */
export function guidedResultSources(value: unknown): GuidedResultSource[] {
  if (!Array.isArray(value)) return [];
  const out: GuidedResultSource[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.url !== 'string') continue;
    if (!/^https?:\/\//i.test(entry.url)) continue;
    const title = typeof entry.title === 'string' ? entry.title.trim() : '';
    out.push({ url: entry.url, title: title || entry.url });
  }
  return out;
}

/** Why the provider's web search cannot be used, or null when it can. */
export function guidedWebSearchBlock(
  protocol: string | undefined,
  supported: readonly string[],
): string | null {
  if (!protocol) return 'Choose a connection first.';
  if (supported.includes(protocol)) return null;
  return 'This connection cannot search the web. OpenRouter and NanoGPT connections can.';
}

// --- Host binding and draft shapes -----------------------------------------

/** What drafts land in; a lore entry is added to the book its host names. */
export type GuidedHostKind = EntityOwnerKind | typeof GUIDED_LORE_ENTRY_KIND;

/** The lorebook a new entry goes to, as it was when guided add opened. */
export interface GuidedBook {
  /** The chat the book belongs to; null for a library book. */
  chatId: string | null;
  id: string;
  name: string;
  /** Titles of its entries. */
  entries: string[];
  /** The card of that chat. */
  universe: UniverseDraftValue | null;
}

export interface GuidedHostBinding {
  hostKind: GuidedHostKind;
  hostId: string;
  book?: GuidedBook;
}

/** What a draft is for. Its job keeps this, so a later session can still place it. */
export interface GuidedAbout {
  kind: string;
  host: GuidedHostBinding;
  /** The scenario a greeting goes to. */
  scenario: string | null;
  rewrites: GuidedRewrite | null;
  /** One part of a document run; the run shows it, not a draft of its own. */
  document?: true;
}

/** `about` as a job stores it: without the card a chat's lorebook was opened from. */
export function guidedAboutRecord(about: GuidedAbout): JsonObject {
  const { host } = about;
  return cloneValue({
    ...about,
    host: host.book ? { ...host, book: { ...host.book, universe: null } } : host,
  }) as unknown as JsonObject;
}

export function guidedAboutOf(job: { about?: unknown }): GuidedAbout | null {
  const about = job.about;
  if (!isRecord(about) || typeof about.kind !== 'string' || !isRecord(about.host)) return null;
  return about as unknown as GuidedAbout;
}

/** The first words of a result, to recognise it in a list. */
export function guidedOpeningWords(artifact: unknown): string {
  if (!isRecord(artifact)) return '';
  const text = (value: unknown) => stringValue(value).trim();
  const [greeting] = stringArrayValue(artifact.greetings);
  const entry = guidedLoreEntry(artifact);
  return (
    text(greeting) ||
    (entry ? [entry.key, text(entry.spec.description)].filter(Boolean).join(': ') : '') ||
    [text(artifact.name), text(artifact.note)].filter(Boolean).join(': ')
  );
}

/** Universe host draft value stored at `draftKey('universe', hostId)`. */
export interface UniverseDraftValue {
  name: string;
  created_by: string;
  created_date: string;
  version: string;
  tags: string[];
  data: CardData;
}

/** Character host draft value stored at `draftKey('character', hostId)`. */
export interface CharacterDraftValue {
  name: string;
  persona: boolean;
  created_by: string;
  created_date: string;
  version: string;
  tags: string[];
  data: SheetData;
}

export type GuidedHostValue = UniverseDraftValue | CharacterDraftValue;

/** Draft key identical to `draftKey(kind, id)` for the default channel. */
export function guidedHostDraftKey(hostKind: GuidedHostKind, hostId: string): string {
  return `${hostKind}:${hostId}`;
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function stringArrayValue(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

/** Derive the draft-equivalent value from a universe Card entity. */
export function universeValueFromCard(card: Card): UniverseDraftValue {
  return {
    name: card.name,
    created_by: card.created_by,
    created_date: card.created_date,
    version: card.version,
    tags: Array.isArray(card.tags) ? [...card.tags] : [],
    data: cloneValue(card.data ?? {}),
  };
}

/** Derive the draft-equivalent value from a character Sheet entity. */
export function characterValueFromSheet(sheet: Sheet): CharacterDraftValue {
  return {
    name: sheet.name,
    persona: sheet.persona === true,
    created_by: sheet.created_by,
    created_date: sheet.created_date,
    version: sheet.version,
    tags: Array.isArray(sheet.tags) ? [...sheet.tags] : [],
    data: cloneValue(sheet.data ?? { description: { description: '' }, notes: { description: '' } }),
  };
}

/**
 * Structurally normalize a host draft/entity value for the bound host kind.
 * Handles both draft shapes; returns null when the value does not carry the
 * host data object.
 */
export function normalizeGuidedHostValue(
  hostKind: GuidedHostKind,
  value: unknown,
): GuidedHostValue | null {
  if (!isRecord(value) || !isRecord(value.data)) return null;
  if (hostKind === 'universe') {
    return {
      name: stringValue(value.name),
      created_by: stringValue(value.created_by),
      created_date: stringValue(value.created_date),
      version: stringValue(value.version),
      tags: stringArrayValue(value.tags),
      data: value.data as CardData,
    };
  }
  return {
    name: stringValue(value.name),
    persona: value.persona === true,
    created_by: stringValue(value.created_by),
    created_date: stringValue(value.created_date),
    version: stringValue(value.version),
    tags: stringArrayValue(value.tags),
    data: value.data as SheetData,
  };
}

export interface GuidedHostDraftLike {
  value: unknown;
  revision: number;
  expectedRevision: number;
}

export interface GuidedHostEntityLike {
  value: unknown;
  revision?: number | null;
}

export interface GuidedHostState {
  value: GuidedHostValue | null;
  revision: number | null;
  expectedRevision: number | null;
  hasDraft: boolean;
  draftKey: string;
}

/**
 * Resolve the effective host state for Finish: the open draft value wins; when
 * no draft exists (or the draft value is structurally unusable) the derived
 * collection entity supplies the base. `hasDraft` reports whether a real draft
 * exists (Finish never creates a synthetic draft).
 */
/** Host ids of records that do not exist yet: finishing creates them. */
const GUIDED_NEW_PREFIX = 'new:';

export function guidedNewHostId(kind: string): string {
  return `${GUIDED_NEW_PREFIX}${kind}`;
}

export function isGuidedNewHost(host: GuidedHostBinding | null | undefined): boolean {
  return host?.hostId.startsWith(GUIDED_NEW_PREFIX) === true;
}

/** What a record starts from when guided add creates it. */
export function blankGuidedHostValue(hostKind: GuidedHostKind): GuidedHostValue {
  const identity = { name: '', created_by: '', created_date: '', version: '', tags: [] };
  if (hostKind === 'universe') return { ...identity, data: {} };
  return {
    ...identity,
    persona: false,
    data: { description: { description: '' }, notes: { description: '' } },
  };
}

/** Universe draft value -> create body; blank identity fields stay out. */
export function guidedUniverseInput(value: UniverseDraftValue): CardInputStrict {
  const body: CardInputStrict = {
    name: value.name.trim(),
    tags: [...value.tags],
    data: cloneValue(value.data) as unknown as CardInputStrict['data'],
  };
  if (value.created_by) body.created_by = value.created_by;
  if (value.version) body.version = value.version;
  return body;
}

export function resolveGuidedHostState(
  binding: GuidedHostBinding,
  draft: GuidedHostDraftLike | null | undefined,
  entity: GuidedHostEntityLike | null | undefined,
): GuidedHostState {
  const draftValue = draft ? normalizeGuidedHostValue(binding.hostKind, draft.value) : null;
  const entityValue = entity ? normalizeGuidedHostValue(binding.hostKind, entity.value) : null;
  const value = draftValue ?? entityValue;
  return {
    value,
    revision: draft ? draft.revision : (entity?.revision ?? null),
    expectedRevision: draft ? draft.expectedRevision : null,
    hasDraft: draft !== null && draft !== undefined,
    draftKey: guidedHostDraftKey(binding.hostKind, binding.hostId),
  };
}

export interface GuidedHostSnapshot {
  hostKind: GuidedHostKind;
  hostId: string;
  draftKey: string;
  value: GuidedHostValue | null;
  revision: number | null;
  expectedRevision: number | null;
}

/** Capture the host value/revision baseline at dialog open/bind. */
export function snapshotGuidedHost(
  binding: GuidedHostBinding,
  state: GuidedHostState,
): GuidedHostSnapshot {
  return {
    hostKind: binding.hostKind,
    hostId: binding.hostId,
    draftKey: guidedHostDraftKey(binding.hostKind, binding.hostId),
    value: state.value ? cloneValue(state.value) : null,
    revision: state.revision,
    expectedRevision: state.expectedRevision,
  };
}

/**
 * Stale-host semantics: the host draft value, server revision, or expected
 * revision changed since the snapshot (or the host disappeared). Opening the
 * dialog again recaptures the snapshot unless accepted results for the same
 * host are still pending, so stale results cannot merge onto a changed host.
 */
export function isGuidedHostStale(
  snapshot: GuidedHostSnapshot,
  current: GuidedHostState | null | undefined,
): boolean {
  if (!current || current.value === null) return true;
  if (!jsonEqual(current.value, snapshot.value)) return true;
  if ((current.revision ?? null) !== (snapshot.revision ?? null)) return true;
  if ((current.expectedRevision ?? null) !== (snapshot.expectedRevision ?? null)) return true;
  return false;
}

// --- Host context projection (single consumer) ------------------------------

export interface GuidedContextStepInput {
  kind: string;
  path: readonly string[];
  hostId?: string;
  targetScenario?: string | null;
  greetingIndex?: number | null;
}

/** The openings of a scenario; none when it is not on the card. */
function greetingsOf(host: UniverseDraftValue, scenario: string): string[] {
  const data = isRecord(host.data) ? (host.data as Record<string, unknown>) : {};
  const target = scenario.trim();
  const found = scenarioList(data.scenarios).find(
    (entry) => stringValue(entry.name).trim() === target,
  );
  return target ? stringArrayValue(found?.greetings) : [];
}

/** The greeting a draft replaces, with the text it was written from. */
export interface GuidedRewrite {
  index: number;
  text: string;
}

/** The greeting a rewrite starts from; null when it is gone or none is rewritten. */
export function guidedGreetingText(
  hostKind: GuidedHostKind | null | undefined,
  value: GuidedHostValue | null | undefined,
  scenario: string,
  index: number | null,
): string | null {
  if (hostKind !== 'universe' || !value || index === null) return null;
  return greetingsOf(value as UniverseDraftValue, scenario)[index] ?? null;
}

/** The names in a list of named card sections. */
function sectionNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const names: string[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    if (typeof entry.name === 'string' && entry.name.trim().length > 0) {
      names.push(entry.name.trim());
    }
  }
  return names;
}

function textSummaries(value: unknown, field: string): Array<{ name: string; text: string }> {
  return scenarioList(value).map((entry) => ({
    name: stringValue(entry.name),
    text: stringValue(entry[field]),
  }));
}

const SCENARIO_GIST_CHARS = 200;

/** What a scenario is about, in a line: its note, or how its text begins. */
function scenarioGist(entry: Record<string, unknown>): { name: string; note: string } {
  return {
    name: stringValue(entry.name).trim(),
    note:
      stringValue(entry.note).trim() ||
      stringValue(entry.instruction).trim().slice(0, SCENARIO_GIST_CHARS),
  };
}

function entryContent(value: unknown): string {
  if (!isRecord(value)) return '';
  return typeof value.description === 'string' ? value.description : '';
}

function entryKeys(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const keys: string[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    if (typeof entry.key === 'string' && entry.key.trim().length > 0) {
      keys.push(entry.key.trim());
    }
  }
  return keys;
}

/**
 * Build the deterministic host-context JSON string used identically by preview
 * and card generation. Format (fixed key order):
 * `{host_kind, host:{id,kind,name, ...kind fields},
 * step:{kind,path,target_scenario}}`. Tags, creator and version stay out: the
 * editors say that the AI never gets them.
 * Universe hosts carry note/example/scenario names+notes/instruction names/
 * post-instruction names/character names; every step below the universe itself also
 * needs what the world says, so it carries instruction and character text plus the
 * lore entry names already there. A chat plays one scenario at a time, so the text
 * of the others is left out where it has no use: a new scenario gets their names
 * and notes, a greeting only its own scenario in full with the openings it already
 * has (a rewrite gets the one it rewrites as `step.rewrite_greeting` instead).
 * Lore and characters serve every scenario and get all of them; character hosts carry persona/description
 * content/notes content/appearance/personality/example/entry keys. Empty string when no
 * host value is available (store blocks generation with `context`).
 */
export function buildGuidedHostContext(
  hostKind: GuidedHostKind,
  hostValue: GuidedHostValue | null | undefined,
  step: GuidedContextStepInput,
): string {
  if (!hostValue || !isRecord(hostValue)) return '';
  const data = isRecord(hostValue.data) ? (hostValue.data as Record<string, unknown>) : {};
  const index = step.greetingIndex ?? null;
  const rewritten = guidedGreetingText(hostKind, hostValue, step.targetScenario ?? '', index);
  const host: Record<string, unknown> = {
    id: step.hostId ?? stringValue((hostValue as unknown as Record<string, unknown>).id),
    kind: hostKind,
    name: stringValue(hostValue.name).trim(),
  };
  if (hostKind === 'universe') {
    host.note = stringValue(data.note);
    host.example = stringValue(data.example);
    host.scenarios = scenarioList(data.scenarios).map(scenarioGist);
    host.instructions = sectionNames(data.instructions);
    host.post_instructions = sectionNames(data.post_instructions);
    host.characters = sectionNames(data.characters);
    if (step.kind !== 'universe') {
      host.instructions = textSummaries(data.instructions, 'instructions');
      host.post_instructions = textSummaries(data.post_instructions, 'instructions');
      const greeting = step.kind === GUIDED_GREETING_KIND;
      host.scenarios = scenarioList(data.scenarios).map((entry) => {
        const target =
          greeting && stringValue(entry.name).trim() === (step.targetScenario ?? '').trim();
        if (step.kind === GUIDED_SCENARIO_KIND || (greeting && !target)) return scenarioGist(entry);
        return {
          name: stringValue(entry.name),
          note: stringValue(entry.note),
          instruction: stringValue(entry.instruction),
          // An opening is written not to repeat the ones its scenario has.
          ...(target
            ? {
                greetings: stringArrayValue(entry.greetings).filter(
                  (_, at) => rewritten === null || at !== index,
                ),
              }
            : {}),
        };
      });
      host.characters = scenarioList(data.characters).map((entry) => ({
        name: stringValue(entry.name),
        description: isRecord(entry.data) ? entryContent(entry.data.description) : '',
      }));
      host.lorebook = entryKeys(data.lorebook);
    }
  } else {
    host.persona = hostValue.persona === true;
    host.description = entryContent(data.description);
    host.notes = entryContent(data.notes);
    host.appearance = stringValue(data.appearance);
    host.personality = stringValue(data.personality);
    host.example = stringValue(data.example);
    host.entries = entryKeys(data.entries);
  }
  return JSON.stringify({
    host_kind: hostKind,
    host,
    step: {
      kind: step.kind,
      path: [...step.path],
      target_scenario: step.targetScenario ?? '',
      ...(rewritten === null ? {} : { rewrite_greeting: rewritten }),
    },
  });
}

/** Host context of a new lore entry: its book, and the card of the book's chat. */
export function buildGuidedBookContext(book: GuidedBook): string {
  const kind = GUIDED_LORE_ENTRY_KIND;
  const card = buildGuidedHostContext('universe', book.universe, { kind, path: [kind] });
  return JSON.stringify({
    host_kind: 'lorebook',
    host: { name: book.name, entries: book.entries },
    ...(card ? { universe: (JSON.parse(card) as { host: unknown }).host } : {}),
    step: { kind, path: [kind] },
  });
}

// --- Catalog reachability and scope helpers --------------------------------

export function guidedScopes(
  catalog: GuidedCatalogResponse | null | undefined,
): GuidedScopeResponse[] {
  if (!catalog || !Array.isArray(catalog.scopes)) return [];
  return catalog.scopes;
}

export function guidedScopeForKind(
  catalog: GuidedCatalogResponse | null | undefined,
  kind: string,
): GuidedScopeResponse | null {
  if (!kind) return null;
  return guidedScopes(catalog).find((scope) => scope.kind === kind) ?? null;
}

/**
 * Start kind for a host: the catalog scope whose kind equals the host kind,
 * else the first catalog scope (unbound recovery still shows the first step).
 */
export function guidedStartKind(
  catalog: GuidedCatalogResponse | null | undefined,
  hostKind: GuidedHostKind | null,
): string {
  const scopes = guidedScopes(catalog);
  if (scopes.length === 0) return '';
  if (hostKind) {
    const match = scopes.find((scope) => scope.kind === hostKind);
    if (match) return match.kind;
  }
  return scopes[0]?.kind ?? '';
}

/** Direct next kinds declared by the catalog scope, filtered to catalog kinds. */
export function guidedNextKinds(
  catalog: GuidedCatalogResponse | null | undefined,
  kind: string,
): string[] {
  const scope = guidedScopeForKind(catalog, kind);
  if (!scope || !Array.isArray(scope.next_kinds)) return [];
  const available = new Set(guidedScopes(catalog).map((item) => item.kind));
  return scope.next_kinds.filter((next) => available.has(next));
}

/**
 * Kinds reachable from the entry kind (else the host start kind) by following catalog `next_kinds`
 * (never a hardcoded chain). Used for kind applicability and stepper labels.
 */
export function guidedReachableKinds(
  catalog: GuidedCatalogResponse | null | undefined,
  hostKind: GuidedHostKind | null,
  entry = '',
): string[] {
  const start = guidedScopeForKind(catalog, entry)?.kind ?? guidedStartKind(catalog, hostKind);
  if (!start) return [];
  const order: string[] = [];
  const seen = new Set<string>();
  const visit = (kind: string): void => {
    if (seen.has(kind)) return;
    seen.add(kind);
    order.push(kind);
    for (const next of guidedNextKinds(catalog, kind)) visit(next);
  };
  visit(start);
  return order;
}

export function guidedKindAppliesToHost(
  catalog: GuidedCatalogResponse | null | undefined,
  hostKind: GuidedHostKind | null,
  kind: string,
): boolean {
  if (!kind) return false;
  return guidedReachableKinds(catalog, hostKind).includes(kind);
}

export function guidedScopeLabel(
  catalog: GuidedCatalogResponse | null | undefined,
  kind: string,
): string {
  const scope = guidedScopeForKind(catalog, kind);
  if (scope && typeof scope.label === 'string' && scope.label.length > 0) return scope.label;
  return kind || 'Guided';
}

// --- Connection resolution --------------------------------------------------

export interface GuidedConnectionLike {
  id: string;
  name?: string | null;
  model?: string | null;
  type?: string | null;
}

export interface GuidedConnectionOption {
  label: string;
  value: string;
}

export function guidedConnectionOptions(
  connections: readonly GuidedConnectionLike[],
): GuidedConnectionOption[] {
  return connections
    .filter((connection) => connection.type === undefined || connection.type === 'chat')
    .map((connection) => {
      const name = typeof connection.name === 'string' && connection.name.length > 0
        ? connection.name
        : connection.id;
      const model = typeof connection.model === 'string' && connection.model.length > 0
        ? connection.model
        : '';
      return { label: model ? `${name} (${model})` : name, value: connection.id };
    });
}

/** Visible connection warning: no chat connection, or several and no default. */
export function guidedConnectionWarning(
  settingsLoaded: boolean,
  connections: readonly GuidedConnectionLike[],
  resolvedDefaultId: string,
): string | null {
  if (!settingsLoaded) return null;
  if (connections.length === 0) {
    return 'No chat connection is configured. Add a chat connection before generating.';
  }
  if (!resolvedDefaultId) {
    return 'Choose the connection that writes this. Settings > Connections > Defaults saves the choice.';
  }
  return null;
}

// --- Request payload builder (shared by preview and generation) -------------

export interface GuidedRequestPayload {
  kind: string;
  brief: string;
  template?: string;
  schema?: string;
  connection_id?: string;
  context?: string;
  sources?: GuidedSource[];
  web_search?: boolean;
  style?: string;
  /** PDF pages sent as they are. */
  files?: { name: string; data: string }[];
}

export interface GuidedPayloadInput {
  kind: string;
  brief: string;
  connectionId: string;
  templateOverride: string | null;
  schemaOverride: string | null;
  context: string;
  sources?: readonly GuidedSourceInput[];
  webSearch?: boolean;
  style?: string;
}

/**
 * Build the strict request payload shared by preview and card generation.
 * Optional keys are omitted when unset; template/schema overrides are omitted
 * when blank; brief is trimmed. Fixed key order keeps frozen bodies stable.
 */
export function buildGuidedPayload(input: GuidedPayloadInput): GuidedRequestPayload {
  const payload: GuidedRequestPayload = {
    kind: input.kind,
    brief: input.brief.trim(),
  };
  if (input.templateOverride?.trim()) payload.template = input.templateOverride;
  if (input.schemaOverride?.trim()) payload.schema = input.schemaOverride;
  if (input.connectionId.length > 0) payload.connection_id = input.connectionId;
  if (input.context.length > 0) payload.context = input.context;
  const sources = (input.sources ?? []).filter((source) => source.text.trim().length > 0);
  if (sources.length > 0) {
    payload.sources = sources.map((source) => ({
      ...(source.url ? { url: source.url } : {}),
      ...(source.title.trim() ? { title: source.title.trim() } : {}),
      text: source.text,
    }));
  }
  if (input.webSearch) payload.web_search = true;
  if (input.style) payload.style = input.style;
  return payload;
}

/** What is wrong with edited instructions; null for good or unedited ones. */
export function validateTemplateOverrideText(text: string | null): string | null {
  if (text === null) return null;
  if (text.trim().length === 0) return 'The instructions are empty. Write some, or press Reset.';
  if (text.match(/\{\{\s*BRIEF\s*\}\}/g)?.length !== 1) {
    return 'The instructions need {{BRIEF}} exactly once: your description goes there.';
  }
  return null;
}

/** What is wrong with an edited result format; null for a good or unedited one. */
export function validateSchemaOverrideText(text: string | null): string | null {
  if (text === null) return null;
  const trimmed = text.trim();
  if (trimmed.length === 0) return 'The result format is empty. Write one, or press Reset.';
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    const message = errorMessage(err);
    return `The result format must be valid JSON: ${message}`;
  }
  if (!isRecord(parsed)) return 'The result format must be a JSON object.';
  return null;
}

/** Parse editable artifact draft JSON; errors are inline UX validation only. */
export function parseGuidedArtifactDraft(text: string): {
  value: Record<string, unknown> | null;
  error: string | null;
} {
  if (text.trim().length === 0) {
    return { value: null, error: 'Result JSON is empty.' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    const message = errorMessage(err);
    return { value: null, error: `Invalid JSON: ${message}` };
  }
  if (!isRecord(parsed)) {
    return { value: null, error: 'Result must be a JSON object.' };
  }
  return { value: parsed, error: null };
}

// --- Diagnostics / fit parsing ---------------------------------------------

export type GuidedInvalidReason = 'malformed' | 'truncated' | 'validation_failed';

export interface GuidedFieldError {
  path: string;
  message: string;
}

export interface GuidedInvalidDetails {
  kind: string;
  reason: GuidedInvalidReason;
  message: string;
  raw_tail: string;
  finish_reason: string;
  response_id: string;
  truncated: boolean;
  truncation_cause?: string;
  validation_errors?: GuidedFieldError[];
}

const INVALID_REASONS: ReadonlySet<string> = new Set([
  'malformed',
  'truncated',
  'validation_failed',
]);

/**
 * Parse the `guided_invalid` details object (stream terminal error or outbox
 * error details). Returns null for non-diagnostic payloads.
 */
export function parseGuidedInvalidDetails(value: unknown): GuidedInvalidDetails | null {
  if (!isRecord(value)) return null;
  const reasonRaw = typeof value.reason === 'string' ? value.reason : '';
  const looksDiagnostic =
    INVALID_REASONS.has(reasonRaw) ||
    typeof value.raw_tail === 'string' ||
    typeof value.response_id === 'string' ||
    Array.isArray(value.validation_errors);
  if (!looksDiagnostic) return null;
  const reason: GuidedInvalidReason = INVALID_REASONS.has(reasonRaw)
    ? (reasonRaw as GuidedInvalidReason)
    : 'malformed';
  const validationErrors: GuidedFieldError[] = [];
  if (Array.isArray(value.validation_errors)) {
    for (const item of value.validation_errors) {
      if (!isRecord(item)) continue;
      validationErrors.push({
        path: typeof item.path === 'string' ? item.path : '',
        message: typeof item.message === 'string' ? item.message : '',
      });
    }
  }
  const details: GuidedInvalidDetails = {
    kind: typeof value.kind === 'string' ? value.kind : '',
    reason,
    message: typeof value.message === 'string' ? value.message : '',
    raw_tail: typeof value.raw_tail === 'string' ? value.raw_tail : '',
    finish_reason: typeof value.finish_reason === 'string' ? value.finish_reason : '',
    response_id: typeof value.response_id === 'string' ? value.response_id : '',
    truncated: value.truncated === true,
  };
  if (typeof value.truncation_cause === 'string' && value.truncation_cause.length > 0) {
    details.truncation_cause = value.truncation_cause;
  }
  if (validationErrors.length > 0) details.validation_errors = validationErrors;
  return details;
}

export interface GuidedFitError {
  message: string;
  prompt_tokens: number;
  output_cap: number;
  context_size: number;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Extract fit overflow details from a preview 400 error. The server envelope
 * carries `prompt_tokens`, `output_cap`, `context_size` at the top level (which
 * the transport surfaces as `UiError.details`); nested `details` wrappers are
 * also tolerated.
 */
export function parseGuidedFitError(error: UiError | null | undefined): GuidedFitError | null {
  if (!error || error.code !== 'validation') return null;
  const direct = isRecord(error.details) ? error.details : null;
  const nested =
    direct && isRecord(direct.details) ? (direct.details as Record<string, unknown>) : null;
  for (const candidate of [direct, nested]) {
    if (!candidate) continue;
    const promptTokens = finiteNumber(candidate.prompt_tokens);
    const outputCap = finiteNumber(candidate.output_cap);
    const contextSize = finiteNumber(candidate.context_size);
    if (promptTokens !== null && outputCap !== null && contextSize !== null) {
      return {
        message: error.message,
        prompt_tokens: promptTokens,
        output_cap: outputCap,
        context_size: contextSize,
      };
    }
  }
  return null;
}

export function guidedInvalidReasonLabel(reason: GuidedInvalidReason): string {
  if (reason === 'truncated') return 'Output truncated';
  if (reason === 'validation_failed') return 'Schema validation failed';
  return 'Malformed output';
}

const TRUNCATION_CAUSES: Record<string, string> = {
  output_cap: 'Output cap reached',
  unbalanced: 'Unbalanced JSON braces',
  unbalanced_fence: 'Unbalanced code fence',
  malformed: 'Malformed JSON',
  empty: 'Empty response',
  not_object: 'Response was not a JSON object',
};

export function guidedTruncationCauseLabel(cause: string): string {
  return TRUNCATION_CAUSES[cause] ?? cause;
}

export function guidedShortenHint(details: GuidedInvalidDetails): string {
  if (details.truncation_cause === 'output_cap') {
    return 'The output hit the connection output cap. Shorten the brief, request less detail, or raise the connection max_tokens cap, then retry.';
  }
  if (details.reason === 'truncated' || details.truncated) {
    return 'The model stopped before finishing the JSON. Shorten the brief or request a more concise result, then retry.';
  }
  if (details.reason === 'validation_failed') {
    return 'The JSON parsed but failed schema validation. Refine the brief to match the schema more closely, or edit the schema override, then retry.';
  }
  return 'Shorten the brief or add stricter format guidance, then retry.';
}

// --- Request state labels ---------------------------------------------------

export type GuidedRequestState = 'queued' | 'running' | 'done' | 'error' | 'cancelled';

export function guidedRequestStateLabel(state: GuidedRequestState): string {
  switch (state) {
    case 'queued':
      return 'Queued';
    case 'running':
      return 'Running';
    case 'done':
      return 'Completed';
    case 'error':
      return 'Failed';
    case 'cancelled':
      return 'Cancelled';
    default:
      return state;
  }
}

export function guidedRequestStateColor(
  state: GuidedRequestState,
): 'neutral' | 'info' | 'success' | 'error' {
  switch (state) {
    case 'running':
      return 'info';
    case 'done':
      return 'success';
    case 'error':
      return 'error';
    default:
      return 'neutral';
  }
}

/** Retry countdown label from a retry deadline and injected clock (seconds). */
export function guidedRetryCountdownLabel(retryAtMs: number | null, nowMs: number): string | null {
  if (retryAtMs === null || !Number.isFinite(retryAtMs)) return null;
  const remaining = Math.ceil((retryAtMs - nowMs) / 1000);
  if (remaining > 0) return `Retry in ${remaining}s`;
  return 'Retrying...';
}

// --- Block reasons (visible disabled reasons; never silently disable) --------

export interface GuidedBlockReason {
  code: string;
  message: string;
}

export type GuidedGenerateBlockCode =
  | 'kind'
  | 'connection'
  | 'brief'
  | 'schema'
  | 'context'
  | 'target'
  | 'fit'
  | 'scenario'
  | 'live';

export interface GuidedGenerateGateInput {
  catalogLoaded: boolean;
  catalogLoading: boolean;
  catalogError: UiError | null;
  kind: string;
  kindAvailable: boolean;
  hasBoundHost: boolean;
  hostKind: GuidedHostKind | null;
  hasHostValue: boolean;
  hasContext: boolean;
  isGreetingStep: boolean;
  connectionId: string;
  connectionCount: number;
  brief: string;
  templateError: string | null;
  schemaError: string | null;
  greetingTarget: string;
  greetingScenarioOptions: readonly string[];
  fitBlockMessage: string | null;
  scenarioBlockMessage: string | null;
  liveCard: boolean;
}

/**
 * Generate disabled reason in explicit order:
 * kind -> connection -> brief -> schema -> context -> target -> fit -> scenario -> live.
 */
export function computeGuidedGenerateBlockReason(
  input: GuidedGenerateGateInput,
): GuidedBlockReason | null {
  if (input.catalogError) {
    return { code: 'kind', message: 'Guided catalog unavailable. Retry loading the catalog.' };
  }
  if (!input.catalogLoaded) {
    return {
      code: 'kind',
      message: input.catalogLoading ? 'Loading...' : 'Guided add is not loaded.',
    };
  }
  if (!input.kind || !input.kindAvailable) {
    return { code: 'kind', message: 'Select an available guided step.' };
  }
  if (!input.connectionId || input.connectionCount === 0) {
    return { code: 'connection', message: 'Choose a chat connection to generate.' };
  }
  if (input.brief.trim().length === 0) {
    return { code: 'brief', message: 'Describe what you want first.' };
  }
  if (input.templateError) {
    return { code: 'template', message: input.templateError };
  }
  if (input.schemaError) {
    return { code: 'schema', message: input.schemaError };
  }
  if (!input.hasBoundHost) {
    return {
      code: 'context',
      message: 'Open guided add from the record this belongs to.',
    };
  }
  if (!input.hasHostValue || !input.hasContext) {
    return { code: 'context', message: 'The record is still loading.' };
  }
  if (input.isGreetingStep) {
    if (input.hostKind !== 'universe') {
      return {
        code: 'target',
        message: 'Greeting results require a universe host with an existing scenario.',
      };
    }
    if (input.greetingScenarioOptions.length === 0) {
      return {
        code: 'target',
        message: 'Add a scenario first: a greeting belongs to one.',
      };
    }
    if (!input.greetingTarget) {
      return { code: 'target', message: 'Choose the scenario the greeting belongs to.' };
    }
    if (!input.greetingScenarioOptions.includes(input.greetingTarget)) {
      return { code: 'target', message: 'Choose a scenario of this card.' };
    }
  }
  if (input.fitBlockMessage) {
    return { code: 'fit', message: input.fitBlockMessage };
  }
  if (input.scenarioBlockMessage) {
    return { code: 'scenario', message: input.scenarioBlockMessage };
  }
  if (input.liveCard) {
    return {
      code: 'live',
      message: 'A draft is being written. Stop it or wait for it to finish.',
    };
  }
  return null;
}

export interface GuidedAcceptGateContext {
  hasBoundHost: boolean;
  hostMatches: boolean;
}

export function computeGuidedAcceptBlockReason(
  request: {
    state: GuidedRequestState;
    host: GuidedHostBinding | null;
    draftError: string | null;
  },
  ctx: GuidedAcceptGateContext,
): GuidedBlockReason | null {
  if (!ctx.hasBoundHost || !request.host) {
    return {
      code: 'unbound',
      message: 'The record this draft belongs to is not open, so it can only be read.',
    };
  }
  if (!ctx.hostMatches) {
    return { code: 'other_host', message: 'This draft belongs to another record.' };
  }
  if (request.state !== 'done') {
    return { code: 'not_done', message: 'Only a finished draft can be kept.' };
  }
  if (request.draftError) {
    return { code: 'invalid_json', message: request.draftError };
  }
  return null;
}

export function computeGuidedRetryBlockReason(
  request: { state: GuidedRequestState; frozenBody: unknown },
  hasLiveCard: boolean,
): GuidedBlockReason | null {
  if (request.state !== 'error' && request.state !== 'cancelled') {
    return {
      code: 'state',
      message: 'Retry is only available for failed or cancelled requests.',
    };
  }
  if (!request.frozenBody) {
    return {
      code: 'no_body',
      message: 'The original request is no longer known here, so it cannot be repeated.',
    };
  }
  if (hasLiveCard) {
    return {
      code: 'live',
      message: 'A draft is being written. Stop it or wait for it to finish.',
    };
  }
  return null;
}

export interface GuidedFinishGateInput {
  hasBoundHost: boolean;
  /** A draft for this record is still being written. */
  writing?: boolean;
  acceptedCount: number;
  hasHostDraft: boolean;
  hostValueAvailable: boolean;
  staleHost: boolean;
  mergeIssues: readonly GuidedMergeIssue[];
}

/** Finish disabled reason: host -> accepted -> draft -> value -> stale -> merge issues. */
export function computeGuidedFinishBlockReason(
  input: GuidedFinishGateInput,
): GuidedBlockReason | null {
  if (!input.hasBoundHost) {
    return {
      code: 'no_host',
      message:
        'The record these drafts belong to is not open, so they can only be read.',
    };
  }
  if (input.writing) {
    return { code: 'writing', message: 'Wait for the draft being written, or stop it.' };
  }
  if (input.acceptedCount === 0) {
    return { code: 'no_accepted', message: 'Generate a result first.' };
  }
  if (!input.hasHostDraft) {
    return {
      code: 'no_draft',
      message: 'Open the record in its editor before finishing.',
    };
  }
  if (!input.hostValueAvailable) {
    return { code: 'host_unavailable', message: 'The record is still loading.' };
  }
  if (input.staleHost) {
    return {
      code: 'stale_host',
      message:
        'The record was edited after guided add opened. Discard the kept drafts and open guided add again.',
    };
  }
  if (input.mergeIssues.length > 0) {
    return { code: 'merge_invalid', message: input.mergeIssues[0]!.message };
  }
  return null;
}

// --- Accepted artifacts, validation, and merges -----------------------------

export interface GuidedAcceptedArtifact {
  requestId: string;
  kind: string;
  host: GuidedHostBinding;
  stepIndex: number;
  targetScenario: string | null;
  rewrites?: GuidedRewrite | null;
  artifact: Record<string, unknown>;
  draftJson: string;
}

export interface GuidedMergeIssue {
  requestId: string;
  kind: string;
  message: string;
}

function scenarioList(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is Record<string, unknown> => isRecord(entry));
}

function draftSectionNames(host: UniverseDraftValue): Set<string> {
  const names = new Set<string>();
  const data = isRecord(host.data) ? (host.data as Record<string, unknown>) : {};
  for (const key of ['instructions', 'post_instructions', 'scenarios']) {
    const list = Array.isArray(data[key]) ? (data[key] as unknown[]) : [];
    for (const entry of list) {
      if (!isRecord(entry)) continue;
      if (typeof entry.name === 'string' && entry.name.trim().length > 0) {
        names.add(entry.name.trim());
      }
    }
  }
  return names;
}

function draftScenarioNames(host: UniverseDraftValue): Set<string> {
  const names = new Set<string>();
  const data = isRecord(host.data) ? (host.data as Record<string, unknown>) : {};
  for (const entry of scenarioList(data.scenarios)) {
    if (typeof entry.name === 'string' && entry.name.trim().length > 0) {
      names.add(entry.name.trim());
    }
  }
  return names;
}

function guidedCharacterIssue(artifact: Record<string, unknown>): string | null {
  if (stringValue(artifact.name).trim().length === 0) return 'Character result needs a non-empty name.';
  const description = isRecord(artifact.description) ? artifact.description.content : '';
  if (stringValue(description).trim().length === 0) return 'Character result needs a description.';
  return null;
}

export interface GuidedLoreEntry {
  key: string;
  spec: Record<string, unknown>;
}

/** The usable entries of a lorebook result: a title and a spec object. */
export function guidedLoreEntries(artifact: Record<string, unknown>): GuidedLoreEntry[] {
  return scenarioList(artifact.entries).flatMap((entry) => guidedLoreEntry(entry) ?? []);
}

/** One entry with a title and a spec object, else null. */
export function guidedLoreEntry(artifact: Record<string, unknown>): GuidedLoreEntry | null {
  const key = stringValue(artifact.key).trim();
  return key && isRecord(artifact.spec) ? { key, spec: artifact.spec } : null;
}

/** `name`, else `name 2`, `name 3`...; compared without case like the server. */
export function freeName(name: string, taken: Set<string>): string {
  let candidate = name;
  for (let n = 2; taken.has(candidate.toLowerCase()); n += 1) candidate = `${name} ${n}`;
  taken.add(candidate.toLowerCase());
  return candidate;
}

/**
 * Validate accepted artifacts against the current host draft (server rule:
 * scenario names are trimmed and compared case-sensitively against all card
 * section names). Returns per-artifact issues that disable Finish.
 */
export function computeGuidedMergeIssues(
  hostKind: GuidedHostKind,
  hostValue: GuidedHostValue | null | undefined,
  accepted: readonly GuidedAcceptedArtifact[],
): GuidedMergeIssue[] {
  const issues: GuidedMergeIssue[] = [];
  if (accepted.length === 0) return issues;
  if (!hostValue) {
    return [
      {
        requestId: accepted[0]!.requestId,
        kind: accepted[0]!.kind,
        message: 'The record is still loading.',
      },
    ];
  }
  if (hostKind === 'universe') {
    const universe = hostValue as UniverseDraftValue;
    const sectionNames = draftSectionNames(universe);
    const scenarioNames = new Set<string>();
    for (const item of accepted) {
      if (item.kind === 'universe') {
        const name = typeof item.artifact.name === 'string' ? item.artifact.name.trim() : '';
        if (name.length === 0) {
          issues.push({
            requestId: item.requestId,
            kind: item.kind,
            message: 'Universe result needs a non-empty name.',
          });
        }
      } else if (item.kind === 'scenario') {
        const name = typeof item.artifact.name === 'string' ? item.artifact.name.trim() : '';
        if (name.length === 0) {
          issues.push({
            requestId: item.requestId,
            kind: item.kind,
            message: 'Scenario result needs a non-empty name.',
          });
        } else if (sectionNames.has(name)) {
          issues.push({
            requestId: item.requestId,
            kind: item.kind,
            message: `Scenario name "${name}" already exists on this card.`,
          });
        } else if (scenarioNames.has(name)) {
          issues.push({
            requestId: item.requestId,
            kind: item.kind,
            message: `Scenario name "${name}" is duplicated by another accepted scenario.`,
          });
        } else {
          scenarioNames.add(name);
        }
      } else if (item.kind === GUIDED_GREETING_KIND) {
        const target = (item.targetScenario ?? '').trim();
        if (!target || !(draftScenarioNames(universe).has(target) || scenarioNames.has(target))) {
          issues.push({
            requestId: item.requestId,
            kind: item.kind,
            message: target
              ? `The scenario "${target}" is not on this card.`
              : 'Choose the scenario the greeting belongs to.',
          });
          continue;
        }
        const greetings = item.artifact.greetings;
        const valid =
          Array.isArray(greetings) &&
          greetings.length > 0 &&
          greetings.every(
            (entry) => typeof entry === 'string' && entry.trim().length > 0,
          );
        if (!valid) {
          issues.push({
            requestId: item.requestId,
            kind: item.kind,
            message: 'Greeting result must contain at least one non-empty greeting.',
          });
        } else if (item.rewrites) {
          const message =
            greetings.length > 1
              ? 'A rewrite replaces one greeting, but this draft holds several. Remove the others under Edit as JSON.'
              : guidedGreetingText(hostKind, universe, target, item.rewrites.index) !==
                  item.rewrites.text
                ? 'The greeting was changed or moved after this draft was written. Generate it again.'
                : null;
          if (message) issues.push({ requestId: item.requestId, kind: item.kind, message });
        }
      } else if (item.kind === GUIDED_CHARACTER_KIND) {
        const message = guidedCharacterIssue(item.artifact);
        if (message) issues.push({ requestId: item.requestId, kind: item.kind, message });
      } else if (item.kind === GUIDED_LOREBOOK_KIND) {
        if (guidedLoreEntries(item.artifact).length === 0) {
          issues.push({
            requestId: item.requestId,
            kind: item.kind,
            message: 'Lorebook result needs at least one entry with a title and text.',
          });
        }
      } else {
        issues.push({
          requestId: item.requestId,
          kind: item.kind,
          message: `Result kind "${item.kind}" cannot be applied to a universe host.`,
        });
      }
    }
    return issues;
  }
  if (hostKind === GUIDED_LORE_ENTRY_KIND) {
    for (const item of accepted) {
      if (item.kind !== GUIDED_LORE_ENTRY_KIND || !guidedLoreEntry(item.artifact)) {
        const message = 'The draft needs a title and a text.';
        issues.push({ requestId: item.requestId, kind: item.kind, message });
      }
    }
    return issues;
  }
  for (const item of accepted) {
    if (item.kind !== 'character') {
      issues.push({
        requestId: item.requestId,
        kind: item.kind,
        message: 'Only character results apply to a character host.',
      });
      continue;
    }
    const name = typeof item.artifact.name === 'string' ? item.artifact.name.trim() : '';
    if (name.length === 0) {
      issues.push({
        requestId: item.requestId,
        kind: item.kind,
        message: 'Character result needs a non-empty name.',
      });
    }
  }
  return issues;
}

/**
 * Universe artifact merge: replaces the shell identity/tags/note/example/
 * instructions/post_instructions from the artifact and preserves scenarios,
 * lorebook, characters, regex, and extensions. Fields absent from the artifact are
 * left as-is.
 */
export function mergeUniverseShell(
  host: UniverseDraftValue,
  artifact: Record<string, unknown>,
): UniverseDraftValue {
  const data: Record<string, unknown> = {
    ...cloneValue(host.data as unknown as Record<string, unknown>),
  };
  if (typeof artifact.note === 'string') data.note = artifact.note;
  if (typeof artifact.example === 'string') data.example = artifact.example;
  if (Array.isArray(artifact.instructions)) data.instructions = cloneValue(artifact.instructions);
  if (Array.isArray(artifact.post_instructions)) {
    data.post_instructions = cloneValue(artifact.post_instructions);
  }
  const tags = Array.isArray(artifact.tags)
    ? artifact.tags.filter((tag): tag is string => typeof tag === 'string')
    : host.tags;
  return {
    ...host,
    name: typeof artifact.name === 'string' ? artifact.name : host.name,
    created_by: typeof artifact.created_by === 'string' ? artifact.created_by : host.created_by,
    version: typeof artifact.version === 'string' ? artifact.version : host.version,
    tags: [...tags],
    data: data as unknown as CardData,
  };
}

/**
 * Scenario artifact merge: appends one scenario built from the artifact
 * (`name` trimmed; note/instruction/post_instruction/image_style mapped;
 * greetings never come from a scenario artifact). Callers validate unique
 * names before Finish; merge never overwrites an existing scenario.
 */
export function mergeScenarioIntoUniverse(
  host: UniverseDraftValue,
  artifact: Record<string, unknown>,
): UniverseDraftValue {
  const name = typeof artifact.name === 'string' ? artifact.name.trim() : '';
  const scenario: Record<string, unknown> = { name };
  if (typeof artifact.note === 'string') scenario.note = artifact.note;
  if (typeof artifact.instruction === 'string') scenario.instruction = artifact.instruction;
  if (typeof artifact.post_instruction === 'string') {
    scenario.post_instruction = artifact.post_instruction;
  }
  if (typeof artifact.image_style === 'string') scenario.image_style = artifact.image_style;
  const data = isRecord(host.data) ? (host.data as unknown as Record<string, unknown>) : {};
  const scenarios = scenarioList(data.scenarios).map((entry) => cloneValue(entry));
  scenarios.push(scenario);
  return {
    ...host,
    data: {
      ...cloneValue(data),
      scenarios,
    } as unknown as CardData,
  };
}

/** New greetings fill the empty places first; the rest go to the end. */
function addGreetings(existing: readonly string[], added: readonly string[]): string[] {
  const rest = [...added];
  const filled = existing.map((text) => (text.trim() ? text : (rest.shift() ?? text)));
  return [...filled, ...rest];
}

/**
 * Greeting artifact merge: add in order to the greetings of the target
 * scenario, or take the place of the one at `index`. Missing targets leave the host unchanged.
 */
export function mergeGreetingsIntoUniverse(
  host: UniverseDraftValue,
  artifact: Record<string, unknown>,
  targetScenario: string,
  index: number | null = null,
): UniverseDraftValue {
  const greetings = Array.isArray(artifact.greetings)
    ? artifact.greetings.filter((entry): entry is string => typeof entry === 'string')
    : [];
  const target = targetScenario.trim();
  const data = isRecord(host.data) ? (host.data as unknown as Record<string, unknown>) : {};
  const scenarios = scenarioList(data.scenarios).map((entry) => ({ ...entry }));
  const at = scenarios.findIndex(
    (entry) => typeof entry.name === 'string' && entry.name.trim() === target,
  );
  if (at < 0) return { ...cloneValue(host) };
  const existing = scenarios[at]!;
  const existingGreetings = Array.isArray(existing.greetings)
    ? existing.greetings.filter((entry): entry is string => typeof entry === 'string')
    : [];
  scenarios[at] = {
    ...existing,
    greetings:
      index === null
        ? addGreetings(existingGreetings, greetings)
        : existingGreetings.map((text, place) => (place === index ? (greetings[0] ?? text) : text)),
  };
  return {
    ...host,
    data: {
      ...cloneValue(data),
      scenarios,
    } as unknown as CardData,
  };
}

/**
 * Character artifact merge: replaces shell fields (`name`, `created_by`,
 * `version`, `tags`, `persona`, description/notes text, `note`,
 * `appearance`, `personality`, `example`) while preserving existing `data.entries` and the insertion fields
 * of the description/notes entries. The artifact name is required (validated
 * by Finish); the host draft name is replaced with the artifact name (the
 * server canonicalizes the code prefix on Save).
 */
export function mergeCharacterIntoSheet(
  host: CharacterDraftValue,
  artifact: Record<string, unknown>,
): CharacterDraftValue {
  const data: Record<string, unknown> = {
    ...cloneValue(host.data as unknown as Record<string, unknown>),
  };
  if (typeof artifact.note === 'string') data.note = artifact.note;
  if (typeof artifact.appearance === 'string') data.appearance = artifact.appearance;
  if (typeof artifact.personality === 'string') data.personality = artifact.personality;
  if (typeof artifact.example === 'string') data.example = artifact.example;
  if (isRecord(artifact.description) && typeof artifact.description.content === 'string') {
    const existing = isRecord(data.description) ? data.description : { description: '' };
    data.description = { ...existing, description: artifact.description.content };
  }
  if (isRecord(artifact.notes) && typeof artifact.notes.content === 'string') {
    const existing = isRecord(data.notes) ? data.notes : { description: '' };
    data.notes = { ...existing, description: artifact.notes.content };
  }
  const tags = Array.isArray(artifact.tags)
    ? artifact.tags.filter((tag): tag is string => typeof tag === 'string')
    : host.tags;
  return {
    ...host,
    name: typeof artifact.name === 'string' ? artifact.name : host.name,
    created_by: typeof artifact.created_by === 'string' ? artifact.created_by : host.created_by,
    version: typeof artifact.version === 'string' ? artifact.version : host.version,
    tags: [...tags],
    persona: typeof artifact.persona === 'boolean' ? artifact.persona : host.persona,
    data: data as unknown as SheetData,
  };
}

/** Lorebook result -> appended to the universe's own lore; titles stay unique. */
export function mergeLorebookIntoUniverse(
  host: UniverseDraftValue,
  artifact: Record<string, unknown>,
): UniverseDraftValue {
  const data = cloneValue(host.data ?? {});
  const entries = [...(data.lorebook ?? [])];
  const taken = new Set(entries.map((entry) => entry.key.toLowerCase()));
  let position = entries.reduce((max, entry) => Math.max(max, Number(entry.position) || 0), -1);
  for (const entry of guidedLoreEntries(artifact)) {
    position += 1;
    entries.push({ key: freeName(entry.key, taken), position, spec: cloneValue(entry.spec) });
  }
  return { ...host, data: { ...data, lorebook: entries } };
}

/** Character result -> one new character bundled with the universe. */
export function mergeCharacterIntoUniverse(
  host: UniverseDraftValue,
  artifact: Record<string, unknown>,
): UniverseDraftValue {
  const data = cloneValue(host.data ?? {});
  const characters = [...(data.characters ?? [])];
  const sheet = guidedSheetInput(artifact);
  const name = freeName(sheet.name, new Set(characters.map((row) => row.name.toLowerCase())));
  const key = bundledCharacterKey(name, characters.map((row) => row.key));
  characters.push({ ...(sheet as unknown as Character), key, name });
  return { ...host, data: { ...data, characters } };
}

/** Character result -> the create body of a new library sheet. */
export function guidedSheetInput(artifact: Record<string, unknown>): SheetInputStrict {
  const blank: CharacterDraftValue = {
    name: '',
    persona: false,
    created_by: '',
    created_date: '',
    version: '',
    tags: [],
    data: { description: { description: '' }, notes: { description: '' } },
  };
  const sheet = mergeCharacterIntoSheet(blank, artifact);
  const body: SheetInputStrict = {
    name: sheet.name.trim(),
    persona: sheet.persona,
    tags: sheet.tags,
    data: sheet.data as SheetInputStrict['data'],
  };
  if (sheet.created_by) body.created_by = sheet.created_by;
  if (sheet.version) body.version = sheet.version;
  return body;
}

/** Lorebook result -> a one-book bundle: the import creates book and entries at once. */
export function guidedLorebookBundle(artifact: Record<string, unknown>): JSONBundleStrict {
  return {
    format: 'chronicles-decree',
    version: 1,
    kind: 'lorebook',
    items: [
      {
        name: stringValue(artifact.name).trim(),
        created_by: stringValue(artifact.created_by),
        version: stringValue(artifact.version),
        tags: stringArrayValue(artifact.tags),
        entries: guidedLoreEntries(artifact).map((entry, position) => ({ ...entry, position })),
      },
    ],
  };
}

/**
 * Apply accepted artifacts for the bound host in step order (stable for equal
 * step indexes: acceptance order). Never mutates inputs.
 */
export function applyGuidedMerges(
  hostKind: GuidedHostKind,
  hostValue: GuidedHostValue,
  accepted: readonly GuidedAcceptedArtifact[],
): GuidedHostValue {
  // Rewrites go before new greetings, which may fill an empty place.
  const ordered = [...accepted].sort(
    (a, b) => a.stepIndex - b.stepIndex || Number(!a.rewrites) - Number(!b.rewrites),
  );
  if (hostKind === 'universe') {
    let current = cloneValue(hostValue as UniverseDraftValue);
    for (const item of ordered) {
      if (item.kind === 'universe') current = mergeUniverseShell(current, item.artifact);
      else if (item.kind === 'scenario') current = mergeScenarioIntoUniverse(current, item.artifact);
      else if (item.kind === GUIDED_LOREBOOK_KIND) {
        current = mergeLorebookIntoUniverse(current, item.artifact);
      } else if (item.kind === GUIDED_CHARACTER_KIND) {
        current = mergeCharacterIntoUniverse(current, item.artifact);
      }
      else if (item.kind === GUIDED_GREETING_KIND) {
        current = mergeGreetingsIntoUniverse(
          current,
          item.artifact,
          item.targetScenario ?? '',
          item.rewrites?.index ?? null,
        );
      }
    }
    return current;
  }
  if (hostKind === GUIDED_LORE_ENTRY_KIND) return hostValue; // the book gets entries, not a new value
  let current = cloneValue(hostValue as CharacterDraftValue);
  for (const item of ordered) {
    if (item.kind === 'character') current = mergeCharacterIntoSheet(current, item.artifact);
  }
  return current;
}

/**
 * The one place a draft can go, when a second draft would replace it: the
 * universe itself, an open character, one rewritten greeting. Empty for drafts
 * that are added side by side.
 */
export function guidedSlot(draft: {
  kind: string;
  host: GuidedHostBinding | null;
  greetingTargetScenario: string | null;
  rewrites: GuidedRewrite | null;
}): string {
  if (draft.kind === 'universe') return 'universe';
  if (draft.rewrites) return `greeting:${draft.rewrites.index}:${draft.greetingTargetScenario ?? ''}`;
  if (draft.host?.hostKind === 'character' && !isGuidedNewHost(draft.host)) return 'character';
  return '';
}

/** Where finished drafts landed, for their editor to open and show them. */
export interface GuidedLanding {
  host: GuidedHostBinding;
  /** Paths in the record, outermost first, such as `scenarios/2/greetings/0`. */
  open: string[];
  /** The first of them that is new or changed. */
  scrollTo: string;
  /** The entry added to a lorebook. */
  entryId?: string;
}

/** The items of a universe that finishing added or rewrote. */
export function guidedLandings(
  before: UniverseDraftValue,
  after: UniverseDraftValue,
): Pick<GuidedLanding, 'open' | 'scrollTo'> | null {
  const open: string[] = [];
  let scrollTo = '';
  const land = (path: string, changed = true): void => {
    open.push(path);
    if (changed && !scrollTo) scrollTo = path;
  };
  const old = before.data.scenarios ?? [];
  (after.data.scenarios ?? []).forEach((scenario, at) => {
    const known = old[at]?.greetings ?? [];
    const greetings = (scenario.greetings ?? []).flatMap((text, index) =>
      text === known[index] ? [] : [index],
    );
    const added = at >= old.length;
    if (!added && greetings.length === 0) return;
    land(`scenarios/${at}`, added);
    for (const index of greetings) land(`scenarios/${at}/greetings/${index}`);
  });
  for (const list of ['characters', 'lorebook'] as const) {
    const from = before.data[list]?.length ?? 0;
    const to = after.data[list]?.length ?? 0;
    for (let at = from; at < to; at += 1) land(`${list}/${at}`);
  }
  return scrollTo ? { open, scrollTo } : null;
}

/** The scenarios a greeting can be written for. */
export function guidedGreetingScenarioOptions(
  hostKind: GuidedHostKind | null | undefined,
  hostValue: GuidedHostValue | null | undefined,
): string[] {
  if (hostKind !== 'universe' || !hostValue) return [];
  return [...draftScenarioNames(hostValue as UniverseDraftValue)];
}

/** True when the preview response fits (server success always fits; legacy 200 fits:false handled). */
export function guidedPreviewFits(
  result: GuidedPreviewResponse | null | undefined,
): boolean {
  return result ? result.fits !== false : false;
}
