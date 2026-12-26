// Shared connections-editor helpers/composables: editor context
// normalization, draft value/echo/adopt converters, integer field binding,
// object-JSON validation tracking, test-action and delete-action adapter, and
// the drafts-store binding with create/update/echo/conflict-reload semantics.

import { computed, inject, reactive, ref, watch } from 'vue';
import type { ComputedRef, Ref } from 'vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import type {
  APIDTO,
  ConnectionDTO,
  ProviderConfigDTO,
  SecretDTO,
  TestConnectionResponse,
} from '@/contracts/wire.generated';
import type { SurfaceContext } from '@/surfaces/types';
import type { ConfigControlController, ConfigFieldController } from '@/components/config-form/types';
import { WINDOW_CHROME_KEY } from '@/components/container/window-chrome';
import { useDraftBinding } from '@/composables/use-draft-binding';
import { useUnfinishedText } from '@/composables/use-unfinished-text';
import { useConfirmDelete } from '@/composables/use-confirm-delete';
import type { ConfirmDelete } from '@/composables/use-confirm-delete';
import {
  BUDGET_SHARES_SUM_MESSAGE,
  BUDGET_SHARE_PATHS,
  CONNECTION_ENTITY_KINDS,
  formatEffectiveSummary,
  profileFieldDefs,
  removeDraftLeaf,
  setDraftLeaf,
  useSettingsStore,
  validateLeafValue,
  apiDraftFromEntity,
  connectionDraftFromEntity,
  connectionNewEntityId,
  describeConnectionTest,
  draftKey,
  secretDraftFromEntity,
  toUiError,
  useConnectionsStore,
  useDraftsStore,
} from '@/stores';
import type {
  ApiDraftValue,
  ConnectionDraftValue,
  ConnectionEntityKind,
  DraftEcho,
  DraftSaveResult,
  DraftState,
  ProfileFieldDef,
  SecretDraftValue,
  StoreResult,
  UiError,
} from '@/stores';
import { cloneValue, getByPath, isConflictError, isRecord } from '@/stores/helpers';
import { entityRecordId, isForeignConflict } from '@/shared/entities';

// --- Editor target context ---------------------------------------------------

export function normalizeConnectionEntityKind(raw: unknown): ConnectionEntityKind | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return null;
  return (CONNECTION_ENTITY_KINDS as readonly string[]).includes(value)
    ? (value as ConnectionEntityKind)
    : null;
}

export interface ConnectionEditorTarget {
  kind: ConnectionEntityKind;
  /** Existing entity id (`''` when creating). */
  entityId: string;
  creating: boolean;
  /** Draft id: existing entity id or the synthetic new-entity id. */
  draftId: string;
}

/**
 * Normalize a `connection.editor` surface context. A create draft is selected
 * by `extra.create === '1'` or the synthetic new-entity id.
 */
export function normalizeConnectionEditorContext(
  context?: SurfaceContext | null,
): ConnectionEditorTarget | null {
  const kind = normalizeConnectionEntityKind(context?.entityKind);
  if (!kind) return null;
  const rawId = typeof context?.entityId === 'string' ? context.entityId.trim() : '';
  const createFlag = context?.extra?.create === '1';
  if (createFlag || (rawId.length > 0 && rawId === connectionNewEntityId(kind))) {
    return { kind, entityId: '', creating: true, draftId: connectionNewEntityId(kind) };
  }
  if (rawId.length === 0) return null;
  return { kind, entityId: rawId, creating: false, draftId: rawId };
}

/** Build the normalized surface context passed to an entity editor. */
export function connectionEditorContextFor(
  target: ConnectionEditorTarget,
  base?: SurfaceContext,
): SurfaceContext {
  const context: SurfaceContext = {
    ...(base ?? {}),
    surfaceId: 'connection.editor',
    entityKind: target.kind,
    entityId: target.creating ? '' : target.entityId,
  };
  if (target.creating) {
    context.extra = { ...(base?.extra ?? {}), create: '1' };
  } else if (base?.extra) {
    context.extra = { ...base.extra };
  }
  return context;
}

/**
 * Open another provider kind's create draft from an editor (missing secret or
 * API). The editor's own draft stays, and saving the new record returns to it
 * with that record chosen. Popouts host one fixed editor, so the shortcut is
 * unavailable there.
 */
export function useCreateProviderShortcut() {
  const connections = useConnectionsStore();
  const available = inject(WINDOW_CHROME_KEY, null) === null;

  function create(kind: ConnectionEntityKind): void {
    connections.detour(kind);
  }

  return { available, create };
}

export function connectionKindTitle(kind: ConnectionEntityKind): string {
  if (kind === 'api') return 'API';
  if (kind === 'secret') return 'Secret';
  return 'Connection';
}

// --- Draft echo/adopt converters --------------------------------------------

function isFiniteInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function parseStringMap(value: unknown): Record<string, string> | null {
  if (!isRecord(value)) return null;
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== 'string') return null;
    out[key] = entry;
  }
  return out;
}

function parseUnknownRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? cloneValue(value) : null;
}

function parseProviderConfig(value: unknown): ProviderConfigDTO | null {
  if (!isRecord(value)) return null;
  const out: ProviderConfigDTO = {};
  for (const [key, entry] of Object.entries(value)) {
    switch (key) {
      case 'allow':
        if (!isStringArray(entry)) return null;
        out.allow = [...entry];
        break;
      case 'allow_fallbacks':
        if (entry !== null && typeof entry !== 'boolean') return null;
        out.allow_fallbacks = entry;
        break;
      case 'fallback':
        if (!isStringArray(entry)) return null;
        out.fallback = [...entry];
        break;
      case 'order':
        if (!isStringArray(entry)) return null;
        out.order = [...entry];
        break;
      case 'sticky':
        if (typeof entry !== 'boolean') return null;
        out.sticky = entry;
        break;
      default:
        // Loose DTO schema: preserve valid unknown routing keys.
        Object.assign(out, { [key]: cloneValue(entry) });
        break;
    }
  }
  return out;
}

function parseSecretDTO(current: unknown): SecretDTO | null {
  if (!isRecord(current)) return null;
  const { account, name, revision, created_at, updated_at } = current;
  if (typeof account !== 'string' || typeof name !== 'string' || name.length === 0) return null;
  if (!isFiniteInteger(revision) || !isFiniteInteger(created_at) || !isFiniteInteger(updated_at)) {
    return null;
  }
  return { account, name, revision, created_at, updated_at };
}

function parseApiDTO(current: unknown): APIDTO | null {
  if (!isRecord(current)) return null;
  const {
    auth_header,
    auth_mode,
    base_url,
    created_at,
    endpoint_mode,
    extra_headers,
    fixed_host,
    fixed_port,
    id,
    max_concurrency,
    name,
    protocol,
    revision,
    secret_name,
    updated_at,
  } = current;
  if (typeof id !== 'string' || id.length === 0) return null;
  if (
    typeof auth_header !== 'string' ||
    typeof auth_mode !== 'string' ||
    typeof base_url !== 'string' ||
    !isFiniteInteger(created_at) ||
    typeof endpoint_mode !== 'string' ||
    typeof fixed_host !== 'string' ||
    !isFiniteInteger(fixed_port) ||
    !isFiniteInteger(max_concurrency) ||
    typeof name !== 'string' ||
    typeof protocol !== 'string' ||
    !isFiniteInteger(revision) ||
    typeof secret_name !== 'string' ||
    !isFiniteInteger(updated_at)
  ) {
    return null;
  }
  const extraHeaders = parseStringMap(extra_headers);
  if (!extraHeaders) return null;
  return {
    auth_header,
    auth_mode,
    base_url,
    created_at,
    endpoint_mode,
    extra_headers: extraHeaders,
    fixed_host,
    fixed_port,
    id,
    max_concurrency,
    name,
    protocol,
    revision,
    secret_name,
    updated_at,
  };
}

function parseConnectionDTO(current: unknown): ConnectionDTO | null {
  if (!isRecord(current)) return null;
  const {
    api_id,
    cache_identity,
    context_size,
    created_at,
    extra_headers,
    id,
    max_concurrency,
    model,
    name,
    options,
    party,
    provider_config,
    revision,
    scroll,
    tokenizer,
    type,
    updated_at,
  } = current;
  if (typeof id !== 'string' || id.length === 0) return null;
  if (
    typeof api_id !== 'string' ||
    (cache_identity !== undefined && typeof cache_identity !== 'string') ||
    !isFiniteInteger(context_size) ||
    !isFiniteInteger(created_at) ||
    !isFiniteInteger(max_concurrency) ||
    typeof model !== 'string' ||
    typeof name !== 'string' ||
    !isFiniteInteger(revision) ||
    typeof tokenizer !== 'string' ||
    typeof type !== 'string' ||
    !isFiniteInteger(updated_at)
  ) {
    return null;
  }
  const extraHeaders = parseStringMap(extra_headers);
  const optionsRecord = parseUnknownRecord(options);
  const partyRecord = parseUnknownRecord(party);
  const scrollRecord = parseUnknownRecord(scroll);
  const providerConfig = parseProviderConfig(provider_config);
  if (!extraHeaders || !optionsRecord || !partyRecord || !scrollRecord || !providerConfig) {
    return null;
  }
  return {
    api_id,
    ...(cache_identity !== undefined ? { cache_identity } : {}),
    context_size,
    created_at,
    extra_headers: extraHeaders,
    id,
    max_concurrency,
    model,
    name,
    options: optionsRecord,
    party: partyRecord,
    provider_config: providerConfig,
    revision,
    scroll: scrollRecord,
    tokenizer,
    type,
    updated_at,
  };
}

export function secretEchoFromSecret(secret: SecretDTO): DraftEcho<SecretDraftValue> {
  return {
    value: secretDraftFromEntity(secret),
    revision: typeof secret.revision === 'number' && Number.isFinite(secret.revision) ? secret.revision : 0,
  };
}

export function apiEchoFromApi(api: APIDTO): DraftEcho<ApiDraftValue> {
  return {
    value: apiDraftFromEntity(api),
    revision: typeof api.revision === 'number' && Number.isFinite(api.revision) ? api.revision : 0,
  };
}

export function connectionEchoFromConnection(
  connection: ConnectionDTO,
): DraftEcho<ConnectionDraftValue> {
  return {
    value: connectionDraftFromEntity(connection),
    revision:
      typeof connection.revision === 'number' && Number.isFinite(connection.revision)
        ? connection.revision
        : 0,
  };
}

/**
 * Adopt transforms validate the full DTO shape (no `as unknown as`) and require
 * the record identity to equal the draft id, so a conflict `current` for a
 * foreign record is never adopted into editor state.
 */
export function adoptSecretDraft(
  current: unknown,
  draftId: string,
): DraftEcho<SecretDraftValue> | null {
  const secret = parseSecretDTO(current);
  if (!secret || entityRecordId(secret) !== draftId) return null;
  return secretEchoFromSecret(secret);
}

export function adoptApiDraft(current: unknown, draftId: string): DraftEcho<ApiDraftValue> | null {
  const api = parseApiDTO(current);
  if (!api || entityRecordId(api) !== draftId) return null;
  return apiEchoFromApi(api);
}

export function adoptConnectionDraft(
  current: unknown,
  draftId: string,
): DraftEcho<ConnectionDraftValue> | null {
  const connection = parseConnectionDTO(current);
  if (!connection || entityRecordId(connection) !== draftId) return null;
  return connectionEchoFromConnection(connection);
}

type ConflictCurrentParser = (current: unknown) => unknown | null;

function saveFailure(
  error: UiError,
  draftId: string,
  parseCurrent: ConflictCurrentParser,
): UiError {
  if (!isConflictError(error)) return error;
  if (error.current === undefined || error.current === null) return error;
  const parsed = parseCurrent(error.current);
  const identity = parsed === null ? null : entityRecordId(parsed);
  if (parsed === null || identity === null || isForeignConflict(parsed, draftId)) {
    return { message: error.message, code: 'duplicate_name' };
  }
  return error;
}

/**
 * Classify a failed connection/API/secret save before rethrow: a conflict
 * `current` that is malformed or names another record becomes an inline
 * `duplicate_name` error instead of a conflict, so the draft store never
 * offers reload/overwrite of the other record. Own-revision conflicts and
 * non-conflict failures pass through unchanged.
 */
export function secretSaveFailure(error: UiError, draftId: string): UiError {
  return saveFailure(error, draftId, parseSecretDTO);
}

export function apiSaveFailure(error: UiError, draftId: string): UiError {
  return saveFailure(error, draftId, parseApiDTO);
}

export function connectionSaveFailure(error: UiError, draftId: string): UiError {
  return saveFailure(error, draftId, parseConnectionDTO);
}

// --- Integer field binding ---------------------------------------------------

export interface IntegerTextParse {
  value: number | null;
  error: string | null;
}

/** Parse raw local text as an integer or empty (null); range checks stay in validation. */
export function parseIntegerText(raw: string): IntegerTextParse {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { value: null, error: null };
  if (!/^[+-]?\d+$/.test(trimmed)) return { value: null, error: 'Enter a whole number.' };
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed)) return { value: null, error: 'Enter a whole number.' };
  return { value: parsed, error: null };
}

export function formatIntegerField(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
}

export interface ConnectionNumberFieldBinding {
  text: ComputedRef<string>;
  error: ComputedRef<string | null>;
  invalid: ComputedRef<boolean>;
  /** The value was above the maximum and is the maximum now. */
  limited: ComputedRef<boolean>;
  onInput(value: unknown): void;
  /** Typing is done: shows the maximum in place of a larger number. */
  onCommit(): void;
  /** Another record is shown: starts over from its value. */
  reset(): void;
}

export interface ConnectionNumberFieldSource {
  value: () => number | null | undefined;
  set: (value: number | null) => void;
  /** Largest value, 0 while not known. */
  max?: () => number;
}

/**
 * Local-text integer field over one draft number|null: typing preserves raw
 * text/errors until valid, emits numbers/null to the draft, and re-syncs on
 * external draft changes (echo/reload/discard). The draft never holds more than
 * a known maximum, also when that becomes known or changes later.
 */
export function useConnectionNumberField(
  source: ConnectionNumberFieldSource,
): ConnectionNumberFieldBinding {
  const text = ref(formatIntegerField(source.value()));
  const error = ref<string | null>(null);
  const over = ref(false);
  const isOver = (value: number | null | undefined): boolean => {
    const max = source.max?.() ?? 0;
    return max > 0 && typeof value === 'number' && value > max;
  };

  watch(
    () => source.value(),
    (next) => {
      const normalized = typeof next === 'number' && Number.isFinite(next) ? next : null;
      // A number above the maximum stays readable while it is typed.
      if (over.value && normalized === source.max?.()) return;
      over.value = false;
      const parsed = parseIntegerText(text.value);
      if (parsed.value === normalized) {
        if (parsed.error === null) error.value = null;
        return;
      }
      text.value = formatIntegerField(normalized);
      error.value = null;
    },
  );
  watch(
    () => isOver(source.value()),
    (exceeds) => {
      if (!exceeds) return;
      over.value = true;
      source.set(source.max?.() ?? null);
      onCommit();
    },
    { immediate: true },
  );

  function onInput(raw: unknown): void {
    const nextText = raw === null || raw === undefined ? '' : String(raw);
    text.value = nextText;
    const parsed = parseIntegerText(nextText);
    error.value = parsed.error;
    over.value = isOver(parsed.value);
    source.set(over.value ? (source.max?.() ?? null) : parsed.value);
  }

  function onCommit(): void {
    if (over.value) text.value = formatIntegerField(source.max?.());
  }

  function reset(): void {
    over.value = false;
    error.value = null;
    text.value = formatIntegerField(source.value());
  }

  return {
    text: computed(() => text.value),
    error: computed(() => error.value),
    invalid: computed(() => error.value !== null),
    limited: computed(() => over.value && source.value() === source.max?.()),
    onInput,
    onCommit,
    reset,
  };
}

// --- Object JSON validation tracking ----------------------------------------

export interface ObjectJsonValidation<Field extends string> {
  errors: Ref<Partial<Record<Field, string[]>>>;
  setErrors(field: Field, next: string[]): void;
  invalidFields: ComputedRef<Field[]>;
  invalid: ComputedRef<boolean>;
  footerMessage(): string;
}

export function useObjectJsonValidation<Field extends string>(
  labels: Record<Field, string>,
): ObjectJsonValidation<Field> {
  const errors = ref({}) as Ref<Partial<Record<Field, string[]>>>;
  const fields = Object.keys(labels) as Field[];

  function setErrors(field: Field, next: string[]): void {
    errors.value = { ...errors.value, [field]: [...next] };
  }

  const invalidFields = computed<Field[]>(() =>
    fields.filter((field) => (errors.value[field]?.length ?? 0) > 0),
  );
  const invalid = computed<boolean>(() => invalidFields.value.length > 0);

  function footerMessage(): string {
    if (invalidFields.value.length === 0) return '';
    const names = invalidFields.value.map((field) => labels[field]).join(', ');
    return `Fix the invalid JSON in ${names} before saving.`;
  }

  return { errors, setErrors, invalidFields, invalid, footerMessage };
}

// --- Context split of one connection -----------------------------------------

const BUDGET_PREFIX = 'scroll.connection.';

export type ConnectionBudgetForm = ConfigFieldController &
  ConfigControlController & {
    /** The split is the one Settings has now, or will be once saved. */
    readonly isDefault: boolean;
    readonly invalid: boolean;
    /** What counts where the connection sets nothing itself. */
    inheritedValue(path: string): unknown;
    resetField(path: string): void;
    /** Takes the split Settings has now. */
    useDefaults(): void;
  };

/**
 * The context split and prompt cache fields of Settings > Scroll, bound to a
 * connection's `scroll` block. A connection holds a context split of its own,
 * copied from Settings when it is made (one without gets it when saved); a cache
 * key it leaves out follows Settings.
 */
export function useConnectionBudgetForm(source: {
  draftKey: ComputedRef<string>;
  scroll: () => Record<string, unknown> | undefined;
  update: (mutator: (scroll: Record<string, unknown>) => Record<string, unknown>) => void;
  saving: () => boolean;
}): { form: ConnectionBudgetForm; defs: ProfileFieldDef[]; cacheDefs: ProfileFieldDef[] } {
  const settings = useSettingsStore();
  const block = (name: string): ProfileFieldDef[] =>
    profileFieldDefs('scroll').filter(({ path }) => path.startsWith(`${BUDGET_PREFIX}${name}.`));
  const defs = block('budget');
  const cacheDefs = block('cache');
  const modePath = `${BUDGET_PREFIX}budget.mode`;
  const isAdvancedOnly = (path: string): boolean =>
    path.startsWith(`${BUDGET_PREFIX}budget.`) &&
    path !== modePath &&
    path !== `${BUDGET_PREFIX}budget.preset`;
  const localErrors = ref<Record<string, string>>({});
  useUnfinishedText(() => {
    const problems = Object.values(localErrors.value);
    return problems.length > 0 ? `${problems.join(' ')} Stay to fix it, or discard it.` : '';
  }, source.draftKey);
  const syncToken = ref(0);

  const leafValue = (path: string): unknown =>
    getByPath(source.scroll() ?? {}, path.slice(BUDGET_PREFIX.length)) ?? undefined;
  const settingsValue = (path: string): unknown =>
    getByPath(settings.effectiveValues, path) ?? undefined;
  const presetPath = `${BUDGET_PREFIX}budget.preset`;
  const owned = (): boolean => leafValue(modePath) !== undefined;
  // A split of its own, or Settings on Simple: Advanced starts from Auto, with
  // shortening on and the numbers worked out from the context size.
  const inheritedValue = (path: string): unknown => {
    if (!path.startsWith(`${BUDGET_PREFIX}budget.`) || path === modePath) return settingsValue(path);
    if (path === presetPath) return owned() ? 'balanced' : settingsValue(path);
    if (!owned() && settingsValue(modePath) === 'advanced') return settingsValue(path);
    return path === `${BUDGET_PREFIX}budget.compression` ? 'balanced' : undefined;
  };
  /** The split a connection made now gets. */
  const defaultSplit = (): [string, unknown][] =>
    defs
      .filter(({ path }) => !isAdvancedOnly(path) || settingsValue(modePath) === 'advanced')
      .map(({ path }): [string, unknown] => [path, settingsValue(path)])
      .filter(([, value]) => value !== undefined);
  const effectiveValue = (path: string): unknown => leafValue(path) ?? inheritedValue(path);
  const inForce = (path: string): boolean =>
    !isAdvancedOnly(path) || effectiveValue(modePath) === 'advanced';
  const hasStoredLeaf = (path: string): boolean => leafValue(path) !== undefined;

  const withLeaves = (
    scroll: Record<string, unknown>,
    leaves: readonly [string, unknown][],
  ): Record<string, unknown> =>
    leaves.reduce(
      (next, [path, value]) => setDraftLeaf(next, path.slice(BUDGET_PREFIX.length), value),
      scroll,
    );
  function setField(path: string, value: unknown): void {
    // The first change to a split it does not hold yet starts from the default.
    const start =
      path.startsWith(`${BUDGET_PREFIX}budget.`) && !owned()
        ? defaultSplit().filter(([each]) => !hasStoredLeaf(each))
        : [];
    source.update((scroll) => withLeaves(scroll, [...start, [path, value]]));
  }
  function useDefaults(): void {
    const leaves = defaultSplit();
    reset(ownPaths.value);
    source.update((scroll) => withLeaves(scroll, leaves));
  }
  function reset(paths: readonly string[]): void {
    source.update((scroll) =>
      paths.reduce((next, path) => removeDraftLeaf(next, path.slice(BUDGET_PREFIX.length)), scroll),
    );
    localErrors.value = {};
    syncToken.value += 1;
  }

  const ownPaths = computed(() => defs.map(({ path }) => path).filter(hasStoredLeaf));
  const isDefault = computed(() => {
    const defaults = new Map(defaultSplit());
    return (
      ownPaths.value.length === 0 ||
      defs.every(({ path }) => !inForce(path) || leafValue(path) === defaults.get(path))
    );
  });
  const errors = computed<Record<string, string>>(() => {
    const out: Record<string, string> = {};
    for (const def of [...defs, ...cacheDefs]) {
      const issue = hasStoredLeaf(def.path) && inForce(def.path) ? validateLeafValue(def, leafValue(def.path)) : null;
      if (issue) out[def.path] = issue;
    }
    const total = BUDGET_SHARE_PATHS.reduce((sum, path) => sum + (Number(effectiveValue(path)) || 0), 0);
    if (total > 100 && effectiveValue(modePath) === 'advanced') {
      for (const path of BUDGET_SHARE_PATHS) {
        if (hasStoredLeaf(path)) out[path] ??= BUDGET_SHARES_SUM_MESSAGE;
      }
    }
    return { ...out, ...localErrors.value };
  });

  const form = reactive({
    saving: computed(source.saving),
    syncToken,
    isDefault,
    invalid: computed(() => Object.keys(errors.value).length > 0),
    leafValue,
    effectiveValue,
    inheritedValue,
    hasStoredLeaf,
    canResetField: hasStoredLeaf,
    seedFor: () => null,
    effectiveSummary: (path: string) => formatEffectiveSummary(effectiveValue(path)),
    fieldError: (path: string) => errors.value[path] ?? '',
    setField,
    setLocalErrors(key: string, next: readonly string[]) {
      const { [key]: _previous, ...rest } = localErrors.value;
      localErrors.value = next.length > 0 ? { ...rest, [key]: next.join(' ') } : rest;
    },
    resetField: (path: string) => reset([path]),
    useDefaults,
  }) as unknown as ConnectionBudgetForm;
  return { form, defs, cacheDefs };
}

// --- Test action -------------------------------------------------------------

export interface ConnectionTestActionOptions {
  kind: 'api' | 'connection';
  entityId: ComputedRef<string>;
  creating: ComputedRef<boolean>;
  dirty: ComputedRef<boolean>;
  saving: ComputedRef<boolean>;
  test: (id: string) => Promise<StoreResult<TestConnectionResponse>>;
}

export interface ConnectionTestActionResult {
  testing: Ref<boolean>;
  disabled: ComputedRef<boolean>;
  reason: ComputedRef<string>;
  runTest(): Promise<void>;
}

export function useConnectionTestAction(
  options: ConnectionTestActionOptions,
): ConnectionTestActionResult {
  const testing = ref(false);

  const reason = computed<string>(() => {
    if (options.saving.value) return 'Wait for the save to finish before testing.';
    if (options.creating.value) {
      return `Save the ${options.kind === 'api' ? 'API' : 'connection'} before testing.`;
    }
    if (options.dirty.value) return 'Save changes before testing.';
    if (!options.entityId.value) return 'Select a saved record before testing.';
    return '';
  });
  const disabled = computed<boolean>(() => reason.value.length > 0 || testing.value);

  const toasts = useOutcomeToasts();

  async function runTest(): Promise<void> {
    if (disabled.value) return;
    const id = options.entityId.value;
    if (!id) return;
    testing.value = true;
    try {
      const outcome = await options.test(id);
      if (!outcome.ok) toasts.failed(outcome.error.message || 'Connection test failed');
      else if (outcome.value.ok) toasts.done(describeConnectionTest(outcome.value));
      else toasts.failed(describeConnectionTest(outcome.value));
    } finally {
      testing.value = false;
    }
  }

  return { testing, disabled, reason, runTest };
}

// --- Delete action -----------------------------------------------------------

export interface ConnectionDeleteActionOptions {
  entityId: ComputedRef<string>;
  revision: ComputedRef<number>;
  remove: (id: string, revision: number) => Promise<StoreResult<unknown>>;
  /** Why it cannot be deleted yet; empty when it can. */
  blocked?: () => string;
  closeDraft: () => void;
  clearSelection: () => void;
  doneMessage: string;
  fallbackMessage: string;
}

/**
 * Thin connection/API/secret adapter over the shared confirm-delete
 * controller: resolves the draft revision at confirm time, maps a store
 * failure to the inline confirm error (keeping the confirm open), and closes
 * the draft/clears selection only on success.
 */
export function useConnectionDeleteAction(
  options: ConnectionDeleteActionOptions,
): ConfirmDelete<void> {
  return useConfirmDelete<void>({
    doneMessage: options.doneMessage,
    fallbackMessage: options.fallbackMessage,
    revision: () => options.revision.value,
    precondition: () =>
      options.entityId.value.length > 0
        ? (options.blocked?.() ?? '')
        : 'Select a saved record before deleting.',
    run: async (_payload, revision) => {
      const id = options.entityId.value;
      if (!id) return false;
      const outcome = await options.remove(id, revision);
      if (!outcome.ok) return { ok: false, error: outcome.error };
      return true;
    },
    onSuccess: () => {
      options.closeDraft();
      options.clearSelection();
    },
  });
}

// --- Draft binding -----------------------------------------------------------

export interface ConnectionEditorDraftSource<T, E extends { revision: number }> {
  kind: ConnectionEntityKind;
  target: ComputedRef<ConnectionEditorTarget | null>;
  entity: ComputedRef<E | null>;
  toValue(entity: E): T;
  emptyValue(): T;
  adopt(current: unknown, draftId: string): DraftEcho<T> | null;
  load(): Promise<DraftEcho<T>>;
  create(value: T): Promise<{ id: string; echo: DraftEcho<T> }>;
  update(id: string, value: T, expectedRevision: number): Promise<DraftEcho<T>>;
}

export interface ConnectionEditorDraftBinding<T> {
  key: ComputedRef<string>;
  target: ComputedRef<ConnectionEditorTarget | null>;
  creating: ComputedRef<boolean>;
  entityId: ComputedRef<string>;
  state: ComputedRef<DraftState<T> | undefined>;
  value: ComputedRef<T | null>;
  baseline: ComputedRef<T | null>;
  revision: ComputedRef<number>;
  expectedRevision: ComputedRef<number>;
  dirty: ComputedRef<boolean>;
  saving: ComputedRef<boolean>;
  error: ComputedRef<UiError | null>;
  conflict: ComputedRef<{ current: unknown; message: string; code: string; revision: number | null } | null>;
  stale: ComputedRef<boolean>;
  setValue(next: T | ((prev: T) => T)): void;
  update(mutator: (prev: T) => T): void;
  save(): Promise<DraftSaveResult>;
  overwrite(): Promise<DraftSaveResult>;
  reload(): Promise<DraftSaveResult>;
  discard(): void;
  close(options?: { discard?: boolean }): boolean;
  clearError(): void;
  cancel(): Promise<void>;
  ensureCleanSnapshot(value: T, revision: number): void;
}

export function useConnectionEditorDraft<T, E extends { revision: number }>(
  source: ConnectionEditorDraftSource<T, E>,
): ConnectionEditorDraftBinding<T> {
  const drafts = useDraftsStore();
  const connections = useConnectionsStore();
  const target = source.target;

  let prefetchedEcho: DraftEcho<T> | null = null;
  let prefetchedValid = false;
  let pendingReloadError: unknown = null;

  function adoptHandler(current: unknown): DraftEcho<T> | null {
    if (prefetchedValid && prefetchedEcho) {
      const echo = prefetchedEcho;
      prefetchedEcho = null;
      prefetchedValid = false;
      return echo;
    }
    if (pendingReloadError !== null) return null;
    return source.adopt(current, target.value?.draftId ?? '');
  }

  function loadHandler(): Promise<DraftEcho<T>> {
    if (pendingReloadError !== null) {
      const failure = pendingReloadError;
      pendingReloadError = null;
      return Promise.reject(failure);
    }
    if (prefetchedValid && prefetchedEcho) {
      const echo = prefetchedEcho;
      prefetchedEcho = null;
      prefetchedValid = false;
      return Promise.resolve(echo);
    }
    return source.load();
  }

  const binding = useDraftBinding<T, E>({
    kind: source.kind,
    target,
    entity: source.entity,
    toValue: (entity) => source.toValue(entity),
    emptyValue: () => source.emptyValue(),
    adopt: adoptHandler,
    load: loadHandler,
    create: (value) => source.create(value),
    update: (id, value, expectedRevision) => source.update(id, value, expectedRevision),
    onCreated: (id) => connections.created(source.kind, id),
    missingTargetMessage: 'No connection record is selected.',
  });

  // A record created on a detour is chosen once this draft is open again.
  watch(
    [() => connections.prefill, binding.key, binding.value],
    ([prefill, key, value]) => {
      if (!prefill || prefill.key !== key || value === null) return;
      connections.prefill = null;
      binding.setValue((prev) => ({ ...prev, ...prefill.patch }));
    },
    { immediate: true },
  );

  /**
   * Reload refreshes the owning list first (`source.load()`), then adopts the
   * refreshed server entity (or reports the load/conflict failure inline).
   */
  async function reload(): Promise<DraftSaveResult> {
    const currentKey = binding.key.value;
    const currentDraft = currentKey ? drafts.get<T>(currentKey) : undefined;
    if (!currentKey || !currentDraft) return { ok: false, reason: 'missing' };
    if (currentDraft.saving) return { ok: false, reason: 'saving' };
    prefetchedEcho = null;
    prefetchedValid = false;
    pendingReloadError = null;
    try {
      const echo = await source.load();
      prefetchedEcho = echo;
      prefetchedValid = true;
    } catch (err) {
      pendingReloadError = err;
    }
    try {
      return await binding.reload();
    } finally {
      prefetchedEcho = null;
      prefetchedValid = false;
      pendingReloadError = null;
    }
  }

  return {
    key: binding.key,
    target,
    creating: binding.creating,
    entityId: binding.entityId,
    state: binding.state,
    value: binding.value,
    baseline: binding.baseline,
    revision: binding.revision,
    expectedRevision: binding.expectedRevision,
    dirty: binding.dirty,
    saving: binding.saving,
    error: binding.error,
    conflict: binding.conflict,
    stale: binding.stale,
    setValue: binding.setValue,
    update: binding.update,
    save: binding.save,
    overwrite: binding.overwrite,
    reload,
    discard: binding.discard,
    close: binding.close,
    clearError: binding.clearError,
    cancel: binding.cancel,
    ensureCleanSnapshot: binding.ensureCleanSnapshot,
  };
}

/** Convert an arbitrary thrown value to UiError for inline reporting/tests. */
export function ensureUiError(error: unknown): UiError {
  return toUiError(error);
}
