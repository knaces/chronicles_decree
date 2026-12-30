<script setup lang="ts">
// Shared entry editor foundation: one form for lorebook entries, character
// sheet blocks, and starred entries. Pure model/validation lives in
// `composables/entry-form.ts`; this component owns only local draft state,
// Form/JSON view, inline UX validation, and the minimal dirty guard
// (Save/Discard/Stay). Parent owns persistence: emits `save` with normalized
// `{key, spec}` and `cancel`; props are never mutated and no store/route/network
// access happens here. `change` streams every user edit (normalized) so a host
// can mirror it into its own draft; `baseline` is then the saved snapshot that
// dirtiness is measured against. `embedded` hosts own Save/Cancel entirely.
// An incoming `value` is adopted only when it really differs, never just
// because a parent re-rendered with a fresh object.
import WithHelp from '@/components/container/WithHelp.vue';
import TokenCount from '@/components/tokens/TokenCount.vue';
import { computed, nextTick, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCheckbox from '@nuxt/ui/components/Checkbox.vue';
import FieldGroup from '@/components/container/FieldGroup.vue';
import TriggerStep from '@/components/container/TriggerStep.vue';
import { TRIGGER_ICONS } from '@/composables/trigger-icons';
import TagListInput from '@/components/library/editors/TagListInput.vue';
import { LONG_TEXT_PROPS, NOTE_PROPS } from '@/components/library/editors/editor-helpers';
import FormField from '@/components/container/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import UTabs from '@nuxt/ui/components/Tabs.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import FormFooter from '@/components/container/FormFooter.vue';
import CompressReview from './CompressReview.vue';
import CompressUnavailable from './CompressUnavailable.vue';
import { useUnfinishedText } from '@/composables/use-unfinished-text';
import { useManualCompression } from '@/stores';
import {
  detectPlatform,
  shortcutBlocked,
  shortcutKeys,
} from '@/app/hotkeys';
import { cloneValue } from '@/shared/json';
import {
  IGNORE_BUDGET_HELP,
  IGNORE_BUDGET_LABEL,
  LORE_SURFACES,
  WORD_ORDER_HELP,
  WORD_ORDER_LABEL,
  WORD_ORDER_OPTIONS,
  entryComesAndGoes,
  entryFormDirty,
  entryJoinSentence,
  entryFormOutput,
  entryHasNoTrigger,
  entryIsSecret,
  entryRecordsDirty,
  normalizeLoreSpec,
  parseSpecJson,
  readWordOrder,
  specToJson,
  validateEntryForm,
} from '@/composables/entry-form';
import type {
  EntryEditorOutput,
  EntryEditorValue,
  EntryVariant,
  LoreSpecValue,
  LoreSurface,
  LoreTurnType,
  SpecJsonParseResult,
} from '@/composables/entry-form';

type EditorMode = 'form' | 'json';
type ScopeBooleanField = 'chat' | 'instructions' | 'active_party';
type TriggerName = 'cadence' | 'keywords' | 'probability';

const props = withDefaults(
  defineProps<{
    value: EntryEditorValue;
    variant: EntryVariant;
    readonly?: boolean;
    /** The host is saving: no second save and no discard until it is done. */
    saving?: boolean;
    footerTarget?: HTMLElement | null;
    baseline?: EntryEditorValue;
    embedded?: boolean;
    /** The embedding host saves by itself. */
    selfSaving?: boolean;
    saveLabel?: string;
    /** The host names the block itself, so there is no name to type. */
    unnamed?: boolean;
    /** The host has the name, the text and the switch; only the settings show. */
    settingsOnly?: boolean;
    /** The entry is about one character, so it can be kept to that character's own replies. */
    ofCharacter?: boolean;
    /** What the Triggers enabled switch does here, when that is more than for any entry. */
    enabledHelp?: string;
  }>(),
  {
    readonly: false,
    saving: false,
    footerTarget: null,
    baseline: undefined,
    embedded: false,
    saveLabel: undefined,
    enabledHelp: 'Off: nothing triggers this entry, so it never joins the story. Its settings are kept.',
  },
);

const emit = defineEmits<{
  save: [EntryEditorOutput];
  cancel: [];
  change: [EntryEditorOutput];
}>();

const HELP = {
  key: 'Names the entry in lists. The AI does not read it.',
  ignoreBudget: IGNORE_BUDGET_HELP,
  priority: 'Which entries win when lore space runs out, and their order in the prompt. Lower comes first. 1000 is normal.',
  transient:
    'Sent fresh at the end of the prompt on each turn it joins, instead of staying in the part the provider can reuse. Use it for facts that change often.',
  surfaces:
    'Which replies get the entry: the one written for you, those of party members, or the universe reacting to them. Nothing ticked means all.',
  cadence: 'Joins every so many universe replies, whatever is said. The greeting counts as the first.',
  every: '1 is every turn: the entry is always there. 3 is the greeting and then every third reply.',
  secret:
    "Only the AI's reply as this character gets it: not the story, other members, world turns, suggestions or summaries. It is left out too when one call writes for several members.",
  keywords: 'Joins when any one of the keywords comes up in a scanned message, as a whole word. Plurals count too: "sword" finds "swords".',
  relevance:
    'Also joins when the last few messages are about what the entry says, even if no keyword is written there. It needs two telling words in common with them, or one from the name or keywords, and only takes lore room that other entries left. Where matching by meaning is set up, other words for the same thing count too.',
  scan: 'Where the keywords are looked for. Chat is the usual choice.',
  turnType: 'Whose chat messages are scanned.',
  matchTurns: 'How many of the latest messages are scanned. More finds older mentions, and keeps the entry in longer.',
  matchTokens: 'When those messages are shorter than this, the scan goes further back until it has read this many tokens.',
  fuzzy: 'Also accepts a keyword misspelled by one letter, from five letters on, and by two from ten. The first letter must be right.',
  probability: 'Joins by chance, rolled once each turn. An entry that joins this way is transient.',
  chance: '100 always joins, 0 never joins by chance.',
  gate:
    'Last: rolled only when nothing above brought the entry in. First: rolled before the other triggers, and the entry stays out when the roll fails.',
  recursion: 'Entries that joined are scanned too, so one of them can bring this one in by mentioning a keyword. A keyword of several words must then be there as an exact phrase.',
  recursionMax:
    'How long the chain may be. 1: an entry that joined mentions a keyword. 2: that entry may itself have joined by recursion.',
  recursionOnly:
    'Keywords in the chat no longer count, only those in other entries, from this depth on. Cannot be combined with cadence or probability.',
  sticky: 'Once it joined, the entry stays for more turns, triggered or not. Triggering again meanwhile does not make it longer.',
  stickyTurns: 'Turns the entry stays after the one it joined on. A turn is one universe reply.',
  cooldown:
    'After the entry joined, and after the turns it stays, nothing brings it in for a while and no chance is rolled. Then only something new does: words from before or during the wait do not count.',
  cooldownTurns: 'Turns the entry stays out. A turn is one universe reply.',
} as const;

const isReadonly = computed(() => props.readonly === true);
const platform = detectPlatform();
const saveKeys = shortcutKeys('editor.save');
const escapeKeys = shortcutKeys('editor.escape');

const initialSpec = normalizeLoreSpec(props.value.spec, props.variant);
const draftKey = ref(typeof props.value.key === 'string' ? props.value.key : '');
const draftSpec = ref<LoreSpecValue>(initialSpec);
const form = ref<HTMLFormElement | null>(null);
const mode = ref<EditorMode>('form');
const jsonText = ref(specToJson(initialSpec));
const guardOpen = ref(false);
const compressing = ref(false);
const manualCompression = useManualCompression();

const surfaceOptions: { label: string; value: LoreSurface }[] = [
  { label: 'Reply to you', value: 'user' },
  { label: 'Party members', value: 'party' },
  { label: 'Universe reactions', value: 'universe' },
];
const scopeOptions: { label: string; field: ScopeBooleanField }[] = [
  { label: 'Chat', field: 'chat' },
  { label: 'Instructions', field: 'instructions' },
  { label: 'Active party', field: 'active_party' },
];
const turnTypeItems: { label: string; value: LoreTurnType }[] = [
  { label: 'You', value: 'user' },
  { label: 'Universe', value: 'universe' },
  { label: 'Everyone', value: 'any' },
];
const rollItems = [
  { label: 'Last', value: 'last' },
  { label: 'First', value: 'first' },
];
const modeItems: { label: string; value: EditorMode }[] = [
  { label: 'Form', value: 'form' },
  { label: 'JSON', value: 'json' },
];

const jsonParse = computed<SpecJsonParseResult | null>(() =>
  mode.value === 'json' ? parseSpecJson(jsonText.value, props.variant) : null,
);
const jsonErrors = computed<string[]>(() => {
  const parsed = jsonParse.value;
  return parsed && !parsed.ok ? parsed.errors : [];
});
/** Invalid text never reaches the draft, so leaving would lose it. */
const unfinished = computed(() => jsonErrors.value.length > 0);
useUnfinishedText(() =>
  unfinished.value && !isReadonly.value
    ? 'The JSON of an entry is not valid yet. Stay to fix it, or discard it.'
    : '',
);
const effectiveSpec = computed<LoreSpecValue>(() => {
  if (mode.value === 'json') {
    const parsed = jsonParse.value;
    if (parsed && parsed.ok) return parsed.spec;
  }
  return draftSpec.value;
});

const formErrors = computed(() =>
  validateEntryForm({ key: draftKey.value, spec: effectiveSpec.value }, props.variant),
);
const saveOutput = computed<EntryEditorOutput>(() =>
  entryFormOutput({ key: draftKey.value, spec: effectiveSpec.value }, props.variant),
);
const dirty = computed(() =>
  entryRecordsDirty(saveOutput.value, props.baseline ?? props.value, props.variant),
);
const canSave = computed(
  () =>
    !isReadonly.value &&
    !props.saving &&
    dirty.value &&
    Object.keys(formErrors.value).length === 0 &&
    (mode.value !== 'json' || jsonParse.value?.ok === true),
);

const descriptionLabel = computed(() =>
  props.variant === 'character-block' ? 'Text' : 'Content',
);
const descriptionHelp = computed(() =>
  props.variant === 'character-block'
    ? 'Goes into the prompt as written. Left empty, it is skipped.'
    : 'Goes into the prompt as written. Short facts work best.',
);
const keywords = computed(() => effectiveSpec.value.match.keyword.list);
/** The keyword trigger was switched on and has no keyword yet. */
const keywordsStarted = ref(false);
/** What switching the keyword trigger off took away, so switching it on brings it back. */
const removedKeywords = ref<string[]>([]);
const gated = computed(() => effectiveSpec.value.probability_gate === true);
/** Sticky and cooldown have no say on ordinary lore, so they show only on the rest. */
const comesAndGoes = computed(() => entryComesAndGoes(effectiveSpec.value));
const onlyByRecursion = computed(() => effectiveSpec.value.scope.recursion_only > 0);
const byRelevance = computed(() => effectiveSpec.value.match.relevance === true);
/** What switching the keyword trigger off took away of relevance. */
const removedRelevance = ref(false);

const on = computed(() => {
  const { on_turn_count: every, probability, scope, sticky, cooldown } = effectiveSpec.value;
  return {
    cadence: Boolean(every),
    keywords: keywords.value.length > 0 || byRelevance.value || keywordsStarted.value,
    probability: probability !== undefined,
    // Without other entries among the scanned text there is nothing to recurse into.
    recursion: scope.recursion_max > 0 && (scope.lorebooks || onlyByRecursion.value),
    sticky: Boolean(sticky),
    cooldown: Boolean(cooldown),
  };
});
/** The triggers in the order the server checks them. */
const triggers = computed<TriggerName[]>(() => {
  const order: TriggerName[] = gated.value
    ? ['probability', 'cadence', 'keywords']
    : ['cadence', 'keywords', 'probability'];
  // The other two cannot be combined with "only by recursion".
  return onlyByRecursion.value ? order.filter((name) => name === 'keywords' || on.value[name]) : order;
});
/** Switched off as a whole there is nothing to set, but an error stays in sight. */
const showTriggers = computed(() => effectiveSpec.value.enabled || Object.keys(formErrors.value).length > 0);
const noTrigger = computed(() => entryHasNoTrigger(effectiveSpec.value));
const secret = computed(() => entryIsSecret(effectiveSpec.value));
const joinSentence = computed(() => entryJoinSentence(effectiveSpec.value));
const orderNote = computed(() => {
  if (onlyByRecursion.value || noTrigger.value) return '';
  return gated.value
    ? 'Checked from top to bottom. A failed roll keeps the entry out; after a passed one, the first that hits brings it in.'
    : 'Checked from top to bottom. The first that hits brings the entry in.';
});
const turnCount = (count: number): string => (count === 1 ? '1 turn' : `${count} turns`);
const summaries = computed(() => {
  const { on_turn_count: every, probability, scope, sticky = 0, cooldown = 0 } = effectiveSpec.value;
  return {
    cadence: !on.value.cadence ? 'Off' : every === 1 ? 'Every turn' : `Every ${every} turns`,
    keywords: byRelevance.value
      ? [keywords.value.join(', '), 'by relevance'].filter(Boolean).join(', also ')
      : keywords.value.join(', ') ||
        (on.value.keywords
          ? 'No keywords yet, so this does nothing'
          : removedKeywords.value.length > 0
            ? `Off. ${props.selfSaving ? 'Removed' : 'Saving removes'}: ${removedKeywords.value.join(', ')}`
            : 'Off'),
    probability: !on.value.probability ? 'Off' : `${probability}%${gated.value ? ', rolled first' : ''}`,
    recursion: on.value.recursion
      ? `Depth ${scope.recursion_max}${onlyByRecursion.value ? ', only by recursion' : ''}`
      : keywords.value.length > 0
        ? 'Off'
        : 'Off, needs keywords',
    sticky: on.value.sticky ? turnCount(sticky).replace(' ', ' more ') : 'Off',
    cooldown: on.value.cooldown ? turnCount(cooldown) : 'Off',
  };
});
const transientNote = computed(() => {
  if (effectiveSpec.value.transient) return '';
  if (gated.value) return 'Transient anyway, because probability is rolled first';
  return comesAndGoes.value && (on.value.sticky || on.value.cooldown)
    ? `Transient anyway, because it has a chance and ${on.value.sticky ? 'is sticky' : 'a cooldown'}`
    : '';
});

function err(field: string): string | undefined {
  return formErrors.value[field];
}

function numberText(value: number | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
}

function hasSurface(surface: LoreSurface): boolean {
  return effectiveSpec.value.surfaces.includes(surface);
}

function hasScope(field: ScopeBooleanField): boolean {
  return effectiveSpec.value.scope[field] === true;
}

function adopt(value: EntryEditorValue): void {
  const key = typeof value?.key === 'string' ? value.key : '';
  draftKey.value = key;
  const spec = normalizeLoreSpec(value?.spec, props.variant);
  draftSpec.value = spec;
  guardOpen.value = false;
  compressing.value = false;
  keywordsStarted.value = false;
  removedKeywords.value = [];
  removedRelevance.value = false;
  if (mode.value === 'json') jsonText.value = specToJson(spec);
}

function snapshot(value: EntryEditorValue): { key: string; spec: unknown } {
  return cloneValue({ key: value.key, spec: value.spec });
}

let seenValue = snapshot(props.value);
let seenVariant = props.variant;

watch(
  [() => props.value, () => props.variant],
  () => {
    const next = snapshot(props.value);
    const sameVariant = props.variant === seenVariant;
    const unchanged = sameVariant && !entryFormDirty(next, seenValue);
    seenValue = next;
    seenVariant = props.variant;
    // Keep local typing across re-renders and echoes of our own edits.
    if (unchanged) return;
    if (sameVariant && !entryRecordsDirty(saveOutput.value, next, props.variant)) return;
    adopt(props.value);
  },
  { deep: true },
);

function emitChange(): void {
  emit('change', saveOutput.value);
}

watch(dirty, (now) => {
  if (!now) guardOpen.value = false;
});

watch(isReadonly, (readonlyMode) => {
  if (readonlyMode) guardOpen.value = false;
});

function patchSpec(mutator: (next: LoreSpecValue) => void): void {
  if (isReadonly.value) return;
  const next = normalizeLoreSpec(draftSpec.value, props.variant);
  mutator(next);
  draftSpec.value = next;
  emitChange();
}

function toText(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

type ParsedNumeric =
  | { kind: 'empty' }
  | { kind: 'invalid' }
  | { kind: 'number'; value: number };

function parseNumericInput(raw: unknown): ParsedNumeric {
  if (raw === null || raw === undefined) return { kind: 'empty' };
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? { kind: 'number', value: raw } : { kind: 'invalid' };
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed === '') return { kind: 'empty' };
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? { kind: 'number', value: parsed } : { kind: 'invalid' };
  }
  return { kind: 'invalid' };
}

function setKey(value: unknown): void {
  if (isReadonly.value) return;
  draftKey.value = toText(value);
  emitChange();
}

function setDescription(value: unknown): void {
  patchSpec((next) => {
    next.description = toText(value);
  });
}

const noteText = computed(() => toText(effectiveSpec.value.note));
function setNote(value: unknown): void {
  const text = toText(value);
  patchSpec((next) => {
    if (text.trim()) next.note = text;
    else delete next.note;
  });
}

const compressNote = computed(() => {
  if (props.selfSaving) return 'This is saved at once. Undo brings the text back.';
  if (props.embedded) return 'Nothing is stored until you save.';
  return dirty.value
    ? 'This saves the entry, including your other unsaved edits.'
    : 'This saves the entry.';
});
const compressBlocked = computed(() =>
  Object.keys(formErrors.value).length > 0 && !props.embedded
    ? 'Fix the other errors in this entry; the text is applied but not saved until you do.'
    : '',
);

// Accepting is the confirmation: standalone hosts save through their ordinary
// update, embedded hosts keep it in their own unsaved draft.
function applyCompressed(text: string): void {
  setDescription(text);
  compressing.value = false;
  if (!props.embedded) requestSave();
}

/** A number left empty, or below what the setting allows, shows the value that is kept. */
function refill(event: FocusEvent, value: number | undefined, min = -Infinity): void {
  const input = event.target as HTMLInputElement;
  if (input.value === '' || Number(input.value) < min) input.value = numberText(value);
}

function setPriority(value: unknown): void {
  const parsed = parseNumericInput(value);
  if (parsed.kind !== 'number') return;
  patchSpec((next) => {
    next.priority = parsed.value;
  });
}

function setBooleanField(
  field: 'enabled' | 'transient' | 'ignore_budget',
  value: unknown,
): void {
  patchSpec((next) => {
    next[field] = value === true;
  });
}

function setEnabled(value: unknown): void {
  setBooleanField('enabled', value);
}

function setTransient(value: unknown): void {
  setBooleanField('transient', value);
}

function setIgnoreBudget(value: unknown): void {
  setBooleanField('ignore_budget', value);
}

function toggleSurface(surface: LoreSurface, checked: unknown): void {
  const on = checked === true;
  patchSpec((next) => {
    const selected = new Set<LoreSurface>(next.surfaces);
    if (on) selected.add(surface);
    else selected.delete(surface);
    next.surfaces = LORE_SURFACES.filter((item) => selected.has(item));
  });
}

function setSecret(checked: unknown): void {
  patchSpec((next) => {
    next.surfaces = checked === true ? ['self'] : [];
  });
}

function toggleScope(field: ScopeBooleanField, checked: unknown): void {
  patchSpec((next) => {
    next.scope[field] = checked === true;
  });
}

function setTurnType(value: unknown): void {
  if (value !== 'user' && value !== 'universe' && value !== 'any') return;
  patchSpec((next) => {
    next.turn_type = value;
  });
}

/** Zero would switch the trigger off while its number is being typed. */
function atLeastOne(value: unknown): number | undefined {
  const parsed = parseNumericInput(value);
  return parsed.kind === 'number' && parsed.value >= 1 ? parsed.value : undefined;
}

function setCadence(value: unknown): void {
  const count = atLeastOne(value);
  if (count === undefined) return;
  patchSpec((next) => {
    next.on_turn_count = count;
  });
}

/** Another trigger took over from "every turn", which would leave it nothing to do. */
let tookOver = false;

function switchCadence(enabled: boolean): void {
  tookOver = false;
  patchSpec((next) => {
    next.on_turn_count = enabled ? 1 : 0;
  });
}

function takeOver(next: LoreSpecValue): void {
  if (next.on_turn_count !== 1) return;
  tookOver = true;
  next.on_turn_count = 0;
}
/** The trigger that took over is off again: back to every turn. */
function handBack(): void {
  if (!tookOver || !noTrigger.value || keywordsStarted.value) return;
  switchCadence(true);
}

function setMatchTurns(value: unknown): void {
  const parsed = parseNumericInput(value);
  if (parsed.kind !== 'number') return;
  patchSpec((next) => {
    next.match.match_turns = parsed.value;
  });
}

function setMatchTokenWindow(value: unknown): void {
  const parsed = parseNumericInput(value);
  if (parsed.kind !== 'number') return;
  patchSpec((next) => {
    next.match.match_token_window = parsed.value;
  });
}

function setFuzzy(value: unknown): void {
  patchSpec((next) => {
    next.match.keyword.fuzzy = value === true;
  });
}

function setKeywords(list: string[]): void {
  // Taking out the last word leaves the trigger open to type the next one.
  keywordsStarted.value = true;
  patchSpec((next) => {
    next.match.keyword.list = list;
  });
}

function setRelevance(value: unknown): void {
  // The trigger stays open while one of its two ways is switched.
  keywordsStarted.value = true;
  patchSpec((next) => {
    if (value === true) next.match.relevance = true;
    else delete next.match.relevance;
  });
}

function switchKeywords(enabled: boolean): void {
  if (enabled) {
    patchSpec(takeOver);
    setKeywords(removedKeywords.value);
    if (removedRelevance.value) setRelevance(true);
    removedKeywords.value = [];
    removedRelevance.value = false;
    return;
  }
  removedKeywords.value = [...keywords.value];
  removedRelevance.value = byRelevance.value;
  setKeywords([]);
  setRelevance(false);
  keywordsStarted.value = false;
  handBack();
}

function setWordOrder(value: unknown): void {
  patchSpec((next) => {
    const order = readWordOrder(value);
    if (order === 'any_order') delete next.match.keyword.word_order;
    else next.match.keyword.word_order = order;
  });
}

function setProbability(value: unknown): void {
  const parsed = parseNumericInput(value);
  if (parsed.kind !== 'number') return;
  patchSpec((next) => {
    next.probability = parsed.value;
  });
}

function switchProbability(enabled: boolean): void {
  patchSpec((next) => {
    if (enabled) {
      takeOver(next);
      next.probability = 50;
    } else {
      delete next.probability;
      delete next.probability_gate;
    }
  });
  if (!enabled) handBack();
}

/** The row moves with its place in the order; the keyboard stays on it. */
async function setRoll(value: unknown): Promise<void> {
  patchSpec((next) => {
    if (value === 'first') next.probability_gate = true;
    else delete next.probability_gate;
  });
  await nextTick();
  form.value?.querySelector<HTMLElement>('[data-entry-roll]')?.focus();
}

type TurnsField = 'sticky' | 'cooldown';
const turnRows: { field: TurnsField; title: string; help: string }[] = [
  { field: 'sticky', title: 'Sticky', help: HELP.stickyTurns },
  { field: 'cooldown', title: 'Cooldown', help: HELP.cooldownTurns },
];

function setTurns(field: TurnsField, value: unknown): void {
  const turns = atLeastOne(value);
  if (turns === undefined) return;
  patchSpec((next) => {
    next[field] = turns;
  });
}

function switchTurns(field: TurnsField, enabled: boolean): void {
  patchSpec((next) => {
    if (enabled) next[field] = 3;
    else delete next[field];
  });
}

function switchRecursion(enabled: boolean): void {
  patchSpec((next) => {
    next.scope.lorebooks = enabled;
    if (enabled) next.scope.recursion_max = Math.max(1, next.scope.recursion_max);
    else next.scope.recursion_only = 0;
  });
}

function setRecursionMax(value: unknown): void {
  const depth = atLeastOne(value);
  if (depth === undefined) return;
  patchSpec((next) => {
    next.scope.recursion_max = depth;
  });
}

function setRecursionOnly(value: unknown): void {
  const parsed = parseNumericInput(value);
  if (parsed.kind === 'invalid') return;
  patchSpec((next) => {
    // The row stays on when this is emptied: other entries are still scanned.
    if (next.scope.recursion_only > 0) next.scope.lorebooks = true;
    next.scope.recursion_only = parsed.kind === 'empty' ? 0 : parsed.value;
  });
}

function setJsonText(value: unknown): void {
  if (isReadonly.value) return;
  const text = toText(value);
  jsonText.value = text;
  const parsed = parseSpecJson(text, props.variant);
  if (!parsed.ok) return;
  draftSpec.value = parsed.spec;
  emitChange();
}

function switchMode(next: EditorMode): void {
  if (next === mode.value) return;
  if (next === 'json') {
    jsonText.value = specToJson(draftSpec.value);
    mode.value = 'json';
    return;
  }
  const parsed = parseSpecJson(jsonText.value, props.variant);
  if (!parsed.ok) return;
  draftSpec.value = parsed.spec;
  mode.value = 'form';
}

function onModeSelect(value: string | number): void {
  switchMode(String(value) === 'json' ? 'json' : 'form');
}

function requestSave(): void {
  if (isReadonly.value || !canSave.value) return;
  guardOpen.value = false;
  removedKeywords.value = [];
  emit('save', saveOutput.value);
}

function requestCancel(): void {
  if (isReadonly.value || props.saving) return;
  if (dirty.value || unfinished.value) {
    guardOpen.value = true;
    return;
  }
  emit('cancel');
}

function discardFromGuard(): void {
  guardOpen.value = false;
  emit('cancel');
}

function stayInEditor(): void {
  guardOpen.value = false;
}

function onKeydown(event: KeyboardEvent): void {
  // Embedded hosts own Save/Cancel: let the shortcuts bubble to their shell.
  if (props.embedded || shortcutBlocked(event)) return;
  if (!shortcutBlocked(event, saveKeys, { platform })) {
    event.preventDefault();
    requestSave();
    return;
  }
  if (!shortcutBlocked(event, escapeKeys, { platform })) {
    if (guardOpen.value) {
      event.preventDefault();
      event.stopPropagation();
      guardOpen.value = false;
      return;
    }
    if (!isReadonly.value && !props.saving && (dirty.value || unfinished.value)) {
      event.preventDefault();
      event.stopPropagation();
      guardOpen.value = true;
    }
  }
}

function onFooterKeydown(event: KeyboardEvent): void {
  if (props.footerTarget) onKeydown(event);
}
</script>

<template>
  <form
    ref="form"
    data-entry-editor
    class="flex min-w-0 flex-col gap-3"
    novalidate
    @submit.prevent="requestSave"
    @keydown="onKeydown"
  >
    <div v-if="!settingsOnly" class="flex flex-wrap items-end gap-x-4 gap-y-2">
      <FormField v-if="!unnamed" label="Name" name="key" :error="err('key')" :help="HELP.key" class="min-w-48 max-w-md flex-1">
        <UInput
          data-entry-key
          :model-value="draftKey"
          placeholder="For example: The old mill"
          class="w-full"
          :disabled="isReadonly"
          @update:model-value="setKey"
        />
      </FormField>
      <div data-entry-mode>
        <UTabs
          :items="modeItems"
          :model-value="mode"
          :content="false"
          variant="pill"
          color="neutral"
          size="xs"
          aria-label="Edit as a form or as JSON"
          @update:model-value="onModeSelect"
        />
      </div>
      <FormField
        v-if="variant === 'lorebook' && mode === 'form'"
        label="Creator's notes"
        name="note"
        help="What it is for, so you know without reading it. Never sent to the AI."
        class="basis-full"
      >
        <UTextarea
          data-entry-note
          :model-value="noteText"
          v-bind="NOTE_PROPS"
          :disabled="isReadonly"
          class="w-full"
          @update:model-value="setNote"
        />
      </FormField>
    </div>

    <div v-if="mode === 'form'" class="flex min-w-0 flex-col gap-3">
      <template v-if="!settingsOnly">
      <FormField
        :label="descriptionLabel"
        name="description"
        :error="err('description')"
        :help="descriptionHelp"
      >
        <UTextarea
          data-entry-description
          :model-value="effectiveSpec.description"
          :rows="4"
          v-bind="LONG_TEXT_PROPS"
          :disabled="isReadonly"
          class="w-full"
          @update:model-value="setDescription"
        />
        <TokenCount :text="effectiveSpec.description" />
        <slot name="under-text" :text="effectiveSpec.description" />
      </FormField>

      <CompressReview
        v-if="compressing"
        :original="effectiveSpec.description"
        :apply-label="embedded ? 'Use compressed text' : 'Replace and save'"
        :apply-note="compressNote"
        :error="compressBlocked"
        @apply="applyCompressed"
        @dismiss="compressing = false"
      />
      <CompressUnavailable v-else-if="!isReadonly && manualCompression.method === null" what="Compress" />
      <UButton
        v-else-if="!isReadonly"
        data-entry-compress
        type="button"
        label="Compress"
        color="neutral"
        variant="outline"
        size="sm"
        class="touch-target self-start"
        :disabled="effectiveSpec.description.trim().length === 0"
        @click="compressing = true"
      />
      </template>

      <!-- Texts of the host that are sent as part of this entry. -->
      <slot name="more-text" />

      <div class="flex min-w-0 flex-wrap">
        <FieldGroup title="General" :fields="4">
          <FormField label="Priority" name="priority" :error="err('priority')" :help="HELP.priority">
            <UInput
              data-entry-priority
              type="number"
              placeholder="1000"
              :model-value="numberText(effectiveSpec.priority)"
              :disabled="isReadonly"
              class="w-28"
              @update:model-value="setPriority"
              @blur="refill($event, effectiveSpec.priority)"
            />
          </FormField>
          <FormField label="Transient" :error="err('transient')" :help="HELP.transient" :note="transientNote">
            <USwitch
              data-entry-transient
              aria-label="Transient"
              :model-value="effectiveSpec.transient"
              :disabled="isReadonly"
              @update:model-value="setTransient"
            />
          </FormField>
          <FormField :label="IGNORE_BUDGET_LABEL" :error="err('ignore_budget')" :help="HELP.ignoreBudget">
            <USwitch
              data-entry-ignore-budget
              :aria-label="IGNORE_BUDGET_LABEL"
              :model-value="effectiveSpec.ignore_budget"
              :disabled="isReadonly"
              @update:model-value="setIgnoreBudget"
            />
          </FormField>
          <FormField label="Surfaces" :error="err('surfaces')" :help="HELP.surfaces" :note="effectiveSpec.surfaces.length === 0 ? 'None ticked, so all of them get it' : ''" class="col-span-full">
            <div class="flex flex-wrap gap-4">
              <UCheckbox
                v-for="option in surfaceOptions"
                :key="option.value"
                :label="option.label"
                :model-value="hasSurface(option.value)"
                :disabled="isReadonly || secret"
                :data-entry-surface="option.value"
                @update:model-value="toggleSurface(option.value, $event)"
              />
            </div>
            <WithHelp v-if="ofCharacter || secret" label="Only this character's own replies" :text="HELP.secret" class="mt-2">
              <UCheckbox
                data-entry-surface="self"
                label="Only this character's own replies"
                :model-value="secret"
                :disabled="isReadonly"
                @update:model-value="setSecret"
              />
            </WithHelp>
          </FormField>
        </FieldGroup>
      </div>

      <section class="flex min-w-0 flex-col gap-2" aria-label="Triggers" data-entry-triggers>
        <div>
          <h3 class="m-0 text-sm font-semibold text-highlighted">Triggers</h3>
          <WithHelp v-if="!settingsOnly" label="Triggers enabled" :text="enabledHelp">
            <USwitch
              label="Triggers enabled"
              :model-value="effectiveSpec.enabled"
              :disabled="isReadonly"
              class="touch-target items-center"
              data-entry-enabled
              @update:model-value="setEnabled"
            />
          </WithHelp>
          <p class="m-0 text-sm" :class="noTrigger ? 'text-warning' : 'text-toned'" data-entry-joins aria-live="polite">{{ joinSentence }}</p>
          <p v-if="showTriggers && orderNote" class="m-0 text-xs text-muted">{{ orderNote }}</p>
          <p v-if="err('match')" class="m-0 text-xs text-error" role="alert">{{ err('match') }}</p>
        </div>
        <template v-for="(name, index) in showTriggers ? triggers : []" :key="name">
          <TriggerStep
            v-if="name === 'cadence'"
            data-trigger-step="cadence"
            title="Cadence"
            :icon="effectiveSpec.on_turn_count === 1 ? TRIGGER_ICONS.always : TRIGGER_ICONS.cadence"
            :order="index + 1"
            :on="on.cadence"
            :summary="summaries.cadence"
            :help="HELP.cadence"
            :disabled="isReadonly"
            @update:on="switchCadence"
          >
            <FormField label="Every so many turns" name="on_turn_count" :error="err('on_turn_count')" :help="HELP.every">
              <UInput
                data-entry-on-turn-count
                type="number"
                min="1"
                :model-value="numberText(effectiveSpec.on_turn_count)"
                :disabled="isReadonly"
                class="w-28"
                @update:model-value="setCadence"
                @blur="refill($event, effectiveSpec.on_turn_count, 1)"
              />
            </FormField>
          </TriggerStep>
          <TriggerStep
            v-else-if="name === 'keywords'"
            data-trigger-step="keywords"
            title="Keywords"
            :icon="TRIGGER_ICONS.keywords"
            :order="index + 1"
            :on="on.keywords"
            :summary="summaries.keywords"
            :help="HELP.keywords"
            :disabled="isReadonly"
            @update:on="switchKeywords"
          >
            <FormField
              label="Keywords"
              name="keywords"
              :error="err('match.keyword.list') || err('match.keyword')"
              class="col-span-full"
            >
              <TagListInput
                data-entry-keywords
                aria-label="Keywords"
                placeholder="Type a word or phrase and press Enter"
                :model-value="keywords"
                :disabled="isReadonly"
                @update:model-value="setKeywords"
              />
            </FormField>
            <FormField
              v-if="!onlyByRecursion"
              :label="WORD_ORDER_LABEL"
              name="word_order"
              :error="err('match.keyword.word_order')"
              :help="WORD_ORDER_HELP"
            >
              <USelect
                data-entry-word-order
                :items="WORD_ORDER_OPTIONS"
                :model-value="effectiveSpec.match.keyword.word_order ?? 'any_order'"
                :disabled="isReadonly"
                class="w-52 max-w-full"
                @update:model-value="setWordOrder"
              />
            </FormField>
            <FormField label="Fuzzy matching" :error="err('match.keyword.fuzzy')" :help="HELP.fuzzy">
              <USwitch
                data-entry-fuzzy
                aria-label="Fuzzy matching"
                :model-value="effectiveSpec.match.keyword.fuzzy"
                :disabled="isReadonly"
                @update:model-value="setFuzzy"
              />
            </FormField>
            <FormField
              v-if="!onlyByRecursion"
              label="Also find by relevance"
              name="relevance"
              :error="err('match.relevance')"
              :help="HELP.relevance"
            >
              <USwitch
                data-entry-relevance
                aria-label="Also find by relevance"
                :model-value="byRelevance"
                :disabled="isReadonly"
                @update:model-value="setRelevance"
              />
            </FormField>
            <FormField v-if="!onlyByRecursion" label="Scan" :help="HELP.scan" class="col-span-full">
              <div class="flex flex-wrap gap-4">
                <UCheckbox
                  v-for="option in scopeOptions"
                  :key="option.field"
                  :label="option.label"
                  :model-value="hasScope(option.field)"
                  :disabled="isReadonly"
                  :data-entry-scope="option.field"
                  @update:model-value="toggleScope(option.field, $event)"
                />
              </div>
            </FormField>
            <template v-if="!onlyByRecursion && effectiveSpec.scope.chat">
              <FormField label="Messages from" name="turn_type" :error="err('turn_type')" :help="HELP.turnType">
                <USelect
                  data-entry-turn-type
                  :items="turnTypeItems"
                  :model-value="effectiveSpec.turn_type"
                  :disabled="isReadonly"
                  class="w-36 max-w-full"
                  @update:model-value="setTurnType"
                />
              </FormField>
            <FormField label="Scan depth, messages" name="match_turns" :error="err('match.match_turns')" :help="HELP.matchTurns">
              <UInput
                data-entry-match-turns
                type="number"
                min="0"
                :model-value="numberText(effectiveSpec.match.match_turns)"
                :disabled="isReadonly"
                class="w-28"
                @update:model-value="setMatchTurns"
                @blur="refill($event, effectiveSpec.match.match_turns, 0)"
              />
            </FormField>
            <FormField label="Scan at least, tokens" name="match_token_window" :error="err('match.match_token_window')" :help="HELP.matchTokens">
              <UInput
                data-entry-match-token-window
                type="number"
                min="0"
                :model-value="numberText(effectiveSpec.match.match_token_window)"
                :disabled="isReadonly"
                class="w-28"
                @update:model-value="setMatchTokenWindow"
                @blur="refill($event, effectiveSpec.match.match_token_window, 0)"
              />
            </FormField>
            </template>
          </TriggerStep>
          <TriggerStep
            v-else
            data-trigger-step="probability"
            title="Probability"
            :icon="TRIGGER_ICONS.probability"
            :order="index + 1"
            :on="on.probability"
            :summary="summaries.probability"
            :help="HELP.probability"
            :disabled="isReadonly"
            @update:on="switchProbability"
          >
            <FormField label="Chance, percent" name="probability" :error="err('probability')" :help="HELP.chance">
              <UInput
                data-entry-probability
                type="number"
                min="0"
                max="100"
                :model-value="numberText(effectiveSpec.probability)"
                :disabled="isReadonly"
                class="w-28"
                @update:model-value="setProbability"
                @blur="refill($event, effectiveSpec.probability, 0)"
              />
            </FormField>
            <FormField label="Rolled" :error="err('probability_gate')" :help="HELP.gate">
              <USelect
                data-entry-roll
                :items="rollItems"
                :model-value="gated ? 'first' : 'last'"
                :disabled="isReadonly"
                class="w-28"
                @update:model-value="setRoll"
              />
            </FormField>
          </TriggerStep>
        </template>
      </section>

      <section v-if="showTriggers" class="flex min-w-0 flex-col gap-2" aria-label="Recursion, sticky and cooldown">
        <TriggerStep
          data-trigger-step="recursion"
          title="Recursion"
          :on="on.recursion"
          :summary="summaries.recursion"
          :help="HELP.recursion"
          :disabled="isReadonly || (!on.recursion && keywords.length === 0)"
          @update:on="switchRecursion"
        >
            <FormField label="Max recursion depth" name="recursion_max" :error="err('scope.recursion_max')" :help="HELP.recursionMax">
              <UInput
                data-entry-recursion-max
                type="number"
                min="1"
                :model-value="numberText(effectiveSpec.scope.recursion_max)"
                :disabled="isReadonly"
                class="w-28"
                @update:model-value="setRecursionMax"
                @blur="refill($event, effectiveSpec.scope.recursion_max, 1)"
              />
            </FormField>
            <FormField label="Only by recursion, from depth" name="recursion_only" :error="err('scope.recursion_only')" :help="HELP.recursionOnly">
              <UInput
                data-entry-recursion-only
                type="number"
                min="0"
                placeholder="Off"
                :model-value="onlyByRecursion ? numberText(effectiveSpec.scope.recursion_only) : ''"
                :disabled="isReadonly"
                class="w-28"
                @update:model-value="setRecursionOnly"
              />
            </FormField>
        </TriggerStep>
        <template v-if="comesAndGoes">
          <TriggerStep
            v-for="row in turnRows"
            :key="row.field"
            :data-trigger-step="row.field"
            :title="row.title"
            :on="on[row.field]"
            :summary="summaries[row.field]"
            :help="HELP[row.field]"
            :disabled="isReadonly"
            @update:on="switchTurns(row.field, $event)"
          >
            <FormField label="Turns" :name="row.field" :error="err(row.field)" :help="row.help">
              <UInput
                v-bind="{ [`data-entry-${row.field}`]: '' }"
                type="number"
                min="1"
                :model-value="numberText(effectiveSpec[row.field])"
                :disabled="isReadonly"
                class="w-28"
                @update:model-value="setTurns(row.field, $event)"
                @blur="refill($event, effectiveSpec[row.field], 1)"
              />
            </FormField>
          </TriggerStep>
        </template>
      </section>

      <UAlert
        v-if="err('spec')"
        data-entry-form-error
        color="error"
        variant="subtle"
        :title="err('spec')"
        role="alert"
      />
    </div>

    <div v-else class="flex min-w-0 flex-col gap-2">
      <p class="m-0 text-xs text-muted">
        The entry as it is stored. The form opens again once this is valid.
      </p>
      <UAlert
        v-if="jsonErrors.length > 0"
        data-entry-json-errors
        color="error"
        variant="subtle"
        title="This is not valid yet"
        :description="jsonErrors.join('; ')"
        role="alert"
      />
      <UTextarea
        data-entry-json
        :model-value="jsonText"
        :rows="16"
        :disabled="isReadonly"
        spellcheck="false"
        aria-label="Entry as JSON"
        placeholder="{}"
        class="w-full font-mono text-meta"
        @update:model-value="setJsonText"
      />
    </div>

    <Teleport v-if="!isReadonly && !embedded" :to="footerTarget ?? 'body'" :disabled="!footerTarget">
      <div
        data-entry-footer-host
        :class="footerTarget ? '' : 'sticky bottom-0 z-10 flex flex-col gap-2 bg-default'"
        @keydown="onFooterKeydown"
      >
        <UAlert
          v-if="guardOpen"
          data-entry-guard
          color="warning"
          variant="subtle"
          title="Unsaved changes"
          description="Save or discard your edits before leaving."
          role="alert"
          class="mx-3 mt-2"
        >
          <template #actions>
            <UButton
              data-entry-guard-save
              label="Save"
              size="sm"
              :disabled="!canSave"
              @click="requestSave"
              class="touch-target touch-square"
            />
            <UButton
              data-entry-guard-discard
              label="Discard"
              size="sm"
              color="neutral"
              variant="outline"
              @click="discardFromGuard"
              class="touch-target touch-square"
            />
            <UButton
              data-entry-guard-stay
              label="Stay"
              size="sm"
              color="neutral"
              variant="ghost"
              @click="stayInEditor"
              class="touch-target touch-square"
            />
          </template>
        </UAlert>
        <FormFooter
          :dirty="dirty"
          :saving="saving"
          :save-disabled="!canSave"
          :save-label="saveLabel"
          cancel-when-clean
          @save="requestSave"
          @cancel="requestCancel"
        />
      </div>
    </Teleport>
  </form>
</template>
