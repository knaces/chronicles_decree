<script setup lang="ts">
// Connection editor (`connection.editor` entityKind='connection'): API binding,
// type, model, response size, the context (size and how it is split), advanced
// concurrency limit, tokenizer and prompt cache, chat/image/speech options
// (speech ones as typed fields), party/provider-routing/extra-header JSON
// objects, read-only
// `cache_identity`, derived effective concurrency = min(API max, connection
// max), and read-only assigned role-default summary. Full-payload create/update,
// footer Test action (secondary slot, disabled with visible reason while
// creating/dirty/saving), and ConfirmDialog delete with inline failure errors.
import { computed, ref, watch } from 'vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import SectionGroup from '@/components/container/SectionGroup.vue';
import SectionToggles from '@/components/container/SectionToggles.vue';
import FormSection from '@/components/container/FormSection.vue';
import FieldGroup from '@/components/container/FieldGroup.vue';
import FormField from '@/components/container/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import UInputNumber from '@nuxt/ui/components/InputNumber.vue';
import UInputMenu from '@nuxt/ui/components/InputMenu.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import ObjectJsonField from '@/components/library/editors/ObjectJsonField.vue';
import ConfigField from '@/components/config-form/ConfigField.vue';
import ConfigFieldControl from '@/components/config-form/ConfigFieldControl.vue';
import NumberPicks from '@/components/config-form/NumberPicks.vue';
import ScrollBudgetFields from '@/components/settings/ScrollBudgetFields.vue';
import VoiceField from '@/components/speech/VoiceField.vue';
import EntityEditorShell from '@/components/library/editors/EntityEditorShell.vue';
import ConnectionUsesFields from './ConnectionUsesFields.vue';
import ModelListControls from './ModelListControls.vue';
import TestAction from './TestAction.vue';
import PictureFields from './PictureFields.vue';
import UpstreamFields from './UpstreamFields.vue';
import { routerProtocol } from './upstream-helpers';
import { modelCostText, modelFactsText, pickModels } from './model-list-helpers';
import type { ModelSort } from './model-list-helpers';
import { icons } from '@/design/icons';
import type { SurfaceContext } from '@/surfaces/types';
import {
  CHAT_CONNECTION_ROLE,
  DEFAULT_CONTEXT_SIZE,
  CONNECTION_SCROLL_CACHE_BILLING_MODES,
  CONNECTION_SCROLL_CACHE_KEEPALIVE_MODES,
  apiDisplayName,
  assignedRoleLabels,
  buildConnectionCreateBody,
  buildConnectionUpdateBody,
  connectionDraftFromEntity,
  connectionScrollCacheValue,
  effectiveConcurrency,
  emptyConnectionDraft,
  onlyPictures,
  onlyChats,
  onPlan,
  setConnectionScrollCacheValue,
  useConnectionsStore,
  useSettingsStore,
  useSoundStore,
  validateConnectionDraft,
} from '@/stores';
import type { ConnectionDraftValue, StoreResult } from '@/stores';
import type {
  ConnectionDTO,
  ConnectionUsesResponse,
  ModelInfoDTO,
  TestConnectionResponse,
} from '@/contracts/wire.generated';
import {
  CONTEXT_SIZE_GUIDE,
  CONTEXT_SIZE_PICKS,
  REPLY_SIZE_PICKS,
  contextSizeAdvice,
  contextSizeLimitText,
  picksWithin,
  startingContextSize,
} from '@/shared/number-picks';
import {
  adoptConnectionDraft,
  connectionEchoFromConnection,
  connectionSaveFailure,
  normalizeConnectionEditorContext,
  useCreateProviderShortcut,
  useConnectionDeleteAction,
  useConnectionBudgetForm,
  useConnectionEditorDraft,
  useConnectionNumberField,
  useConnectionTestAction,
  useObjectJsonValidation,
} from './connection-editor-draft';

const props = defineProps<{ context?: SurfaceContext }>();

const settings = useSettingsStore();
const connections = useConnectionsStore();
const sound = useSoundStore();

/** As a model: the one the ComfyUI workflow names. */
const WORKFLOW_MODEL = 'workflow';

type ConnectionJsonField =
  | 'options'
  | 'party'
  | 'provider_config'
  | 'extra_headers';

const target = computed(() => {
  const normalized = normalizeConnectionEditorContext(props.context);
  return normalized && normalized.kind === 'connection' ? normalized : null;
});
const creating = computed(() => target.value?.creating === true);
const providerShortcut = useCreateProviderShortcut();
const entityId = computed(() =>
  target.value && !target.value.creating ? target.value.entityId : '',
);
const entity = computed<ConnectionDTO | null>(() => {
  const id = entityId.value;
  if (!id) return null;
  return settings.connectionById(id) ?? null;
});

watch(
  () => target.value?.draftId ?? '',
  () => {
    contextSizeTyped = false;
    contextSizeFilled = null;
    contextFollowsMax = false;
    contextNote.value = '';
    billingFilled.value = '';
    contextSizeField.reset();
  },
  { flush: 'sync' },
);

watch(
  () => target.value?.kind ?? '',
  (kind) => {
    if (kind === 'connection') {
      void settings.ensureLoaded();
      void settings.loadApis();
    }
  },
  { immediate: true },
);

const draft = useConnectionEditorDraft<ConnectionDraftValue, ConnectionDTO>({
  kind: 'connection',
  target,
  entity,
  toValue: connectionDraftFromEntity,
  emptyValue: emptyConnectionDraft,
  adopt: adoptConnectionDraft,
  load: async () => {
    await Promise.all([settings.refresh(), settings.loadApis(true)]);
    if (settings.error) throw settings.error;
    if (settings.apisError) throw settings.apisError;
    const id = entityId.value;
    const fresh = id ? settings.connectionById(id) : undefined;
    if (!fresh) {
      throw { message: `Connection "${id || 'unknown'}" was not found.`, code: 'not_found' };
    }
    return connectionEchoFromConnection(fresh);
  },
  create: async (value) => {
    const outcome = await settings.createConnection(buildConnectionCreateBody(value));
    if (!outcome.ok) {
      throw connectionSaveFailure(outcome.error, target.value?.draftId ?? '');
    }
    return { id: outcome.value.id, echo: connectionEchoFromConnection(outcome.value) };
  },
  update: async (id, value, expectedRevision) => {
    const outcome = await settings.updateConnection(
      id,
      buildConnectionUpdateBody(value, expectedRevision),
    );
    if (!outcome.ok) throw connectionSaveFailure(outcome.error, id);
    return connectionEchoFromConnection(outcome.value);
  },
});

const value = computed<ConnectionDraftValue | null>(() => draft.value.value);

const loadError = computed(
  () => settings.error?.message ?? settings.apisError?.message ?? 'Failed to load connections.',
);
const loadState = computed<'ready' | 'loading' | 'error' | 'missing'>(() => {
  if (!target.value) return 'missing';
  if (value.value) return 'ready';
  if (settings.error || settings.apisError) return 'error';
  if (!settings.loaded || !settings.apisLoaded) return 'loading';
  if (settings.loading || settings.apisLoading) return 'loading';
  if (creating.value) return 'loading';
  if (entity.value && !value.value) return 'loading';
  return 'missing';
});
const missingText = computed(() =>
  creating.value
    ? 'Connection draft could not be opened.'
    : `Connection "${entityId.value || 'unknown'}" was not found.`,
);

function retryLoad(): void {
  void settings.refresh();
  void settings.loadApis(true);
}

const title = computed(() => {
  const label =
    value.value?.name.trim() ||
    entity.value?.name.trim() ||
    (creating.value ? 'new connection' : entityId.value);
  return `Connection: ${label || 'connection'}`;
});

// --- Fields -----------------------------------------------------------------

// A size set here by hand is never replaced by the one of a picked model.
let contextSizeTyped = false;
let contextSizeFilled: number | null = null;
// Set by Model max: the next model picked fills in all it takes.
let contextFollowsMax = false;
/** What happened to the size on its own; gone once it is set by hand. */
const contextNote = ref('');
// The model whose subscription filled in the billing mode; empty once it is set by hand.
const billingFilled = ref('');
const maxConcurrencyField = useConnectionNumberField({
  value: () => value.value?.max_concurrency ?? null,
  set: (next) => {
    if (!value.value) return;
    draft.clearError();
    draft.update((prev) => ({ ...prev, max_concurrency: next }));
  },
});
const budget = useConnectionBudgetForm({
  draftKey: draft.key,
  scroll: () => value.value?.scroll,
  update: (mutator) => updateDraft((prev) => ({ ...prev, scroll: mutator(prev.scroll) })),
  saving: () => draft.saving.value,
});
const budgetSource = computed(() =>
  budget.form.isDefault
    ? 'Same as the default in Settings > Scroll. Later changes there do not reach it.'
    : 'Differs from the default in Settings > Scroll.',
);
// What a service does with its cache differs, so a connection can set it apart
// from Settings. Billing and keepalive have selects of their own; continuing
// from the last response shows only where it was set.
const cacheDefs = computed(() =>
  budget.cacheDefs.filter(({ path }) =>
    path.endsWith('.previous_response_id')
      ? budget.form.hasStoredLeaf(path)
      : !/(billing_mode|keepalive)$/.test(path),
  ),
);
const cacheHint = computed(() => {
  const cache = value.value?.scroll?.cache as Record<string, unknown> | undefined;
  return cache?.override
    ? 'Empty fields follow Settings > Scroll. This connection also has saved cache prices or limits of its own (cache.override); they stay in use.'
    : 'Empty fields follow Settings > Scroll.';
});
const jsonValidation = useObjectJsonValidation<ConnectionJsonField>({
  options: 'Options',
  party: 'Party',
  provider_config: 'Provider routing',
  extra_headers: 'Extra headers',
});

function asText(next: unknown): string {
  return next === null || next === undefined ? '' : String(next);
}

function updateDraft(mutator: (prev: ConnectionDraftValue) => ConnectionDraftValue): void {
  draft.clearError();
  draft.update((prev) => withListedContext(prev, mutator(prev)));
}

/** The saved record while a draft still names its API and model. */
function savedModel(next: ConnectionDraftValue | null): ConnectionDTO | null {
  const saved = entity.value;
  return saved && saved.api_id === next?.api_id.trim() && saved.model === next.model.trim()
    ? saved
    : null;
}

/**
 * Carries what the provider listed for the model of a draft, because the server
 * holds the size to that. A number listed for another model or API never stays;
 * with the list not loaded, the one saved for this model does.
 */
function withListedContext(
  prev: ConnectionDraftValue,
  next: ConnectionDraftValue,
): ConnectionDraftValue {
  const saved = savedModel(next);
  const { listed_context: before, ...rest } = next;
  const model = next.api_id === prev.api_id ? listedModel(next.model) : undefined;
  let listed = before;
  if (model) listed = model.listed_context ?? 0;
  else if (next.api_id !== prev.api_id || next.model !== prev.model) listed = saved ? undefined : 0;
  if (saved && listed === (saved.listed_context ?? 0)) listed = undefined;
  return listed === undefined ? rest : { ...rest, listed_context: listed };
}

function setName(next: unknown): void {
  updateDraft((prev) => ({ ...prev, name: asText(next) }));
}
function setApiId(next: unknown): void {
  modelsWanted = true;
  const id = asText(next);
  updateDraft((prev) => ({
    ...prev,
    api_id: id,
    type: onlyPictures(apiProtocol(id)) ? 'image' : onlyChats(apiProtocol(id)) ? 'chat' : prev.type,
    // Upstream names belong to their router.
    ...(apiProtocol(id) === apiProtocol(prev.api_id) ? {} : { provider_config: {} }),
  }));
}
function apiProtocol(id: string): string | undefined {
  return settings.apis.find((api) => api.id === id.trim())?.protocol;
}
const planned = computed(() => onPlan(apiProtocol(value.value?.api_id ?? '')));
const router = computed(() =>
  value.value?.type === 'chat' ? routerProtocol(apiProtocol(value.value.api_id)) : null,
);
function setType(next: unknown): void {
  const type = asText(next);
  updateDraft((prev) => ({
    ...prev,
    type,
    // Speech has no context window, but every connection stores a size.
    context_size: hasNoContext(type) ? prev.context_size || DEFAULT_CONTEXT_SIZE : prev.context_size,
  }));
}

/** The program that makes this connection's pictures, when it is one of the user's own. */
const pictureProgram = computed(() => {
  const protocol = value.value?.type === 'image' ? apiProtocol(value.value.api_id) : undefined;
  return protocol && (onlyPictures(protocol) || protocol === 'koboldcpp') ? protocol : null;
});
function setOptions(patch: Record<string, unknown>): void {
  updateDraft((prev) => ({
    ...prev,
    options: Object.fromEntries(
      Object.entries({ ...prev.options, ...patch }).filter(([, next]) => next !== null && next !== ''),
    ),
  }));
}
/** A workflow names its own models; without one a model has to be chosen. */
function setWorkflow(workflow: Record<string, unknown> | null): void {
  setOptions({ workflow });
  updateDraft((prev) => {
    if (workflow) return { ...prev, model: prev.model.trim() || WORKFLOW_MODEL };
    return prev.model === WORKFLOW_MODEL ? { ...prev, model: '' } : prev;
  });
}

/** Speech and embedding have no context window. */
function hasNoContext(type: string | undefined): boolean {
  return type === 'tts' || type === 'embedding';
}

const minSimilarity = computed(() => {
  const lowest = value.value?.options.min_similarity;
  return typeof lowest === 'number' ? lowest : null;
});

// Typed options write into `options`; emptying one takes its key out.
const AUDIO_FORMAT_ITEMS = ['mp3', 'opus', 'aac', 'flac', 'wav'].map((format) => ({
  label: format === 'mp3' ? 'MP3 (default)' : format.toUpperCase(),
  value: format,
}));
const speechSpeed = computed(() => {
  const speed = value.value?.options.speed;
  return typeof speed === 'number' ? speed : null;
});

function speechOption(key: 'voice' | 'response_format' | 'instructions'): string {
  return asText(value.value?.options[key]);
}

function setOption(
  key: | 'voice'
    | 'response_format'
    | 'speed'
    | 'instructions'
    | 'max_tokens'
    | 'min_similarity'
    | 'pdf_input'
    | 'daily_max'
    | 'send_avatars'
    | 'reasoning_effort',
  next: string | number | boolean | null,
): void {
  if (!value.value) return;
  updateDraft((prev) => {
    const { [key]: _previous, ...options } = prev.options;
    return { ...prev, options: next === null || next === '' ? options : { ...options, [key]: next } };
  });
}
const isImage = computed(() => value.value?.type === 'image');
const dailyMax = computed(() => {
  const max = value.value?.options.daily_max;
  return typeof max === 'number' ? max : null;
});
const imagesToday = ref<number | null>(null);
watch(
  () => (isImage.value ? entityId.value : ''),
  async (id) => {
    imagesToday.value = null;
    if (!id || creating.value) return;
    const result = await settings.connectionImagesToday(id);
    if (result.ok && entityId.value === id) imagesToday.value = result.value.count;
  },
  { immediate: true },
);
const PDF_INPUT_ITEMS = [
  { label: 'Automatic', value: 'auto' },
  { label: 'On', value: 'on' },
  { label: 'Off', value: 'off' },
];
const pdfInput = computed(() => asText(value.value?.options.pdf_input) || 'auto');
// The reasoning levels the provider's list gives the chosen model; where it
// says nothing there is no picker and the options JSON takes any level.
const reasoningEffort = computed(() => asText(value.value?.options.reasoning_effort) || 'default');
const effortItems = computed(() => {
  const levels =
    chosenModel.value?.reasoning_efforts ?? savedModel(value.value)?.reasoning_efforts ?? [];
  if (levels.length === 0) return [];
  const set = reasoningEffort.value;
  return [
    { label: 'Model default', value: 'default' },
    ...levels.map((level) => ({ label: level, value: level })),
    // A level set before stays visible, so it can be changed.
    ...(set === 'default' || levels.includes(set)
      ? []
      : [{ label: `${set} (not one of this model's)`, value: set }]),
  ];
});
const replyLimit = computed(() => {
  const limit = value.value?.options.max_tokens;
  return typeof limit === 'number' ? limit : null;
});
function setModel(next: unknown): void {
  const model = asText(next);
  const previous = value.value?.model ?? '';
  modelSearch.value = model;
  updateDraft((prev) => ({ ...prev, model }));
  if (model !== previous) fillFromList(model);
}

// --- Model discovery ---------------------------------------------------------

const models = ref<ModelInfoDTO[]>([]);
const modelsLoading = ref(false);
const modelsStatus = ref('');
const modelsError = ref('');
// The service charges the models its subscription includes to it at the moment.
const planPays = ref(false);
// Typed since the list opened: opening shows every model again, so another one
// can be picked.
const modelSearch = ref('');
const modelSort = ref<ModelSort>('name');
const modelsIncluded = ref(false);
let modelsRequest = 0;

const hasWorkflow = computed(() => Boolean(value.value?.options.workflow));
// What to know about avatars as references; empty where a face would not be kept
// and the switch does not show (server/docs/picture-programs.md).
const referenceHelp = computed(() => {
  switch (pictureProgram.value) {
    case null:
      return 'The avatars go to the provider, and may cost extra. How many a model takes, if any, stands in the model list.';
    case 'swarmui':
      return 'It works with models made for it, such as Flux Kontext, Flux.2 and Qwen Image Edit. How many a model takes, if any, stands in the model list.';
    case 'koboldcpp':
      return 'KoboldCpp must have loaded a model made for it, such as Flux Kontext, Flux.2 or Qwen Image Edit. With any other model leave this off: it would paint over the avatar instead.';
    case 'comfyui':
      return hasWorkflow.value
        ? 'They go into the Load Image node of your workflow. With several such nodes, put "reference" in the title of those that take avatars. The workflow must do something with them, for example with Flux Kontext or IP-Adapter.'
        : 'It works with Flux Kontext (one avatar) and Qwen Image Edit 2509 and 2511 (up to three). For any other model, give a workflow of your own that takes a reference picture.';
    default:
      return '';
  }
});
// The built-in ComfyUI workflows load whole checkpoints and the edit models the
// server builds one for.
const usableModels = computed(() =>
  pictureProgram.value === 'comfyui' && !hasWorkflow.value
    ? models.value.filter((model) => model.owned_by !== 'diffusion_model')
    : models.value,
);
const modelItems = computed(() => [
  ...(pictureProgram.value === 'comfyui' && hasWorkflow.value
    ? [{ label: 'As in the workflow', value: WORKFLOW_MODEL, description: 'Keeps the models it names', cost: '' }]
    : []),
  ...pickModels(usableModels.value, {
    search: modelSearch.value,
    sort: modelSort.value,
    included: modelsIncluded.value,
  }).map((model) => ({
    label: model.id,
    value: model.id,
    description: modelFactsText(model),
    cost: modelCostText(model),
  })),
]);
function listedModel(id: string): ModelInfoDTO | undefined {
  return models.value.find((model) => model.id === id.trim());
}
const chosenModel = computed(() => listedModel(value.value?.model ?? ''));
// What the model takes and answers with, as the server will see it: from the
// list once it is loaded, else from the draft, the saved record or the catalog.
const modelLimits = computed(() => {
  const saved = savedModel(value.value);
  return {
    window: modelWindow(saved),
    maxOutput: chosenModel.value?.max_output_tokens || saved?.model_max_output || 0,
  };
});
function modelWindow(saved: ConnectionDTO | null): number {
  if (chosenModel.value) return chosenModel.value.context_window ?? 0;
  const listed = value.value?.listed_context;
  if (listed) return listed;
  if (saved && listed === undefined) return saved.model_context_window ?? 0;
  return catalog.value.key === catalogKey.value ? catalog.value.window : 0;
}
// A typed id that is on no loaded list: the server knows it from its catalog.
const catalog = ref({ key: '', window: 0 });
const catalogKey = computed(() => {
  const draftValue = value.value;
  const model = draftValue?.model.trim() ?? '';
  if (!draftValue || !model || hasNoContext(draftValue.type) || chosenModel.value) return '';
  if (draftValue.listed_context) return '';
  if (savedModel(draftValue) && draftValue.listed_context === undefined) return '';
  const protocol = settings.apis.find((api) => api.id === draftValue.api_id.trim())?.protocol;
  return protocol ? `${protocol}\n${model}` : '';
});
watch(
  catalogKey,
  (key, _previous, onCleanup) => {
    if (!key) return;
    const [protocol = '', model = ''] = key.split('\n');
    // Typing changes the id with every key.
    const timer = setTimeout(async () => {
      const window = await settings.catalogContextWindow(protocol, model);
      if (key !== catalogKey.value) return;
      catalog.value = { key, window };
      if (creating.value) fillContextSize(model, window);
    }, 250);
    onCleanup(() => clearTimeout(timer));
  },
  { immediate: true },
);
const contextSizeField = useConnectionNumberField({
  value: () => value.value?.context_size ?? null,
  max: () => (hasNoContext(value.value?.type) ? 0 : modelLimits.value.window),
  set: (next) => {
    if (!value.value) return;
    contextSizeTyped = true;
    contextFollowsMax = false;
    contextNote.value = '';
    updateDraft((prev) => ({ ...prev, context_size: next }));
  },
});
const contextIsMax = computed(
  () => modelLimits.value.window > 0 && value.value?.context_size === modelLimits.value.window,
);
// The list can be read again, so an unknown maximum is final only after that.
const modelMaxUnknown = computed(
  () => !!value.value?.model.trim() && modelLimits.value.window === 0 && models.value.length > 0,
);
const modelMaxUnavailable = computed(() => !value.value?.model.trim() || modelMaxUnknown.value);
// Local models often report none; only the person who loaded one knows it.
const contextSizeNote = computed(() =>
  modelMaxUnknown.value
    ? "This model doesn't report its maximum. Enter the size you loaded it with."
    : contextNote.value,
);
const modelMaxTitle = computed(() => {
  if (!value.value?.model.trim()) return 'Choose a model first';
  if (modelLimits.value.window > 0) return `${modelLimits.value.window.toLocaleString('en-US')} tokens`;
  return modelMaxUnknown.value
    ? "This model doesn't report its maximum"
    : 'Ask the service how much this model takes';
});
const contextSizePicks = computed(() => {
  const limit = modelLimits.value.window;
  return limit > 0 ? CONTEXT_SIZE_PICKS.filter((pick) => (pick.value ?? 0) < limit) : CONTEXT_SIZE_PICKS;
});
const replyPicks = computed(() => [
  { label: 'No limit', value: null },
  ...picksWithin(REPLY_SIZE_PICKS, modelLimits.value.maxOutput, 'Model max'),
]);
const contextSize = computed(() => value.value?.context_size ?? 0);
const contextSizeHelp = computed(
  () =>
    'The most that is sent with one message, in tokens. More keeps more of the story in view and costs more. ' +
    (value.value?.type === 'chat' ? `${CONTEXT_SIZE_GUIDE} ` : '') +
    'Model max is the size of the model you chose; a little of it stays free for the reply.',
);
const replyHelp = computed(() =>
  replyLimit.value === null
    ? 'Nothing cuts a reply short; the model decides when it is done. It has no part in how the context is split.'
    : 'A reply stops at this size. It has no part in how the context is split.',
);
const modelsEmptyText = computed(() => {
  if (!value.value?.api_id.trim()) return 'Choose an API to list its models.';
  if (modelsLoading.value) return 'Loading models...';
  return models.value.length > 0
    ? 'No match; the typed id is used.'
    : 'No list to pick from; type the model id.';
});

function resetModels(): void {
  modelsRequest += 1;
  models.value = [];
  planPays.value = false;
  modelsIncluded.value = false;
  modelsLoading.value = false;
  modelsStatus.value = '';
  modelsError.value = '';
}

// Models are listed once the field is opened or an API is picked here. Some
// services list each kind of model apart: a wanted list is then read again.
let modelsWanted = false;
watch(
  () => {
    const apiId = value.value?.api_id ?? '';
    // A changed address is another service with another list.
    const api = settings.apis.find(({ id }) => id === apiId);
    return JSON.stringify([
      apiId, value.value?.type, api?.protocol, api?.endpoint_mode, api?.base_url, api?.fixed_host, api?.fixed_port,
    ]);
  },
  () => {
    resetModels();
    clearFilledBillingMode();
    if (modelsWanted) void fetchModels();
  },
  { flush: 'sync' },
);

function onModelMenuOpen(open: boolean): void {
  if (!open) {
    modelSearch.value = '';
    return;
  }
  const asked = modelsStatus.value !== '' || modelsError.value !== '';
  if (!asked && models.value.length === 0) void fetchModels();
}

async function fetchModels(): Promise<void> {
  const apiId = value.value?.api_id.trim() ?? '';
  if (!apiId || modelsLoading.value) return;
  modelsWanted = true;
  resetModels();
  const request = modelsRequest;
  modelsLoading.value = true;
  const result = await settings.listApiModels(apiId, value.value?.type ?? 'chat');
  // The API or type changed while this was loading.
  if (request !== modelsRequest) return;
  modelsLoading.value = false;
  if (!result.ok) {
    modelsError.value = result.error?.message ?? 'Unable to fetch models.';
    return;
  }
  models.value = result.value.models;
  planPays.value = result.value.plan_pays === true;
  // Unsaved changes were made without this list. Opening it changes nothing.
  if (draft.dirty.value) draft.update((prev) => withListedContext(prev, prev));
  // An id typed before the list was there is a picked model too.
  const model = value.value?.model ?? '';
  if (creating.value && model && contextSizeFilled === null) fillFromList(model);
  const count = usableModels.value.length;
  modelsStatus.value = [
    count === 0
      ? 'The API returned no models; type the model id.'
      : `${count} ${count === 1 ? 'model' : 'models'} available.`,
    ...result.value.warnings,
  ].join(' ');
}

/**
 * Fills the context size of a newly picked model. Only the starting value of a
 * new connection and sizes filled here change; one set by hand or saved stays.
 */
function fillContextSize(modelId: string, known: number): void {
  if (noContext.value) return;
  const current = value.value?.context_size ?? null;
  const own =
    !contextSizeTyped &&
    (current === null ||
      current === contextSizeFilled ||
      (creating.value && current === DEFAULT_CONTEXT_SIZE));
  if (!own) {
    contextNote.value =
      known > 0 && current !== null && current < known
        ? `${modelId} takes up to ${known.toLocaleString('en-US')} tokens; your context size is kept.`
        : '';
    return;
  }
  const size = contextFollowsMax && known > 0 ? known : startingContextSize(known);
  applyContextSize(size);
  if (known <= 0) contextNote.value = '';
  else if (size === known) {
    contextNote.value = `Set to the ${size.toLocaleString('en-US')} tokens ${modelId} takes.`;
  } else {
    contextNote.value = `Set to 64k; ${modelId} takes up to ${known.toLocaleString('en-US')} tokens.`;
  }
}

function fillFromList(modelId: string): void {
  const model = listedModel(modelId);
  if (!model) return;
  fillContextSize(model.id, model.context_window ?? 0);
  fillBillingMode(model);
}

/**
 * A model the subscription pays for bills cached tokens in full. Fills that in
 * where nothing was chosen, and takes it back for a model outside the plan.
 */
function fillBillingMode(model: ModelInfoDTO): void {
  const included = planPays.value && model.subscription_included === true;
  if (!included) return clearFilledBillingMode();
  if (!billingFilled.value && connectionScrollCacheValue(value.value?.scroll, 'billing_mode')) return;
  writeBillingMode('subscription');
  billingFilled.value = model.id;
}
function clearFilledBillingMode(): void {
  if (!billingFilled.value) return;
  writeBillingMode('');
  billingFilled.value = '';
}

/** Model max: the size of the chosen model, now and for the next one picked here. */
async function useModelContext(): Promise<void> {
  if (modelLimits.value.window === 0 && models.value.length === 0) await fetchModels();
  const { window } = modelLimits.value;
  if (window === 0) return;
  contextSizeTyped = false;
  contextFollowsMax = true;
  applyContextSize(window);
  contextNote.value = '';
}

function applyContextSize(size: number): void {
  contextSizeFilled = size;
  updateDraft((prev) => ({ ...prev, context_size: size }));
}

function setTokenizer(next: unknown): void {
  updateDraft((prev) => ({ ...prev, tokenizer: asText(next) }));
}

// Typed prompt-cache modes write inside the scroll override at
// `scroll.cache.billing_mode` / `scroll.cache.keepalive`; the unset sentinel
// maps to the empty string in the draft, so the Settings > Scroll value
// applies and no key is sent.
const SCROLL_CACHE_UNSET_VALUE = '__unset__';
const billingModeItems = [
  { label: 'Same as Settings', value: SCROLL_CACHE_UNSET_VALUE },
  ...CONNECTION_SCROLL_CACHE_BILLING_MODES.map((mode) => ({
    label:
      mode === 'subscription'
        ? 'Subscription / credit (subscription)'
        : 'Pay as you go (payg)',
    value: mode,
  })),
];
const billingHelp = computed(() =>
  billingFilled.value
    ? `Set because your subscription includes ${billingFilled.value}. It counts cached tokens in full, so nothing is spent on keeping the cache alive.`
    : 'How this plan charges. A subscription or credit plan that counts cached tokens in full gains nothing from keeping the cache alive, so that is turned off.',
);
const keepaliveItems = [
  { label: 'Same as Settings', value: SCROLL_CACHE_UNSET_VALUE },
  ...CONNECTION_SCROLL_CACHE_KEEPALIVE_MODES.map((mode) => ({
    label: mode === 'off' ? 'Off' : 'Auto',
    value: mode,
  })),
];
function cacheModeSelectValue(raw: string): string {
  return raw.length > 0 ? raw : SCROLL_CACHE_UNSET_VALUE;
}
const billingMode = computed(() =>
  value.value
    ? cacheModeSelectValue(connectionScrollCacheValue(value.value.scroll, 'billing_mode'))
    : SCROLL_CACHE_UNSET_VALUE,
);
const keepaliveMode = computed(() =>
  value.value
    ? cacheModeSelectValue(connectionScrollCacheValue(value.value.scroll, 'keepalive'))
    : SCROLL_CACHE_UNSET_VALUE,
);
function cacheModeDraftValue(next: unknown): string {
  const text = asText(next);
  return text === SCROLL_CACHE_UNSET_VALUE ? '' : text;
}
function setBillingMode(next: unknown): void {
  billingFilled.value = '';
  writeBillingMode(cacheModeDraftValue(next));
}
function writeBillingMode(mode: string): void {
  updateDraft((prev) => ({
    ...prev,
    scroll: setConnectionScrollCacheValue(prev.scroll, 'billing_mode', mode),
  }));
}
function setKeepaliveMode(next: unknown): void {
  updateDraft((prev) => ({
    ...prev,
    scroll: setConnectionScrollCacheValue(prev.scroll, 'keepalive', cacheModeDraftValue(next)),
  }));
}

function setJsonField(
  field: 'options' | 'party' | 'provider_config',
  next: Record<string, unknown> | undefined,
): void {
  updateDraft((prev) => ({ ...prev, [field]: next ?? {} }));
}
function setExtraHeaders(next: Record<string, unknown> | undefined): void {
  updateDraft((prev) => ({
    ...prev,
    extra_headers: (next ?? {}) as Record<string, string>,
  }));
}
function onJsonInvalid(field: ConnectionJsonField, errors: string[]): void {
  jsonValidation.setErrors(field, errors);
}

const apiItems = computed(() => {
  const items: Array<{ label: string; value: string }> = settings.apis.map((api) => ({
    label: apiDisplayName(api),
    value: api.id,
  }));
  const current = value.value?.api_id.trim() ?? '';
  if (current && !items.some((item) => item.value === current)) {
    items.push({ label: `${current} (not found)`, value: current });
  }
  return items;
});
const apisEmpty = computed(() => settings.apisLoaded && settings.apis.length === 0);
const apiHelp = computed(() => {
  if (!apisEmpty.value) return 'The service this model runs on, and the key it uses.';
  return providerShortcut.available
    ? 'An API is the service address and its key. Create one; you come back here with it chosen.'
    : 'No APIs exist yet. Create one in the main window.';
});
const TYPE_ITEMS = [
  { label: 'Chat', value: 'chat' },
  { label: 'Image', value: 'image' },
  { label: 'Speech', value: 'tts' },
  { label: 'Embedding', value: 'embedding' },
];
const typeItems = computed(() => {
  const protocol = apiProtocol(value.value?.api_id ?? '');
  const only = onlyPictures(protocol) ? 'image' : onlyChats(protocol) ? 'chat' : '';
  return only ? TYPE_ITEMS.filter((item) => item.value === only || item.value === value.value?.type) : TYPE_ITEMS;
});
const isSpeech = computed(() => value.value?.type === 'tts');
const isEmbedding = computed(() => value.value?.type === 'embedding');
const noContext = computed(() => hasNoContext(value.value?.type) || pictureProgram.value !== null);
const typeLabel = computed(
  () => TYPE_ITEMS.find((item) => item.value === value.value?.type)?.label ?? 'Chat',
);
const optionsLabel = computed(() => `${typeLabel.value} options (JSON)`);

// Mirrors the server's strict option structs (server/internal/provider/types.go).
const CHAT_OPTION_KEYS =
  'temperature, top_p, top_k, min_p, top_a, max_tokens, max_completion_tokens, frequency_penalty, presence_penalty, repetition_penalty, seed, stop, reasoning, reasoning_effort, thinking, include_reasoning, pdf_input, extra_params';
const IMAGE_OPTION_KEYS =
  'size, width, height, steps, cfg, negative_prompt, seed, n, daily_max, send_avatars, quality, style, response_format, sampler, scheduler, workflow, extra_params';
const SPEECH_OPTION_KEYS = 'voice, response_format, speed, instructions, extra_params';
const optionKeys = computed(() => {
  if (isSpeech.value) return SPEECH_OPTION_KEYS;
  if (isEmbedding.value) return 'min_similarity, extra_params';
  return value.value?.type === 'image' ? IMAGE_OPTION_KEYS : CHAT_OPTION_KEYS;
});
const optionsHelp = computed(
  () =>
    `Accepted keys: ${optionKeys.value}. Unknown keys are rejected on save; put provider-specific ones inside extra_params.`,
);

const cacheIdentityText = computed(() => {
  if (creating.value) return 'Assigned after save';
  const identity = entity.value?.cache_identity?.trim() ?? '';
  return identity.length > 0 ? identity : 'Not assigned';
});

const selectedApi = computed(() => {
  const id = value.value?.api_id.trim() ?? '';
  if (!id) return null;
  return settings.apis.find((api) => api.id === id) ?? null;
});
const effectiveConf = computed(() =>
  effectiveConcurrency(
    selectedApi.value?.max_concurrency ?? null,
    value.value?.max_concurrency ?? null,
  ),
);
const effectiveValue = computed(() =>
  effectiveConf.value.value === null ? '' : String(effectiveConf.value.value),
);

const roleStarLabels = computed<string[]>(() => {
  if (creating.value) return [];
  const id = entityId.value;
  if (!id) return [];
  return assignedRoleLabels(id, settings.effectiveValues);
});

const canSetDefault = computed(
  () =>
    !creating.value &&
    entity.value?.type === 'chat' &&
    settings.defaultConnectionForRole(CHAT_CONNECTION_ROLE) !== entityId.value,
);
const defaultBusy = ref(false);
const defaultError = ref('');

async function setAsDefault(): Promise<void> {
  if (!canSetDefault.value || defaultBusy.value) return;
  defaultBusy.value = true;
  defaultError.value = '';
  const result = await settings.setDefaultChatConnection(entityId.value);
  defaultBusy.value = false;
  if (!result.ok) {
    defaultError.value = result.error?.message ?? 'Unable to set the default connection.';
  }
}

// --- Validation --------------------------------------------------------------

const issues = computed(() =>
  value.value ? validateConnectionDraft(value.value, { apis: settings.apis }) : [],
);
const coreFieldErrors = computed<Record<string, string>>(() => {
  const map: Record<string, string> = {};
  for (const issue of issues.value) {
    if (!(issue.path in map)) map[issue.path] = issue.message;
  }
  return map;
});
const activeNumericErrors = computed<Record<string, string>>(() => {
  const out: Record<string, string> = {};
  if (contextSizeField.error.value) out.context_size = contextSizeField.error.value;
  if (maxConcurrencyField.error.value) out.max_concurrency = maxConcurrencyField.error.value;
  return out;
});
const hasNumericError = computed(() => Object.keys(activeNumericErrors.value).length > 0);
const duplicateDraftError = computed(() =>
  draft.error.value?.code === 'duplicate_name' ? draft.error.value : null,
);

function fieldError(field: string): string {
  // An untouched new form asks for nothing yet.
  if (creating.value && !draft.dirty.value) return '';
  const duplicate = field === 'name' ? (duplicateDraftError.value?.message ?? '') : '';
  return duplicate || activeNumericErrors.value[field] || coreFieldErrors.value[field] || limitError(field);
}

/** Says why the size changed; the size itself is fine, so saving stays open. */
function limitError(field: string): string {
  if (field !== 'context_size' || !contextSizeField.limited.value) return '';
  return contextSizeLimitText(value.value?.model ?? '', modelLimits.value.window);
}

const saveDisabled = computed(
  () =>
    issues.value.length > 0 ||
    budget.form.invalid ||
    jsonValidation.invalid.value ||
    hasNumericError.value ||
    duplicateDraftError.value !== null ||
    draft.saving.value,
);
const footerError = computed(
  () => draft.error.value?.message ?? (jsonValidation.invalid.value ? jsonValidation.footerMessage() : ''),
);
const conflictMessage = computed(() => {
  const conflict = draft.conflict.value;
  return conflict ? { message: conflict.message, current: conflict.current } : null;
});
const destructive = computed(() =>
  creating.value ? undefined : { id: 'delete', label: 'Delete connection' },
);

// --- Test action -------------------------------------------------------------

// A speech connection is tested by hearing it: the saved one says a sentence
// with the voice in the field, so an edited voice needs no save first.
const testSentence = ref('');
const hearBlocked = computed(() => {
  if (entity.value?.type !== 'tts') return 'Save the connection to hear it';
  // Without a voice the saved connection would use its saved one.
  return entity.value.options?.voice && !speechOption('voice') ? 'Save to hear it without a voice' : '';
});
const canHear = computed(() => isSpeech.value && !hearBlocked.value);

async function testSpeech(connectionId: string): Promise<StoreResult<TestConnectionResponse>> {
  const started = performance.now();
  const result = await sound.previewVoice(
    { connectionId, voice: speechOption('voice'), text: testSentence.value },
    { fresh: true },
  );
  if (!result.ok) return result;
  if (!result.value) {
    return { ok: false, error: { code: 'cancelled', message: 'Stopped before the voice was heard.' } };
  }
  return { ok: true, value: { ok: true, latency_ms: performance.now() - started } };
}

const testAction = useConnectionTestAction({
  kind: 'connection',
  entityId,
  creating,
  dirty: computed(() => draft.dirty.value && !canHear.value),
  saving: draft.saving,
  test: (id) => (isSpeech.value ? testSpeech(id) : settings.testConnection(id)),
});
const { testing, disabled: testDisabled, reason: testReason, runTest } = testAction;
const testNote = computed(() => {
  if (testReason.value || !canHear.value || !draft.dirty.value) return testReason.value;
  return 'Unsaved edits other than the voice are not tested.';
});

// --- Footer / delete ---------------------------------------------------------

async function handleSave(): Promise<void> {
  if (saveDisabled.value) return;
  await draft.save();
}

async function handleReload(): Promise<void> {
  if (draft.saving.value) return;
  await draft.reload();
}

async function handleOverwrite(): Promise<void> {
  if (draft.saving.value) return;
  await draft.overwrite();
}

async function handleCancel(): Promise<void> {
  await draft.cancel();
}

const uses = ref<ConnectionUsesResponse | null>(null);
const usesState = ref<'idle' | 'loading' | 'error'>('idle');
const replacement = ref('');
const inUse = computed(
  () => (uses.value?.defaults.length ?? 0) + (uses.value?.chats.length ?? 0) > 0,
);
const replacementItems = computed(() =>
  settings.connections
    .filter((item) => item.type === entity.value?.type && item.id !== entityId.value)
    .map((item) => ({ label: item.name.trim() || item.model || item.id, value: item.id })),
);

async function loadUses(): Promise<void> {
  const id = entityId.value;
  uses.value = null;
  replacement.value = '';
  usesState.value = 'loading';
  const result = await settings.connectionUses(id);
  if (id !== entityId.value) return;
  usesState.value = result.ok ? 'idle' : 'error';
  if (result.ok) uses.value = result.value;
}

const deletion = useConnectionDeleteAction({
  entityId,
  revision: draft.revision,
  blocked: () => {
    if (usesState.value === 'loading') return 'Checking what uses it...';
    if (!inUse.value || replacement.value) return '';
    return replacementItems.value.length > 0
      ? 'Pick the connection they move to.'
      : 'There is no other connection of this type to move them to. Add one first.';
  },
  remove: async (id, expectedRevision) => {
    if (inUse.value && replacement.value) {
      const moved = await settings.replaceConnection(id, replacement.value);
      if (!moved.ok) return moved;
      uses.value = { defaults: [], chats: [] };
    }
    return settings.deleteConnection(id, expectedRevision);
  },
  closeDraft: () => {
    draft.close({ discard: true });
  },
  clearSelection: () => {
    connections.clearSelection();
  },
  doneMessage: 'Connection deleted',
  fallbackMessage: 'Failed to delete connection',
});
const {
  open: deleteOpen,
  busy: deleting,
  error: deleteError,
  confirmDisabled: deleteDisabled,
  disabledReason: deleteDisabledReason,
  request: requestDeleteOpen,
  cancel: cancelDelete,
  onOpen: onDeleteOpen,
  confirm: confirmDelete,
} = deletion;

function requestDelete(): void {
  if (requestDeleteOpen()) void loadUses();
}

const deleteMessage = computed(() => {
  const label = value.value?.name.trim() || entityId.value || 'Connection';
  return `Delete connection "${label}"? This cannot be undone.`;
});
</script>

<template>
  <EntityEditorShell
    kind="connection"
    :title="title"
    :load-state="loadState"
    :load-error="loadError"
    :missing-text="missingText"
    :dirty="draft.dirty.value"
    :saving="draft.saving.value"
    :save-disabled="saveDisabled"
    :stale="draft.stale.value"
    :error="footerError"
    :conflict="conflictMessage"
    :destructive="destructive"
    @save="handleSave"
    @cancel="handleCancel"
    @reload="handleReload"
    @overwrite="handleOverwrite"
    @destructive="requestDelete"
    @retry-load="retryLoad"
  >
    <template #footer-actions>
      <TestAction
        :label="isSpeech ? 'Test (paid call)' : 'Test'"
        :testing="testing"
        :disabled="testDisabled"
        :note="testNote"
        @run="runTest"
      />
    </template>

    <template v-slot:default>
      <div
        v-if="value"
        data-connection-editor
        :data-connection-id="entityId"
        class="flex min-w-0 flex-col gap-4"
      >
        <form class="flex min-w-0 flex-col gap-4" novalidate @submit.prevent="handleSave">
          <SectionGroup id="connection">
          <SectionToggles class="-mb-2 justify-end" />
          <FormSection
            title="Basics"
            body-class="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] items-start gap-x-6 gap-y-3"
          >

            <FormField label="Name" help="Shown wherever a connection is picked." name="name" required
              :error="fieldError('name') || undefined">
              <UInput
                data-connection-name
                :model-value="value.name"
                placeholder="Connection name"
                class="w-full"
                @update:model-value="setName"
              />
              <template #error v-if="fieldError('name')">
                <p
                  data-connection-field-error="name"
                  class="m-0 text-xs text-error"
                  role="alert"
                >
                  {{ fieldError('name') }}
                </p>
              </template>
            </FormField>
            <FormField
              label="API endpoint"
              name="api_id"
              required
              :help="apiHelp"
              :error="fieldError('api_id') || undefined">
              <div class="flex min-w-0 items-center gap-2">
                <USelectMenu
                  data-connection-api-id
                  value-key="value"
                  :items="apiItems"
                  :model-value="value.api_id || undefined"
                  :disabled="apisEmpty"
                  :placeholder="apisEmpty ? 'No APIs yet' : 'Select an API'"
                  aria-label="API endpoint"
                  class="min-w-0 flex-1"
                  @update:model-value="setApiId"
                />
                <UButton
                  v-if="providerShortcut.available"
                  data-connection-create-api
                  type="button"
                  label="Create API"
                  :icon="icons.plus"
                  :color="apisEmpty ? 'primary' : 'neutral'"
                  :variant="apisEmpty ? 'solid' : 'outline'"
                  class="touch-target shrink-0"
                  @click="providerShortcut.create('api')"
                />
              </div>
              <template #error v-if="fieldError('api_id')">
                <p
                  data-connection-field-error="api_id"
                  class="m-0 text-xs text-error"
                  role="alert"
                >
                  {{ fieldError('api_id') }}
                </p>
              </template>
            </FormField>
            <FormField
              label="Type"
              name="type"
              required
              help="What the model makes: text, pictures or speech. The options below follow it."
              :error="fieldError('type') || undefined">
              <USelect
                data-connection-type
                :items="typeItems"
                :model-value="value.type"
                aria-label="Connection type"
                class="w-full max-w-48"
                @update:model-value="setType"
              />
              <template #error v-if="fieldError('type')">
                <p
                  data-connection-field-error="type"
                  class="m-0 text-xs text-error"
                  role="alert"
                >
                  {{ fieldError('type') }}
                </p>
              </template>
            </FormField>
            <FormField label="Model" help="The model's id at the service. The list comes from the service; you can also type an id." name="model" required
              :error="fieldError('model') || undefined">
              <div class="flex min-w-0 items-center gap-2">
                <UInputMenu
                  data-connection-model
                  mode="autocomplete"
                  :model-value="value.model"
                  :items="modelItems"
                  value-key="value"
                  ignore-filter
                  open-on-click
                  :loading="modelsLoading"
                  placeholder="Search or type a model id"
                  class="min-w-0 flex-1"
                  @update:open="onModelMenuOpen"
                  @update:model-value="setModel"
                >
                  <template #empty>{{ modelsEmptyText }}</template>
                  <template #item-description="{ item }">
                    {{ item.description }}
                    <span v-if="item.cost" data-model-cost class="block truncate" :title="item.cost">{{ item.cost }}</span>
                  </template>
                </UInputMenu>
                <UButton
                  data-connection-fetch-models
                  type="button"
                  :icon="icons.refreshCw"
                  aria-label="Fetch models"
                  title="Read the model list again"
                  color="neutral"
                  variant="outline"
                  square
                  class="touch-target touch-square shrink-0 justify-center"
                  :loading="modelsLoading"
                  :disabled="!value.api_id.trim()"
                  @click="fetchModels"
                />
              </div>
              <p v-if="chosenModel && modelCostText(chosenModel)" data-connection-model-cost class="m-0 mt-1 text-xs text-muted">
                {{ modelCostText(chosenModel) }}
              </p>
              <ModelListControls
                v-model:sort="modelSort"
                v-model:included="modelsIncluded"
                :models="models"
              />
              <p
                v-if="modelsStatus"
                data-connection-models-status
                class="mt-1 text-xs text-muted"
                role="status"
              >
                {{ modelsStatus }}
              </p>
              <p
                v-if="modelsError"
                data-connection-models-error
                class="mt-1 text-xs text-error"
                role="alert"
              >
                {{ modelsError }}
              </p>
              <template #error v-if="fieldError('model')">
                <p
                  data-connection-field-error="model"
                  class="m-0 text-xs text-error"
                  role="alert"
                >
                  {{ fieldError('model') }}
                </p>
              </template>
            </FormField>
            <UpstreamFields
              v-if="router"
              :router="router"
              :api-id="value.api_id"
              :model="value.model"
              :model-value="value.provider_config"
              @update:model-value="(next) => setJsonField('provider_config', next)"
            />
            <FormField
              v-if="value.type === 'chat' && !planned"
              label="Response size"
              name="max_tokens"
              :help="replyHelp"
            >
              <UInputNumber
                data-connection-max-tokens
                :model-value="replyLimit"
                :min="1"
                :step="256"
                :step-snapping="false"
                placeholder="No limit"
                aria-label="Response size"
                class="w-full max-w-56"
                @update:model-value="(next) => setOption('max_tokens', next ?? null)"
              />
              <NumberPicks
                label="Response size"
                :model-value="replyLimit"
                :picks="replyPicks"
                class="mt-1.5"
                @update:model-value="(next) => setOption('max_tokens', next)"
              />
            </FormField>
            <FormField
              v-if="value.type === 'chat' && effortItems.length"
              label="Reasoning effort"
              name="reasoning_effort"
              help="How long the model thinks before it answers. The levels are the ones the provider lists for this model."
            >
              <USelect
                data-connection-reasoning-effort
                :items="effortItems"
                :model-value="reasoningEffort"
                aria-label="Reasoning effort"
                class="w-full max-w-56"
                @update:model-value="(next) => setOption('reasoning_effort', next === 'default' ? null : String(next))"
              />
            </FormField>
            <FormField
              v-if="value.type === 'chat'"
              label="PDF files"
              name="pdf_input"
              help="Whether scanned PDF pages can be sent to this model as they are, in guided lorebooks. Automatic goes by the provider and the model list: OpenRouter takes them, elsewhere the model list says, and local models do not."
            >
              <USelect
                data-connection-pdf-input
                :items="PDF_INPUT_ITEMS"
                :model-value="pdfInput"
                aria-label="PDF files"
                class="w-full max-w-56"
                @update:model-value="(next) => setOption('pdf_input', next === 'auto' ? null : String(next))"
              />
            </FormField>
          </FormSection>

          <FormSection
            v-if="!noContext"
            title="Context"
            data-connection-context
            body-class="@container flex min-w-0 flex-col gap-3"
          >
            <FormField
              label="Context size"
              name="context_size"
              required
              :help="contextSizeHelp"
              :note="contextSizeNote"
              :error="fieldError('context_size') || undefined"
            >
              <UInput
                data-connection-context-size
                type="text"
                inputmode="numeric"
                :model-value="contextSizeField.text.value"
                class="w-full max-w-40"
                @update:model-value="contextSizeField.onInput"
                @change="contextSizeField.onCommit"
              />
              <NumberPicks
                label="Context size"
                :model-value="contextIsMax ? undefined : value.context_size"
                :picks="contextSizePicks"
                class="mt-1.5"
                @update:model-value="contextSizeField.onInput"
              >
                <UButton
                  type="button"
                  data-connection-context-max
                  label="Model max"
                  :title="modelMaxTitle"
                  :aria-pressed="contextIsMax ? 'true' : 'false'"
                  size="xs"
                  :color="contextIsMax ? 'primary' : 'neutral'"
                  :variant="contextIsMax ? 'soft' : 'outline'"
                  class="touch-target touch-square justify-center px-1.5"
                  :loading="modelsLoading"
                  :disabled="modelMaxUnavailable"
                  @click="useModelContext"
                />
              </NumberPicks>
              <p v-if="value.type === 'chat'" data-connection-context-advice class="m-0 mt-1.5 text-xs text-muted">
                {{ contextSizeAdvice(contextSize) }}
              </p>
              <template #error v-if="fieldError('context_size')">
                <p data-connection-field-error="context_size" class="m-0 text-xs text-error" role="alert">
                  {{ fieldError('context_size') }}
                </p>
              </template>
            </FormField>
            <ScrollBudgetFields
              v-if="value.type === 'chat'"
              :form="budget.form"
              :defs="budget.defs"
              :window-tokens="contextSize"
              @reset="budget.form.resetField"
            >
              <div
                data-connection-budget-source
                class="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted"
              >
                <span>{{ budgetSource }}</span>
                <UButton
                  v-if="!budget.form.isDefault"
                  data-connection-budget-clear
                  type="button"
                  label="Use current default"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  class="touch-target"
                  @click="budget.form.useDefaults()"
                />
                <span>Lore and recall sizes belong to the chat.</span>
              </div>
            </ScrollBudgetFields>
          </FormSection>

          <PictureFields
            v-if="isImage"
            :program="pictureProgram"
            :api-id="value.api_id"
            :model="value.model"
            :options="value.options"
            @set="setOptions"
            @workflow="setWorkflow"
          >
            <FormField
              label="Automatic pictures: most in a day"
              name="daily_max"
              help="Once this many pictures were made today, chats go on without automatic ones. Pictures you ask for yourself always work, and count too. Empty sets no limit."
            >
              <UInputNumber
                data-connection-daily-max
                :model-value="dailyMax"
                :min="1"
                placeholder="No limit"
                aria-label="Automatic pictures: most in a day"
                class="w-full max-w-40"
                @update:model-value="(next) => setOption('daily_max', next ?? null)"
              />
              <p v-if="imagesToday !== null" data-connection-images-today class="m-0 mt-1 text-xs text-muted">
                Made today: {{ imagesToday }}
              </p>
            </FormField>
            <FormField
              v-if="referenceHelp"
              label="Reference pictures"
              name="send_avatars"
              :help="`Sends the avatars of the characters a prompt names along with it, so they look like themselves in every picture. ${referenceHelp} The dialog for a picture shows whose avatars go along and lets you leave some out.`"
            >
              <USwitch
                data-connection-send-avatars
                :model-value="value.options.send_avatars === true"
                label="Send avatars along"
                @update:model-value="(next) => setOption('send_avatars', next || null)"
              />
            </FormField>
          </PictureFields>

          <FormSection
            v-if="isEmbedding"
            title="Embedding"
            data-connection-embedding
            body-class="flex min-w-0 flex-wrap items-start gap-x-6 gap-y-3"
          >
            <FormField
              label="Lowest similarity"
              name="min_similarity"
              help="How alike a message and a lore entry must be, from 0 to 1. Raise it when unrelated lore appears, lower it when lore is missed. Empty uses 0.4."
            >
              <UInputNumber
                data-connection-min-similarity
                :model-value="minSimilarity"
                :min="0"
                :max="1"
                :step="0.01"
                :step-snapping="false"
                placeholder="0.4"
                aria-label="Lowest similarity"
                class="w-full max-w-40"
                @update:model-value="(next) => setOption('min_similarity', next ?? null)"
              />
            </FormField>
          </FormSection>

          <FormSection
            v-if="isSpeech"
            title="Speech"
            data-connection-speech
            body-class="flex min-w-0 flex-wrap items-start gap-x-6 gap-y-3"
          >
            <FormField label="Voice" name="voice" help="Name from the speech service.">
              <VoiceField
                data-connection-voice
                class="w-60"
                :connection-id="entityId"
                :api-id="value.api_id"
                :model="value.model"
                :model-value="speechOption('voice')"
                :text="testSentence"
                :unavailable="hearBlocked"
                placeholder="Voice name"
                @update:model-value="(next) => setOption('voice', next.trim())"
              />
            </FormField>
            <FormField label="Test sentence" name="test_sentence" help="Said by Test; not saved.">
              <UInput
                v-model="testSentence"
                data-connection-test-sentence
                maxlength="300"
                placeholder="A short sample"
                class="w-60"
              />
            </FormField>
            <FormField label="Speed" help="1 is normal, 2 twice as fast." name="speed">
              <UInputNumber
                data-connection-speed
                :model-value="speechSpeed"
                :min="0.25"
                :max="4"
                :step="0.05"
                :step-snapping="false"
                placeholder="1"
                aria-label="Speed"
                class="w-32"
                @update:model-value="(next) => setOption('speed', next ?? null)"
              />
            </FormField>
            <FormField label="Audio format" help="mp3 plays everywhere. Change it only when the service does not offer it." name="response_format">
              <USelect
                data-connection-audio-format
                :items="AUDIO_FORMAT_ITEMS"
                :model-value="speechOption('response_format') || 'mp3'"
                aria-label="Audio format"
                class="w-40"
                @update:model-value="(next) => setOption('response_format', next === 'mp3' ? null : next)"
              />
            </FormField>
            <FormField
              label="Instructions"
              name="instructions"
              help="How to speak, for models that take directions."
              class="min-w-0 basis-80"
            >
              <UTextarea
                data-connection-instructions
                :model-value="speechOption('instructions')"
                :rows="1"
                autoresize
                placeholder="Calm, a little tired"
                class="w-full"
                @update:model-value="(next) => setOption('instructions', asText(next))"
              />
            </FormField>
          </FormSection>

          <FormSection
            title="Advanced"
            data-connection-advanced
            closed
            summary="Parallel requests, tokenizer, caching, provider options, headers"
            body-class="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,22rem),1fr))] items-start gap-x-6 gap-y-3"
          >
            <FormField
              label="Requests at once"
              name="max_concurrency"
              help="The most requests sent at the same time on this connection. Empty sets no limit: the app slows down by itself when the service refuses. With 1, party members reply in order and each sees the replies before it."
              :error="fieldError('max_concurrency') || undefined">
              <UInput
                data-connection-max-concurrency
                type="text"
                inputmode="numeric"
                :model-value="maxConcurrencyField.text.value"
                placeholder="No limit"
                class="w-full max-w-40"
                @update:model-value="maxConcurrencyField.onInput"
              />
              <template #error v-if="fieldError('max_concurrency')">
                <p
                  data-connection-field-error="max_concurrency"
                  class="m-0 text-xs text-error"
                  role="alert"
                >
                  {{ fieldError('max_concurrency') }}
                </p>
              </template>
            </FormField>
            <div class="flex min-w-0 flex-col gap-1">
              <span class="text-sm font-medium text-highlighted">Effective concurrency</span>
              <p
                data-connection-effective-concurrency
                :data-value="effectiveValue"
                :data-source="effectiveConf.source"
                class="text-sm text-default"
              >
                {{ effectiveConf.label }}
              </p>
              <p class="text-xs text-muted">
                The lower of this limit and the one of the API.
              </p>
            </div>
            <div class="flex min-w-0 flex-col gap-1">
              <FormField
                :label="optionsLabel"
                name="options"
                :help="optionsHelp"
                :error="fieldError('options') || undefined">
                <ObjectJsonField
                  field-key="options"
                  :aria-label="optionsLabel"
                  :model-value="value.options"
                  @update:model-value="(next) => setJsonField('options', next)"
                  @update:invalid="(errors) => onJsonInvalid('options', errors)"
                />
                <template #error v-if="fieldError('options')">
                  <p
                    data-connection-field-error="options"
                    class="m-0 text-xs text-error"
                    role="alert"
                  >
                    {{ fieldError('options') }}
                  </p>
                </template>
              </FormField>
              </div>

            <FormField
              v-if="!noContext"
              label="Tokenizer"
              name="tokenizer"
              help="Counts tokens for the budget. Blank picks one for the model."
              :error="fieldError('tokenizer') || undefined"
            >
              <UInput
                data-connection-tokenizer
                :model-value="value.tokenizer"
                placeholder="Automatic"
                class="w-full max-w-64"
                @update:model-value="setTokenizer"
              />
              <template #error v-if="fieldError('tokenizer')">
                <p data-connection-field-error="tokenizer" class="m-0 text-xs text-error" role="alert">
                  {{ fieldError('tokenizer') }}
                </p>
              </template>
            </FormField>
            <FieldGroup
              v-if="value.type === 'chat'"
              title="Caching"
              :fields="2 + cacheDefs.length"
              :hint="cacheHint"
              class="col-span-full"
              data-connection-cache-fields
            >
              <FormField
                label="Billing mode"
                name="scroll.cache.billing_mode"
                :help="billingHelp"
                :error="fieldError('scroll.cache.billing_mode') || undefined">
                <USelect
                  data-connection-billing-mode
                  :items="billingModeItems"
                  :model-value="billingMode"
                  aria-label="Connection billing mode"
                  class="w-full max-w-64"
                  @update:model-value="setBillingMode"
                />
                <template #error v-if="fieldError('scroll.cache.billing_mode')">
                  <p
                    data-connection-field-error="scroll.cache.billing_mode"
                    class="m-0 text-xs text-error"
                    role="alert"
                  >
                    {{ fieldError('scroll.cache.billing_mode') }}
                  </p>
                </template>
              </FormField>
              <FormField
                label="Cache keepalive"
                group-label="Keepalive"
                name="scroll.cache.keepalive"
                help="Auto sends small calls that keep the provider's cache from expiring while you write. Off sends none."
                :error="fieldError('scroll.cache.keepalive') || undefined">
                <USelect
                  data-connection-keepalive
                  :items="keepaliveItems"
                  :model-value="keepaliveMode"
                  aria-label="Connection cache keepalive"
                  class="w-full max-w-64"
                  @update:model-value="setKeepaliveMode"
                />
                <template #error v-if="fieldError('scroll.cache.keepalive')">
                  <p
                    data-connection-field-error="scroll.cache.keepalive"
                    class="m-0 text-xs text-error"
                    role="alert"
                  >
                    {{ fieldError('scroll.cache.keepalive') }}
                  </p>
                </template>
              </FormField>
              <ConfigField
                v-for="def in cacheDefs"
                :key="def.path"
                :form="budget.form"
                :path="def.path"
                :label="def.label"
                :group-label="def.groupLabel"
                :help="def.help"
                inline
                @reset="budget.form.resetField(def.path)"
              >
                <ConfigFieldControl :form="budget.form" :def="def" :min="def.min" :max="def.max" />
              </ConfigField>
            </FieldGroup>

            <div v-if="!noContext" class="flex min-w-0 flex-col gap-1">
              <FormField
                label="Party (JSON)"
                name="party"
                help="Extra options for party replies, as stored."
                :error="fieldError('party') || undefined">
                <ObjectJsonField
                  field-key="party"
                  aria-label="Party JSON"
                  :model-value="value.party"
                  @update:model-value="(next) => setJsonField('party', next)"
                  @update:invalid="(errors) => onJsonInvalid('party', errors)"
                />
                <template #error v-if="fieldError('party')">
                  <p
                    data-connection-field-error="party"
                    class="m-0 text-xs text-error"
                    role="alert"
                  >
                    {{ fieldError('party') }}
                  </p>
                </template>
              </FormField>
              </div>

            <div class="flex min-w-0 flex-col gap-1">
              <FormField
                label="Provider routing (JSON)"
                name="provider_config"
                help="Which upstream providers a routing service such as OpenRouter may use, as stored, for what the form does not offer: several in allow leave the order to the service. Providers are easier to pick under Model."
                :error="fieldError('provider_config') || undefined">
                <ObjectJsonField
                  field-key="provider_config"
                  aria-label="Provider routing JSON"
                  :model-value="value.provider_config"
                  @update:model-value="(next) => setJsonField('provider_config', next)"
                  @update:invalid="(errors) => onJsonInvalid('provider_config', errors)"
                />
                <template #error v-if="fieldError('provider_config')">
                  <p
                    data-connection-field-error="provider_config"
                    class="m-0 text-xs text-error"
                    role="alert"
                  >
                    {{ fieldError('provider_config') }}
                  </p>
                </template>
              </FormField>
              </div>

            <div class="flex min-w-0 flex-col gap-1">
              <FormField
                label="Extra headers (JSON)"
                name="extra_headers"
                help="JSON object mapping header names to string values."
                :error="fieldError('extra_headers') || undefined">
                <ObjectJsonField
                  field-key="extra_headers"
                  aria-label="Connection extra headers JSON"
                  :model-value="value.extra_headers"
                  @update:model-value="setExtraHeaders"
                  @update:invalid="(errors) => onJsonInvalid('extra_headers', errors)"
                />
                <template #error v-if="fieldError('extra_headers')">
                  <p
                    data-connection-field-error="extra_headers"
                    class="m-0 text-xs text-error"
                    role="alert"
                  >
                    {{ fieldError('extra_headers') }}
                  </p>
                </template>
              </FormField>
              </div>
          </FormSection>

          <FormSection
            title="Use and status"
            closed
            :summary="roleStarLabels.length > 0 ? `Default for ${roleStarLabels.join(', ')}` : 'Not a default'"
            body-class="flex min-w-0 flex-col gap-3"
          >
            <div class="flex min-w-0 flex-col gap-1">
              <span class="text-sm font-medium text-highlighted">Cache identity</span>
              <p
                data-connection-cache-identity
                class="break-all font-mono text-sm text-default"
              >
                {{ cacheIdentityText }}
              </p>
              <p class="text-xs text-muted">Connections with the same identity share the provider's prompt cache.</p>
            </div>
            <div data-connection-role-stars class="flex min-w-0 flex-col gap-1">
              <span class="text-sm font-medium text-highlighted">Default roles</span>
              <p
                v-if="creating || roleStarLabels.length === 0"
                data-connection-role-stars-empty
                class="text-xs text-muted"
              >
                No default roles
              </p>
              <div v-else class="flex flex-wrap gap-1">
                <UBadge
                  v-for="label in roleStarLabels"
                  :key="label"
                  color="neutral"
                  variant="subtle"
                  size="sm"
                >
                  {{ label }}
                </UBadge>
              </div>
              <UButton
                v-if="canSetDefault"
                data-connection-set-default
                type="button"
                label="Use as default chat connection"
                size="sm"
                color="neutral"
                variant="outline"
                class="touch-target self-start"
                :loading="defaultBusy"
                @click="setAsDefault"
              />
              <p v-if="defaultError" class="m-0 text-xs text-error" role="alert">
                {{ defaultError }}
              </p>
            </div>
          </FormSection>
          </SectionGroup>
        </form>
      </div>
    </template>
  </EntityEditorShell>

  <ConfirmDialog
    :open="deleteOpen"
    title="Delete connection"
    :message="deleteMessage"
    :confirm-label="inUse ? 'Move and delete' : 'Delete'"
    :busy="deleting"
    :error="deleteError"
    :confirm-disabled="deleteDisabled"
    :confirm-disabled-reason="deleteDisabledReason"
    destructive
    @update:open="onDeleteOpen"
    @confirm="confirmDelete"
    @cancel="cancelDelete"
  >
    <ConnectionUsesFields
      v-if="uses && inUse"
      v-model="replacement"
      :uses="uses"
      :items="replacementItems"
      :disabled="deleting"
    />
    <p v-else-if="usesState === 'error'" class="m-0 text-sm text-muted">
      What uses it could not be read. Deleting fails while something does.
    </p>
  </ConfirmDialog>
</template>
