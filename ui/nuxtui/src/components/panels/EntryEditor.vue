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
import TokenCount from '@/components/tokens/TokenCount.vue';
import { computed, ref, useId, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCheckbox from '@nuxt/ui/components/Checkbox.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UCollapsible from '@nuxt/ui/components/Collapsible.vue';
import UFormField from '@nuxt/ui/components/FormField.vue';
import UFieldGroup from '@nuxt/ui/components/FieldGroup.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import UTabs from '@nuxt/ui/components/Tabs.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import FormFooter from '@/components/container/FormFooter.vue';
import CompressReview from './CompressReview.vue';
import { useManualCompression } from '@/stores';
import {
  detectPlatform,
  isInteractiveTarget,
  shortcutBlocked,
  shortcutKeys,
} from '@/app/hotkeys';
import { icons } from '@/design/icons';
import { cloneValue } from '@/shared/json';
import {
  LORE_SURFACES,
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
  }>(),
  { readonly: false, saving: false, footerTarget: null, baseline: undefined, embedded: false },
);

const emit = defineEmits<{
  save: [EntryEditorOutput];
  cancel: [];
  change: [EntryEditorOutput];
}>();

const PROBABILITY_ENABLE_DEFAULT = 50;
const PRIORITY_HELP =
  'Prompt order: lower numbers run earlier (default 1000). Entry list order is separate and owned by list reordering.';
const IGNORE_BUDGET_HINT =
  'Exempt from lore pool, append cap, and lore trimming; always counted in LB/MCW; display only, server enforces';
const SURFACES_HINT =
  'Surfaces restrict which prompt surfaces may place this entry. Empty means all surfaces.';
const TRIGGER_HINT =
  'Methods combine with OR in order: turn cadence, keyword/score, probability. Only configured fields are set; no configured method means always-on.';
const CADENCE_HELP =
  'Fires on the configured interval using the zero-based main-response index (greeting = 0). Off leaves the turn trigger unset.';
const KEYWORD_HELP =
  'Entries without keywords never scan or score. No configured trigger method means always-on.';
const BM25_HELP =
  'BM25 runs in pass 0 only on a keyword miss; recursion re-tests keywords only. Opens automatically when configured.';
const PROBABILITY_HELP =
  'Blank leaves the probability method unset; 0 explicitly disables it (never falls back to always-on). Rolls at most once per pull and never in recursion.';
const GATE_HELP =
  'The entry rolls once at the start of each pull; a failed roll keeps it out, and a passed roll leaves cadence and keywords to decide. Gated entries are always transient.';
const COOLDOWN_HELP =
  'Turns the entry stays out after being placed. 0 is off. Entries with a cooldown are always transient.';
const RECURSION_HELP =
  'Keyword-only passes scan text activated by earlier passes; recursion_only requires keywords and cannot combine with probability (including 0) or an on-turn count, and cannot exceed recursion max.';

const uid = useId();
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
const bm25Expanded = ref(initialSpec.match.score_match !== undefined);
const keywordInput = ref('');
const compressing = ref(false);
const manualCompression = useManualCompression();

const surfaceOptions: { label: string; value: LoreSurface }[] = [
  { label: 'User', value: 'user' },
  { label: 'Party', value: 'party' },
  { label: 'Universe', value: 'universe' },
];
const scopeOptions: { label: string; field: ScopeBooleanField }[] = [
  { label: 'Chat rows', field: 'chat' },
  { label: 'Instructions', field: 'instructions' },
  { label: 'Active party', field: 'active_party' },
  { label: 'Lore corpus', field: 'lorebooks' },
];
const turnTypeItems: { label: string; value: LoreTurnType }[] = [
  { label: 'User turns', value: 'user' },
  { label: 'Universe turns', value: 'universe' },
  { label: 'Any turn', value: 'any' },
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
  props.variant === 'character-block' ? 'Block content' : 'Description',
);
const descriptionHelp = computed(() =>
  props.variant === 'character-block'
    ? 'Block content may be blank; the server skips empty blocks.'
    : 'Required. Trigger matching uses this text; the server trims it on write.',
);
const hasOnTurnCount = computed(() => effectiveSpec.value.on_turn_count !== undefined);
const hasProbability = computed(() => effectiveSpec.value.probability !== undefined);
const hasScoreMatch = computed(() => effectiveSpec.value.match.score_match !== undefined);
const scoreEnabled = computed(() => {
  const block = effectiveSpec.value.match.score_match;
  return block !== undefined && block.enabled !== false;
});
const bm25Value = computed<LoreBm25Value | undefined>(
  () => effectiveSpec.value.match.score_match?.BM25,
);
const bm25Summary = computed(() => {
  const block = effectiveSpec.value.match.score_match;
  if (!block) return 'Not configured';
  if (block.enabled === false) return 'Configured - disabled';
  const parts: string[] = [];
  if (typeof block.BM25?.k === 'number') parts.push(`k=${block.BM25.k}`);
  if (typeof block.BM25?.b === 'number') parts.push(`b=${block.BM25.b}`);
  if (typeof block.BM25?.tk === 'number') parts.push(`top-k=${block.BM25.tk}`);
  return parts.length > 0 ? `Configured - ${parts.join(', ')}` : 'Configured';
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
  keywordInput.value = '';
  compressing.value = false;
  if (mode.value === 'json') jsonText.value = specToJson(spec);
  bm25Expanded.value = spec.match.score_match !== undefined;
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

watch(
  () => effectiveSpec.value.match.score_match !== undefined,
  (configured, wasConfigured) => {
    if (configured && !wasConfigured) bm25Expanded.value = true;
  },
);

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

function setTurnCadenceEnabled(checked: unknown): void {
  if (checked === true) {
    if (hasOnTurnCount.value) return;
    patchSpec((next) => {
      next.on_turn_count = 1;
    });
    return;
  }
  patchSpec((next) => {
    delete next.on_turn_count;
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

function setKeywordInput(value: unknown): void {
  if (isReadonly.value) return;
  keywordInput.value = toText(value);
}

function onKeywordEnter(event: KeyboardEvent): void {
  if (shortcutBlocked(event, 'Enter')) return;
  if (isInteractiveTarget(event.target)) return;
  if (!addKeywordFromInput()) return;
  event.preventDefault();
}

function addKeywordFromInput(): boolean {
  if (isReadonly.value) return false;
  const tokens = keywordInput.value
    .split(/[\n,]/)
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
  if (tokens.length === 0) return false;
  patchSpec((next) => {
    const existing = new Set(next.match.keyword.list);
    const merged = [...next.match.keyword.list];
    for (const token of tokens) {
      if (existing.has(token)) continue;
      existing.add(token);
      merged.push(token);
    }
    next.match.keyword.list = merged;
  });
  keywordInput.value = '';
  return true;
}

function removeKeyword(keyword: string): void {
  patchSpec((next) => {
    next.match.keyword.list = next.match.keyword.list.filter((item) => item !== keyword);
  });
}

function setBm25Expanded(value: unknown): void {
  bm25Expanded.value = value === true;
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

function setProbabilityEnabled(checked: unknown): void {
  if (checked === true) {
    if (hasProbability.value) return;
    patchSpec((next) => {
      next.probability = PROBABILITY_ENABLE_DEFAULT;
    });
    return;
  }
  patchSpec((next) => {
    delete next.probability;
    delete next.probability_gate;
  });
}

function setProbabilityGate(checked: unknown): void {
  patchSpec((next) => {
    if (checked === true) next.probability_gate = true;
    else delete next.probability_gate;
  });
}

function setCooldown(value: unknown): void {
  const parsed = parseNumericInput(value);
  if (parsed.kind === 'invalid') return;
  patchSpec((next) => {
    if (parsed.kind === 'empty' || parsed.value === 0) delete next.cooldown;
    else next.cooldown = parsed.value;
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
  bm25Expanded.value = parsed.spec.match.score_match !== undefined;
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
  if (dirty.value) {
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
    if (!isReadonly.value && !props.saving && dirty.value) {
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
    class="flex min-w-0 flex-col gap-4"
    novalidate
    @submit.prevent="requestSave"
    @keydown="onKeydown"
  >
    <UFormField
      label="Key / title"
      name="key"
      :error="err('key')"
      help="Server trims the key; it must be non-blank."
    >
      <UInput
        data-entry-key
        :model-value="draftKey"
        placeholder="Entry key / title"
        class="w-full"
        :disabled="isReadonly"
        @update:model-value="setKey"
      />
    </UFormField>

    <UCard as="section" data-entry-general :ui="{ body: 'flex min-w-0 flex-col gap-3' }">
      <template #header>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 :id="`${uid}-general`" class="text-sm font-semibold text-highlighted">General</h3>
          <div data-entry-mode>
            <UTabs
              :items="modeItems"
              :model-value="mode"
              :content="false"
              variant="pill"
              color="primary"
              size="sm"
              @update:model-value="onModeSelect"
            />
          </div>
        </div>
      </template>

      <template v-if="mode === 'form'">
        <UFormField
          :label="descriptionLabel"
          name="description"
          :error="err('description')"
          :help="descriptionHelp"
        >
          <UTextarea
            data-entry-description
            :model-value="effectiveSpec.description"
            :rows="6"
            :disabled="isReadonly"
            class="w-full"
            @update:model-value="setDescription"
          />
          <TokenCount :text="effectiveSpec.description" />
        </UFormField>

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
          class="min-h-11 self-start"
          :disabled="effectiveSpec.description.trim().length === 0"
          @click="compressing = true"
        />

        <UFormField label="Priority" name="priority" :error="err('priority')" :help="PRIORITY_HELP">
          <UInput
            data-entry-priority
            type="number"
            placeholder="1000"
            :model-value="numberText(effectiveSpec.priority)"
            :disabled="isReadonly"
            class="w-32"
            @update:model-value="setPriority"
          />
        </UFormField>

        <div class="flex flex-col gap-2">
          <USwitch
            label="Enabled"
            :model-value="effectiveSpec.enabled"
            :disabled="isReadonly"
            data-entry-enabled
            @update:model-value="setEnabled"
          />
          <p v-if="err('enabled')" class="text-xs text-error" role="alert">{{ err('enabled') }}</p>
        </div>

        <div class="flex flex-col gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <USwitch
              label="Ignore lore budget (force into context)"
              :model-value="effectiveSpec.ignore_budget"
              :disabled="isReadonly"
              data-entry-ignore-budget
              @update:model-value="setIgnoreBudget"
            />
            <UBadge
              data-entry-ignore-budget-badge
              label="Hard insert"
              :color="effectiveSpec.ignore_budget ? 'warning' : 'neutral'"
              variant="subtle"
              size="sm"
            />
          </div>
          <p class="text-xs text-muted">{{ IGNORE_BUDGET_HINT }}</p>
          <p v-if="err('ignore_budget')" class="text-xs text-error" role="alert">
            {{ err('ignore_budget') }}
          </p>
        </div>

        <div class="flex flex-col gap-2">
          <USwitch
            label="Transient"
            :model-value="effectiveSpec.transient"
            :disabled="isReadonly"
            data-entry-transient
            @update:model-value="setTransient"
          />
          <p class="text-xs text-muted">
            Transient entries render every pull in the transient section; probability hits also
            make an entry transient.
          </p>
          <p v-if="err('transient')" class="text-xs text-error" role="alert">
            {{ err('transient') }}
          </p>
        </div>

        <div class="flex flex-col gap-2">
          <span class="text-sm font-medium text-highlighted">Surfaces</span>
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
          <p class="text-xs text-muted">{{ SURFACES_HINT }}</p>
          <p v-if="err('surfaces')" class="text-xs text-error" role="alert">
            {{ err('surfaces') }}
          </p>
        </div>

        <div class="flex flex-col gap-2">
          <span class="text-sm font-medium text-highlighted">Trigger scan scope</span>
          <p class="text-xs text-muted">Selects where keyword/BM25 matching scans.</p>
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
        </div>

        <UAlert
          v-if="err('spec')"
          data-entry-form-error
          color="error"
          variant="subtle"
          :title="err('spec')"
          role="alert"
        />
      </template>

      <template v-else>
        <div class="flex min-w-0 flex-col gap-2">
          <p class="text-xs text-muted">
            Edit the full spec JSON. Unknown extra fields are preserved. Switching to Form is only
            allowed when the JSON is valid.
          </p>
          <UAlert
            v-if="jsonErrors.length > 0"
            data-entry-json-errors
            color="error"
            variant="subtle"
            title="Spec JSON has errors"
            :description="jsonErrors.join('; ')"
            role="alert"
          />
          <UTextarea
            data-entry-json
            :model-value="jsonText"
            :rows="16"
            :disabled="isReadonly"
            spellcheck="false"
            aria-label="Spec JSON"
            placeholder="{}"
            class="w-full font-mono text-meta"
            @update:model-value="setJsonText"
          />
        </div>
      </template>
    </UCard>

    <template v-if="mode === 'form'">
      <UCard as="section" data-entry-triggers description="Configure turn, keyword/score, and probability methods. Configured methods combine as documented below." :ui="{ body: 'flex min-w-0 flex-col gap-3' }">
        <template #title><h3 :id="`${uid}-triggers`" class="text-sm font-semibold text-highlighted">Triggers</h3></template>
        <p class="text-xs text-muted">{{ TRIGGER_HINT }}</p>
        <p v-if="err('match')" class="text-xs text-error" role="alert">{{ err('match') }}</p>

        <div class="flex flex-col gap-2">
          <h4 class="text-sm font-medium text-highlighted">Turn</h4>
          <UFormField
            label="Turn type"
            name="turn_type"
            :error="err('turn_type')"
            help="Which chat turn roles keyword matching scans."
          >
            <USelect
              data-entry-turn-type
              :items="turnTypeItems"
              :model-value="effectiveSpec.turn_type"
              :disabled="isReadonly"
              class="w-full max-w-56"
              @update:model-value="setTurnType"
            />
          </UFormField>
          <USwitch
            label="Turn cadence (every N turns)"
            :model-value="hasOnTurnCount"
            :disabled="isReadonly"
            data-entry-turn-cadence-toggle
            @update:model-value="setTurnCadenceEnabled"
          />
          <UFormField
            label="Every N turns"
            name="on_turn_count"
            :error="err('on_turn_count')"
            :help="CADENCE_HELP"
          >
            <UInput
              data-entry-on-turn-count
              type="number"
              min="0"
              placeholder="Unset"
              :model-value="numberText(effectiveSpec.on_turn_count)"
              :disabled="isReadonly || !hasOnTurnCount"
              class="w-32"
              @update:model-value="setOnTurnCount"
            />
          </UFormField>
        </div>

        <div class="flex flex-col gap-2">
          <h4 class="text-sm font-medium text-highlighted">Keyword</h4>
          <div class="flex flex-col gap-2">
            <span class="text-sm font-medium text-highlighted">Keywords</span>
            <ul
              v-if="effectiveSpec.match.keyword.list.length > 0"
              data-entry-keyword-list
              class="flex flex-wrap gap-2"
            >
              <li
                v-for="keyword in effectiveSpec.match.keyword.list"
                :key="keyword"
                data-entry-keyword-token
                class="flex items-center gap-1 rounded-md border border-default bg-elevated px-2 py-1"
              >
                <span class="font-mono text-sm text-highlighted">{{ keyword }}</span>
                <UButton
                  :data-entry-keyword-remove="keyword"
                  :icon="icons.close"
                  :aria-label="`Remove keyword ${keyword}`"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  square
                  :disabled="isReadonly"
                  @click="removeKeyword(keyword)"
                 class="touch-target touch-square"/>
              </li>
            </ul>
            <UFieldGroup class="flex w-full flex-wrap items-center gap-2">
              <UInput
                data-entry-keyword-input
                :model-value="keywordInput"
                placeholder="Add keywords (comma or newline separated)"
                :disabled="isReadonly"
                class="min-w-0 flex-1"
                @update:model-value="setKeywordInput"
                @keydown.enter="onKeywordEnter"
              />
              <UButton
                data-entry-keyword-add
                label="Add"
                color="neutral"
                variant="outline"
                :disabled="isReadonly || keywordInput.trim().length === 0"
                @click="addKeywordFromInput"
               class="touch-target touch-square"/>
            </UFieldGroup>
            <p class="text-xs text-muted">{{ KEYWORD_HELP }}</p>
            <p v-if="err('match.keyword.list')" class="text-xs text-error" role="alert">
              {{ err('match.keyword.list') }}
            </p>
            <p v-if="err('match.keyword')" class="text-xs text-error" role="alert">
              {{ err('match.keyword') }}
            </p>
          </div>

          <USwitch
            label="Fuzzy keyword matching"
            :model-value="effectiveSpec.match.keyword.fuzzy"
            :disabled="isReadonly"
            data-entry-fuzzy
            @update:model-value="setFuzzy"
          />
          <p v-if="err('match.keyword.fuzzy')" class="text-xs text-error" role="alert">
            {{ err('match.keyword.fuzzy') }}
          </p>

          <div class="flex flex-wrap gap-3">
            <UFormField
              label="Match turns"
              name="match_turns"
              :error="err('match.match_turns')"
            >
              <UInput
                data-entry-match-turns
                type="number"
                min="0"
                placeholder="4"
                :model-value="numberText(effectiveSpec.match.match_turns)"
                :disabled="isReadonly"
                class="w-32"
                @update:model-value="setMatchTurns"
              />
            </UFormField>
            <UFormField
              label="Match token window"
              name="match_token_window"
              :error="err('match.match_token_window')"
            >
              <UInput
                data-entry-match-token-window
                type="number"
                min="0"
                placeholder="2000"
                :model-value="numberText(effectiveSpec.match.match_token_window)"
                :disabled="isReadonly"
                class="w-36"
                @update:model-value="setMatchTokenWindow"
              />
            </UFormField>
          </div>
          <p class="text-xs text-muted">
            The match window only applies when a keyword/score method scans text.
          </p>

          <UCollapsible :open="bm25Expanded" @update:open="setBm25Expanded">
            <template v-slot:default="{ open }">
              <UButton
                data-entry-bm25-toggle
                :icon="open ? icons.chevronDown : icons.chevronRight"
                :aria-expanded="open"
                color="neutral"
                variant="ghost"
                size="sm"
                class="touch-target max-w-full justify-start whitespace-normal text-left"
              >
                <span class="min-w-0 whitespace-normal">Score match fallback (BM25) - {{ bm25Summary }}</span>
              </UButton>
            </template>
            <template #content>
              <div data-entry-bm25 class="mt-2 flex flex-col gap-2">
                <USwitch
                  label="Enable BM25 score fallback on keyword misses"
                  :model-value="scoreEnabled"
                  :disabled="isReadonly"
                  data-entry-bm25-enable
                  @update:model-value="setScoreEnabled"
                />
                <p v-if="err('match.score_match')" class="text-xs text-error" role="alert">
                  {{ err('match.score_match') }}
                </p>
                <p v-if="err('match.score_match.enabled')" class="text-xs text-error" role="alert">
                  {{ err('match.score_match.enabled') }}
                </p>
                <p v-if="err('match.score_match.BM25')" class="text-xs text-error" role="alert">
                  {{ err('match.score_match.BM25') }}
                </p>
                <div class="flex flex-wrap gap-3">
                  <UFormField
                    label="BM25 k"
                    name="bm25_k"
                    :error="err('match.score_match.BM25.k')"
                  >
                    <UInput
                      data-entry-bm25-k
                      type="number"
                      step="0.1"
                      placeholder="k"
                      :model-value="numberText(bm25Value?.k)"
                      :disabled="isReadonly || !hasScoreMatch"
                      class="w-24"
                      @update:model-value="setBm25('k', $event)"
                    />
                  </UFormField>
                  <UFormField
                    label="BM25 b"
                    name="bm25_b"
                    :error="err('match.score_match.BM25.b')"
                  >
                    <UInput
                      data-entry-bm25-b
                      type="number"
                      step="0.05"
                      placeholder="b"
                      :model-value="numberText(bm25Value?.b)"
                      :disabled="isReadonly || !hasScoreMatch"
                      class="w-24"
                      @update:model-value="setBm25('b', $event)"
                    />
                  </UFormField>
                  <UFormField
                    label="BM25 top-k"
                    name="bm25_tk"
                    :error="err('match.score_match.BM25.tk')"
                  >
                    <UInput
                      data-entry-bm25-tk
                      type="number"
                      placeholder="top-k"
                      :model-value="numberText(bm25Value?.tk)"
                      :disabled="isReadonly || !hasScoreMatch"
                      class="w-24"
                      @update:model-value="setBm25('tk', $event)"
                    />
                  </UFormField>
                </div>
                <p class="text-xs text-muted">{{ BM25_HELP }}</p>
              </div>
            </template>
          </UCollapsible>
        </div>

        <div class="flex flex-col gap-2">
          <h4 class="text-sm font-medium text-highlighted">Probability</h4>
          <USwitch
            label="Enable probability trigger"
            :model-value="hasProbability"
            :disabled="isReadonly"
            data-entry-probability-toggle
            @update:model-value="setProbabilityEnabled"
          />
          <UFormField :error="err('probability_gate')" :help="GATE_HELP">
            <USwitch
              label="Use probability as a gate"
              :model-value="effectiveSpec.probability_gate === true"
              :disabled="isReadonly || !hasProbability"
              data-entry-probability-gate
              @update:model-value="setProbabilityGate"
            />
          </UFormField>
          <UFormField
            label="Probability (0-100)"
            name="probability"
            :error="err('probability')"
            :help="PROBABILITY_HELP"
          >
            <UInput
              data-entry-probability
              type="number"
              min="0"
              max="100"
              placeholder="Unset"
              :model-value="numberText(effectiveSpec.probability)"
              :disabled="isReadonly || !hasProbability"
              class="w-32"
              @update:model-value="setProbability"
            />
          </UFormField>
          <UAlert
            v-if="effectiveSpec.probability === 0"
            data-entry-probability-zero
            color="info"
            variant="subtle"
            title="Probability 0 explicitly disables the probability method; it does not fall back to always-on."
          />
        </div>

        <UFormField label="Cooldown (turns)" name="cooldown" :error="err('cooldown')" :help="COOLDOWN_HELP">
          <UInput
            data-entry-cooldown
            type="number"
            min="0"
            placeholder="0"
            :model-value="numberText(effectiveSpec.cooldown)"
            :disabled="isReadonly"
            class="w-32"
            @update:model-value="setCooldown"
          />
        </UFormField>
      </UCard>

      <UCard as="section" data-entry-recursion :ui="{ body: 'flex min-w-0 flex-col gap-3' }">
        <template #title><h3 :id="`${uid}-recursion`" class="text-sm font-semibold text-highlighted">Recursion</h3></template>
        <div class="flex flex-wrap gap-3">
          <UFormField
            label="Recursion max"
            name="recursion_max"
            :error="err('scope.recursion_max')"
          >
            <UInput
              data-entry-recursion-max
              type="number"
              min="0"
              placeholder="1"
              :model-value="numberText(effectiveSpec.scope.recursion_max)"
              :disabled="isReadonly"
              class="w-32"
              @update:model-value="setRecursionMax"
            />
          </UFormField>
          <UFormField
            label="Recursion only"
            name="recursion_only"
            :error="err('scope.recursion_only')"
          >
            <UInput
              data-entry-recursion-only
              type="number"
              min="0"
              placeholder="0"
              :model-value="numberText(effectiveSpec.scope.recursion_only)"
              :disabled="isReadonly"
              class="w-32"
              @update:model-value="setRecursionOnly"
            />
          </UFormField>
        </div>
        <p class="text-xs text-muted">{{ RECURSION_HELP }}</p>
      </UCard>
    </template>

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
