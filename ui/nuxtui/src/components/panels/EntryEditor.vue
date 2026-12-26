<script setup lang="ts">
// Shared entry editor foundation: one form for lorebook entries, character
// sheet blocks, and starred notes. Pure model/validation lives in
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
import { computed, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCheckbox from '@nuxt/ui/components/Checkbox.vue';
import FieldGroup from '@/components/container/FieldGroup.vue';
import FormSection from '@/components/container/FormSection.vue';
import TagListInput from '@/components/library/editors/TagListInput.vue';
import FormField from '@/components/container/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import UTabs from '@nuxt/ui/components/Tabs.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import FormFooter from '@/components/container/FormFooter.vue';
import CompressReview from './CompressReview.vue';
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
  entryComesAndGoes,
  entryFormDirty,
  entryFormOutput,
  entryRecordsDirty,
  normalizeLoreSpec,
  parseSpecJson,
  specToJson,
  validateEntryForm,
} from '@/composables/entry-form';
import type {
  EntryEditorOutput,
  EntryEditorValue,
  EntryVariant,
  LoreBm25Value,
  LoreScopeValue,
  LoreSpecValue,
  LoreSurface,
  LoreTurnType,
  SpecJsonParseResult,
} from '@/composables/entry-form';

type EditorMode = 'form' | 'json';
type ScopeBooleanField = 'chat' | 'instructions' | 'active_party' | 'lorebooks';
type Bm25Field = 'k' | 'b' | 'tk';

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
    /** The host names the block itself, so there is no name to type. */
    unnamed?: boolean;
  }>(),
  { readonly: false, saving: false, footerTarget: null, baseline: undefined, embedded: false },
);

const emit = defineEmits<{
  save: [EntryEditorOutput];
  cancel: [];
  change: [EntryEditorOutput];
}>();

const HELP = {
  key: 'Names the entry in lists. The AI does not read it.',
  keywords:
    'The entry joins the prompt when one of these words comes up. Without keywords, and with nothing set under "When it joins", it is always in the prompt.',
  ignoreBudget: IGNORE_BUDGET_HELP,
  priority:
    'Place among the other entries: a lower number comes earlier in the prompt. 1000 is normal.',
  transient:
    'Sends the entry again at the end of the prompt instead of keeping it in the part the provider can reuse. Use it for facts that change often.',
  surfaces:
    'Who gets the entry: the reply written for you, party members, or the universe reacting to them. Nothing ticked means everyone.',
  scan: 'Where the keywords are looked for. Recent messages are the usual choice.',
  turnType: 'Whose messages are searched for the keywords.',
  matchTurns: 'How many recent turns are searched. More finds older mentions, and keeps entries in longer.',
  matchTokens: 'The search also stops after this many tokens of recent text.',
  fuzzy: 'Also finds close spellings of the keywords. Can bring the entry in when nobody meant it.',
  cadence: 'Brings the entry in every so many turns, whatever is said. Empty turns this off.',
  score:
    'When no keyword is found, compares the wording of recent messages with the entry and brings it in when it is among the closest.',
  bm25k: 'How much a repeated word counts. Higher lets repeats weigh more.',
  bm25b: 'How much long entries are held back: 0 not at all, 1 fully.',
  bm25tk: 'How many of the closest entries may join this way.',
  probability:
    'Chance, in percent, that the entry joins on a turn. Empty means chance plays no part; 0 means it never joins by chance.',
  gate: 'The chance is rolled first, and the entry stays out when it fails. When it passes, keywords and turns still decide.',
  sticky: 'Once it joined, the entry stays for this many more turns, triggered or not. Triggering again meanwhile does not make it longer.',
  cooldown:
    'After the entry joined, and after the turns it stays, nothing brings it in for this many turns and no chance is rolled. Then only something new does: words from before or during the wait do not count.',
  recursionMax:
    'Entries that joined can bring in others whose keywords they contain. This is how many such steps may happen; 0 turns it off.',
  recursionOnly:
    'Joins only through another entry, from this step on. 0 is off. Needs keywords, and cannot be combined with chance or every so many turns.',
} as const;

const isReadonly = computed(() => props.readonly === true);
const platform = detectPlatform();
const saveKeys = shortcutKeys('editor.save');
const escapeKeys = shortcutKeys('editor.escape');

const initialSpec = normalizeLoreSpec(props.value.spec, props.variant, props.value.key);
const draftKey = ref(typeof props.value.key === 'string' ? props.value.key : '');
const draftSpec = ref<LoreSpecValue>(initialSpec);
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
  { label: 'Recent messages', field: 'chat' },
  { label: 'Instructions', field: 'instructions' },
  { label: 'Party members', field: 'active_party' },
  { label: 'Other lore entries', field: 'lorebooks' },
];
const turnTypeItems: { label: string; value: LoreTurnType }[] = [
  { label: 'Your messages', value: 'user' },
  { label: 'Replies', value: 'universe' },
  { label: 'All messages', value: 'any' },
];
const modeItems: { label: string; value: EditorMode }[] = [
  { label: 'Form', value: 'form' },
  { label: 'JSON', value: 'json' },
];

const jsonParse = computed<SpecJsonParseResult | null>(() =>
  mode.value === 'json' ? parseSpecJson(jsonText.value, props.variant, draftKey.value) : null,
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
  props.variant === 'character-block' ? 'Text' : 'What the AI should know',
);
const descriptionHelp = computed(() =>
  props.variant === 'character-block'
    ? 'Goes into the prompt as written. Left empty, it is skipped.'
    : 'Goes into the prompt as written. Short facts work best.',
);
const hasProbability = computed(() => effectiveSpec.value.probability !== undefined);
const hasScoreMatch = computed(() => effectiveSpec.value.match.score_match !== undefined);
const scoreEnabled = computed(() => {
  const block = effectiveSpec.value.match.score_match;
  return block !== undefined && block.enabled !== false;
});
const bm25Value = computed<LoreBm25Value | undefined>(
  () => effectiveSpec.value.match.score_match?.BM25,
);
/** What makes the entry join, in words. */
const joinSummary = computed(() => {
  const { match, on_turn_count: every, probability, sticky, cooldown } = effectiveSpec.value;
  const ways = [
    every ? `every ${every} turns` : '',
    match.keyword.list.length > 0 ? 'on keywords' : '',
    scoreEnabled.value ? 'on similar wording' : '',
    probability ? `${probability}% chance` : '',
  ].filter(Boolean);
  const how = ways.length > 0 ? ways.join(', ') : 'Always';
  if (!entryComesAndGoes(effectiveSpec.value)) return how;
  return [how, sticky ? `stays ${sticky} turns` : '', cooldown ? `no repeat for ${cooldown} turns` : ''].filter(Boolean).join(', ');
});
/** A chance places the entry at the end without the switch for it; say so. */
const chancePlace = computed(() => {
  const spec = effectiveSpec.value;
  if (spec.transient || !entryComesAndGoes(spec)) return '';
  return spec.probability_gate || spec.sticky || spec.cooldown
    ? 'Because of its chance, this entry is always sent at the end of the prompt.'
    : 'On turns when its chance brings it in, this entry is sent at the end of the prompt.';
});
const placeSummary = computed(() => {
  const spec = effectiveSpec.value;
  return [
    `Priority ${spec.priority}`,
    spec.ignore_budget ? 'ignore budget' : '',
    spec.transient ? 'at the end of the prompt' : '',
    spec.surfaces.length > 0
      ? `only ${surfaceOptions.filter(({ value }) => hasSurface(value)).map(({ label }) => label.toLowerCase()).join(', ')}`
      : '',
  ]
    .filter(Boolean)
    .join(', ');
});
const recursionSummary = computed(() => {
  const { recursion_max: max, recursion_only: only } = effectiveSpec.value.scope;
  if (!max) return 'Off';
  return `Up to ${max} ${max === 1 ? 'step' : 'steps'}${only ? ', only this way' : ''}`;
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
  const spec = normalizeLoreSpec(value?.spec, props.variant, key);
  draftSpec.value = spec;
  guardOpen.value = false;
  compressing.value = false;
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
  const next = normalizeLoreSpec(draftSpec.value, props.variant, draftKey.value);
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

const compressNote = computed(() => {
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

/** A number left empty shows the value that is kept. */
function refill(event: FocusEvent, value: number | undefined): void {
  const input = event.target as HTMLInputElement;
  if (input.value === '') input.value = numberText(value);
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
    const selected = new Set<LoreSurface>(
      next.surfaces.filter((item) => (LORE_SURFACES as readonly string[]).includes(item)),
    );
    if (on) selected.add(surface);
    else selected.delete(surface);
    next.surfaces = LORE_SURFACES.filter((item) => selected.has(item));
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

function setOnTurnCount(value: unknown): void {
  const parsed = parseNumericInput(value);
  if (parsed.kind === 'invalid') return;
  patchSpec((next) => {
    if (parsed.kind === 'empty') delete next.on_turn_count;
    else next.on_turn_count = parsed.value;
  });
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
  patchSpec((next) => {
    next.match.keyword.list = list;
  });
}

function setScoreEnabled(checked: unknown): void {
  const enabled = checked === true;
  patchSpec((next) => {
    const existing = next.match.score_match;
    if (enabled) {
      next.match.score_match = existing ? { ...existing, enabled: true } : { enabled: true };
      return;
    }
    if (!existing) return;
    const hasConfig = Object.keys(existing).some((key) => key !== 'enabled');
    if (hasConfig) next.match.score_match = { ...existing, enabled: false };
    else delete next.match.score_match;
  });
}

function setBm25(field: Bm25Field, value: unknown): void {
  const parsed = parseNumericInput(value);
  if (parsed.kind === 'invalid') return;
  patchSpec((next) => {
    const block = next.match.score_match;
    if (!block) return;
    const bm25: LoreBm25Value = block.BM25 ? { ...block.BM25 } : {};
    if (parsed.kind === 'empty') delete bm25[field];
    else bm25[field] = parsed.value;
    if (Object.keys(bm25).length === 0) delete block.BM25;
    else block.BM25 = bm25;
  });
}

function setProbabilityGate(checked: unknown): void {
  patchSpec((next) => {
    if (checked === true) next.probability_gate = true;
    else delete next.probability_gate;
  });
}

function setTurns(field: 'sticky' | 'cooldown', value: unknown): void {
  const parsed = parseNumericInput(value);
  if (parsed.kind === 'invalid') return;
  patchSpec((next) => {
    if (parsed.kind === 'empty' || parsed.value === 0) delete next[field];
    else next[field] = parsed.value;
  });
}

function setProbability(value: unknown): void {
  const parsed = parseNumericInput(value);
  if (parsed.kind === 'invalid') return;
  patchSpec((next) => {
    if (parsed.kind === 'empty') delete next.probability;
    else next.probability = parsed.value;
  });
}

function setRecursionMax(value: unknown): void {
  const parsed = parseNumericInput(value);
  if (parsed.kind !== 'number') return;
  patchSpec((next) => {
    next.scope.recursion_max = parsed.value;
  });
}

function setRecursionOnly(value: unknown): void {
  const parsed = parseNumericInput(value);
  if (parsed.kind !== 'number') return;
  patchSpec((next) => {
    next.scope.recursion_only = parsed.value;
  });
}

function setJsonText(value: unknown): void {
  if (isReadonly.value) return;
  const text = toText(value);
  jsonText.value = text;
  const parsed = parseSpecJson(text, props.variant, draftKey.value);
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
  const parsed = parseSpecJson(jsonText.value, props.variant, draftKey.value);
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
    data-entry-editor
    class="flex min-w-0 flex-col gap-3"
    novalidate
    @submit.prevent="requestSave"
    @keydown="onKeydown"
  >
    <div class="flex flex-wrap items-end gap-x-4 gap-y-2">
      <FormField v-if="!unnamed" label="Name" name="key" :error="err('key')" :help="HELP.key" class="min-w-48 flex-1">
        <UInput
          data-entry-key
          :model-value="draftKey"
          placeholder="For example: The old mill"
          class="w-full"
          :disabled="isReadonly"
          @update:model-value="setKey"
        />
      </FormField>
      <WithHelp label="In use" text="Off keeps the entry here but never sends it.">
        <USwitch
          label="In use"
          :model-value="effectiveSpec.enabled"
          :disabled="isReadonly"
          class="touch-target items-center"
          data-entry-enabled
          @update:model-value="setEnabled"
        />
      </WithHelp>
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
    </div>

    <template v-if="mode === 'form'">
      <FormField
        :label="descriptionLabel"
        name="description"
        :error="err('description')"
        :help="descriptionHelp"
        class="max-w-[52rem]"
      >
        <UTextarea
          data-entry-description
          :model-value="effectiveSpec.description"
          :rows="6"
          autoresize
          :maxrows="24"
          :disabled="isReadonly"
          class="w-full"
          @update:model-value="setDescription"
        />
        <TokenCount :text="effectiveSpec.description" />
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
      <p
        v-else-if="!isReadonly && manualCompression.method === null"
        data-compress-unavailable
        class="m-0 text-xs text-muted"
      >
        Compress is not available. {{ manualCompression.hint }}
      </p>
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

      <FormField
        label="Keywords"
        name="keywords"
        :error="err('match.keyword.list') || err('match.keyword')"
        :help="HELP.keywords"
        class="max-w-[52rem]"
      >
        <TagListInput
          data-entry-keywords
          aria-label="Keywords"
          placeholder="Type a word and press Enter"
          :model-value="effectiveSpec.match.keyword.list"
          :disabled="isReadonly"
          @update:model-value="setKeywords"
        />
      </FormField>

      <FormSection
        title="When it joins"
        name="entry-triggers"
        data-entry-triggers
        :summary="joinSummary"
        closed
        form
      >
        <p v-if="err('match')" class="text-xs text-error" role="alert">{{ err('match') }}</p>
        <p class="m-0 text-xs text-muted">
          Any one of these is enough: every so many turns, a keyword or similar wording, or chance.
        </p>
        <div class="flex min-w-0 flex-wrap items-stretch gap-3">
          <FieldGroup title="Text search" :fields="hasScoreMatch ? 8 : 5">
            <FormField label="Search for keywords in" group-label="Look in" :help="HELP.scan" class="col-span-full">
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
            <FormField label="Whose messages" name="turn_type" :error="err('turn_type')" :help="HELP.turnType">
              <USelect
                data-entry-turn-type
                :items="turnTypeItems"
                :model-value="effectiveSpec.turn_type"
                :disabled="isReadonly"
                class="w-44 max-w-full"
                @update:model-value="setTurnType"
              />
            </FormField>
            <FormField label="Recent turns searched" group-label="Recent turns" name="match_turns" :error="err('match.match_turns')" :help="HELP.matchTurns">
              <UInput
                data-entry-match-turns
                type="number"
                min="0"
                placeholder="4"
                :model-value="numberText(effectiveSpec.match.match_turns)"
                :disabled="isReadonly"
                class="w-28"
                @update:model-value="setMatchTurns"
                @blur="refill($event, effectiveSpec.match.match_turns)"
              />
            </FormField>
            <FormField label="Tokens searched at most" group-label="Tokens at most" name="match_token_window" :error="err('match.match_token_window')" :help="HELP.matchTokens">
              <UInput
                data-entry-match-token-window
                type="number"
                min="0"
                placeholder="2000"
                :model-value="numberText(effectiveSpec.match.match_token_window)"
                :disabled="isReadonly"
                class="w-28"
                @update:model-value="setMatchTokenWindow"
                @blur="refill($event, effectiveSpec.match.match_token_window)"
              />
            </FormField>
            <FormField label="Close spellings count" :error="err('match.keyword.fuzzy')" :help="HELP.fuzzy">
              <USwitch
                data-entry-fuzzy
                aria-label="Close spellings count"
                :model-value="effectiveSpec.match.keyword.fuzzy"
                :disabled="isReadonly"
                @update:model-value="setFuzzy"
              />
            </FormField>
            <FormField
              label="Similar wording counts"
              :error="err('match.score_match') || err('match.score_match.enabled') || err('match.score_match.BM25')"
              :help="HELP.score"
            >
              <USwitch
                data-entry-bm25-enable
                aria-label="Similar wording counts"
                :model-value="scoreEnabled"
                :disabled="isReadonly"
                @update:model-value="setScoreEnabled"
              />
            </FormField>
            <template v-if="hasScoreMatch">
              <FormField label="Weight of repeats (k)" name="bm25_k" :error="err('match.score_match.BM25.k')" :help="HELP.bm25k">
                <UInput
                  data-entry-bm25-k
                  type="number"
                  min="0"
                  step="0.1"
                  :model-value="numberText(bm25Value?.k)"
                  :disabled="isReadonly"
                  class="w-28"
                  @update:model-value="setBm25('k', $event)"
                />
              </FormField>
              <FormField label="Weight of length (b)" name="bm25_b" :error="err('match.score_match.BM25.b')" :help="HELP.bm25b">
                <UInput
                  data-entry-bm25-b
                  type="number"
                  min="0"
                  step="0.05"
                  :model-value="numberText(bm25Value?.b)"
                  :disabled="isReadonly"
                  class="w-28"
                  @update:model-value="setBm25('b', $event)"
                />
              </FormField>
              <FormField label="Closest entries taken" name="bm25_tk" :error="err('match.score_match.BM25.tk')" :help="HELP.bm25tk">
                <UInput
                  data-entry-bm25-tk
                  type="number"
                  min="0"
                  :model-value="numberText(bm25Value?.tk)"
                  :disabled="isReadonly"
                  class="w-28"
                  @update:model-value="setBm25('tk', $event)"
                />
              </FormField>
            </template>
          </FieldGroup>
          <FieldGroup title="How often" :fields="entryComesAndGoes(effectiveSpec) ? 5 : 3" :hint="chancePlace">
            <FormField label="Every so many turns" name="on_turn_count" :error="err('on_turn_count')" :help="HELP.cadence">
              <UInput
                data-entry-on-turn-count
                type="number"
                min="0"
                placeholder="Off"
                :model-value="numberText(effectiveSpec.on_turn_count)"
                :disabled="isReadonly"
                class="w-28"
                @update:model-value="setOnTurnCount"
              />
            </FormField>
            <FormField label="Chance in percent" name="probability" :error="err('probability')" :help="HELP.probability">
              <UInput
                data-entry-probability
                type="number"
                min="0"
                max="100"
                placeholder="Off"
                :model-value="numberText(effectiveSpec.probability)"
                :disabled="isReadonly"
                class="w-28"
                @update:model-value="setProbability"
              />
            </FormField>
            <FormField label="Chance decides first" :error="err('probability_gate')" :help="HELP.gate">
              <USwitch
                data-entry-probability-gate
                aria-label="Chance decides first"
                :model-value="effectiveSpec.probability_gate === true"
                :disabled="isReadonly || !hasProbability"
                @update:model-value="setProbabilityGate"
              />
            </FormField>
            <template v-if="entryComesAndGoes(effectiveSpec)">
              <FormField label="Stay for, in turns" name="sticky" :error="err('sticky')" :help="HELP.sticky">
                <UInput
                  data-entry-sticky
                  type="number"
                  min="0"
                  placeholder="0"
                  :model-value="numberText(effectiveSpec.sticky)"
                  :disabled="isReadonly"
                  class="w-28"
                  @update:model-value="setTurns('sticky', $event)"
                />
              </FormField>
              <FormField label="Don't repeat for, in turns" name="cooldown" :error="err('cooldown')" :help="HELP.cooldown">
                <UInput
                  data-entry-cooldown
                  type="number"
                  min="0"
                  placeholder="0"
                  :model-value="numberText(effectiveSpec.cooldown)"
                  :disabled="isReadonly"
                  class="w-28"
                  @update:model-value="setTurns('cooldown', $event)"
                />
              </FormField>
            </template>
          </FieldGroup>
        </div>
      </FormSection>

      <FormSection
        title="Place and budget"
        name="entry-place"
        data-entry-general
        :summary="placeSummary"
        closed
        form
      >
        <FormField data-form-cell label="Priority" name="priority" :error="err('priority')" :help="HELP.priority">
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
        <FormField data-form-cell :label="IGNORE_BUDGET_LABEL" :error="err('ignore_budget')" :help="HELP.ignoreBudget">
          <USwitch
            data-entry-ignore-budget
            :aria-label="IGNORE_BUDGET_LABEL"
            :model-value="effectiveSpec.ignore_budget"
            :disabled="isReadonly"
            @update:model-value="setIgnoreBudget"
          />
        </FormField>
        <FormField data-form-cell label="Keep at the end of the prompt" :error="err('transient')" :help="HELP.transient">
          <USwitch
            data-entry-transient
            aria-label="Keep at the end of the prompt"
            :model-value="effectiveSpec.transient"
            :disabled="isReadonly"
            @update:model-value="setTransient"
          />
        </FormField>
        <FormField label="Who gets it" :error="err('surfaces')" :help="HELP.surfaces" class="col-span-full">
          <div class="flex flex-wrap gap-4">
            <UCheckbox
              v-for="option in surfaceOptions"
              :key="option.value"
              :label="option.label"
              :model-value="hasSurface(option.value)"
              :disabled="isReadonly"
              :data-entry-surface="option.value"
              @update:model-value="toggleSurface(option.value, $event)"
            />
          </div>
        </FormField>
      </FormSection>

      <FormSection
        title="Bring in other entries"
        name="entry-recursion"
        data-entry-recursion
        :summary="recursionSummary"
        closed
        form
      >
        <FormField data-form-cell label="Steps at most" name="recursion_max" :error="err('scope.recursion_max')" :help="HELP.recursionMax">
          <UInput
            data-entry-recursion-max
            type="number"
            min="0"
            :model-value="numberText(effectiveSpec.scope.recursion_max)"
            :disabled="isReadonly"
            class="w-28"
            @update:model-value="setRecursionMax"
          />
        </FormField>
        <FormField data-form-cell label="Only through others, from step" name="recursion_only" :error="err('scope.recursion_only')" :help="HELP.recursionOnly">
          <UInput
            data-entry-recursion-only
            type="number"
            min="0"
            :model-value="numberText(effectiveSpec.scope.recursion_only)"
            :disabled="isReadonly"
            class="w-28"
            @update:model-value="setRecursionOnly"
          />
        </FormField>
      </FormSection>

      <UAlert
        v-if="err('spec')"
        data-entry-form-error
        color="error"
        variant="subtle"
        :title="err('spec')"
        role="alert"
      />
    </template>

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
          cancel-when-clean
          @save="requestSave"
          @cancel="requestCancel"
        />
      </div>
    </Teleport>
  </form>
</template>
