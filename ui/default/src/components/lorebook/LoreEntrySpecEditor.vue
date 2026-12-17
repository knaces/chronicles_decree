<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Checkbox, Fieldset, InputText, Message, MultiSelect, Select, Tag, Textarea } from 'openvue';
import {
  PROMPT_SCOPE_OPTIONS,
  asArray,
  deepEqualJson,
  fieldDomId,
  isPlainObject,
} from '../collections/collection-helpers';
import {
  LORE_TURN_TYPE_OPTIONS,
  PROBABILITY_ZERO_NOTE,
  RECURSION_ONLY_NOTE,
  SURFACES_NOTE,
  formatKeywords,
  isExplicitProbabilityZero,
  numberText,
  parseKeywords,
  parseOptionalNumber,
  specKeywords,
  specKeywordBlock,
  specMatch,
  specScope,
} from './lorebook-helpers';

// Structured editor for one lore entry `spec` object (lore.Spec server shape):
// description, placement/scope, triggers (match/keywords/on-turn/probability),
// recursion limits, and score-match BM25 knobs. Emits a full updated spec
// object; only real server fields are edited and optional clears delete keys.

const props = withDefaults(
  defineProps<{
    modelValue: Record<string, unknown>;
    disabled?: boolean;
    pathPrefix?: string;
  }>(),
  {
    disabled: false,
    pathPrefix: 'spec',
  },
);

const emit = defineEmits<{
  (event: 'update:modelValue', value: Record<string, unknown>): void;
}>();

const prefix = computed(() => props.pathPrefix);
const spec = computed<Record<string, unknown>>(() =>
  isPlainObject(props.modelValue) ? props.modelValue : {},
);
const scope = computed(() => specScope(spec.value));
const match = computed(() => specMatch(spec.value));
const keywordBlock = computed(() => specKeywordBlock(spec.value));
const scoreMatch = computed<Record<string, unknown>>(() =>
  isPlainObject(match.value.score_match) ? (match.value.score_match as Record<string, unknown>) : {},
);
const bm25 = computed<Record<string, unknown>>(() =>
  isPlainObject(scoreMatch.value.BM25) ? (scoreMatch.value.BM25 as Record<string, unknown>) : {},
);
const surfaces = computed<string[]>(() =>
  asArray<unknown>(spec.value.surfaces).filter((entry): entry is string => typeof entry === 'string'),
);
const compressed = computed(() =>
  typeof spec.value.compressed === 'string' ? spec.value.compressed : '',
);

function fid(path: string): string {
  return fieldDomId(`${prefix.value}.${path}`);
}

function cloneSpec(): Record<string, unknown> {
  try {
    const cloned = JSON.parse(JSON.stringify(props.modelValue ?? {})) as unknown;
    if (isPlainObject(cloned)) return cloned;
  } catch {
    // fall through to shallow clone
  }
  return { ...(props.modelValue ?? {}) };
}

function commit(next: Record<string, unknown>): void {
  if (props.disabled) return;
  emit('update:modelValue', next);
}

/** Set (or remove) a nested spec value by path. Creates missing objects. */
function setAtPath(path: string[], value: unknown, remove: boolean): void {
  if (props.disabled) return;
  const next = cloneSpec();
  let cursor: Record<string, unknown> = next;
  for (let i = 0; i < path.length - 1; i += 1) {
    const key = path[i] as string;
    const child = cursor[key];
    if (!isPlainObject(child)) {
      if (remove) return;
      cursor[key] = {};
    } else {
      cursor[key] = { ...child };
    }
    cursor = cursor[key] as Record<string, unknown>;
  }
  const last = path[path.length - 1] as string;
  if (remove) delete cursor[last];
  else cursor[last] = value;
  commit(next);
}

function setStringAt(path: string[], next: string | undefined | null): void {
  const trimmed = typeof next === 'string' ? next : '';
  if (trimmed.length === 0) setAtPath(path, undefined, true);
  else setAtPath(path, next, false);
}

function setNumberAt(
  path: string[],
  raw: string | undefined,
  opts: { integer?: boolean } = {},
): void {
  const text = (raw ?? '').trim();
  if (text.length === 0) {
    setAtPath(path, undefined, true);
    return;
  }
  const parsed = parseOptionalNumber(text);
  if (parsed === null) return;
  if (opts.integer && !Number.isInteger(parsed)) return;
  setAtPath(path, parsed, false);
}

function setBoolAt(path: string[], next: unknown): void {
  setAtPath(path, Boolean(next), false);
}

// --- Keywords text (local typing state, resynced from the spec) -------------

const keywordsText = ref(formatKeywords(specKeywords(spec.value)));
let lastKeywords = specKeywords(spec.value);

function syncKeywords(raw: unknown): void {
  const next = specKeywords({ match: { keyword: { list: raw } } });
  const typed = parseKeywords(keywordsText.value);
  if (deepEqualJson(next, lastKeywords) && deepEqualJson(typed, lastKeywords)) return;
  lastKeywords = next;
  keywordsText.value = formatKeywords(next);
}

watch(
  () => spec.value,
  (next) => {
    syncKeywords(specKeywordBlock(next).list);
  },
  { deep: true },
);

function onKeywordsInput(text: string | undefined): void {
  keywordsText.value = text ?? '';
  const next = parseKeywords(keywordsText.value);
  lastKeywords = next;
  setAtPath(['match', 'keyword', 'list'], next, false);
}

const keywordTags = computed(() => parseKeywords(keywordsText.value).slice(0, 12));

function setSurfaces(next: unknown): void {
  const values = asArray<unknown>(next).filter(
    (entry): entry is string => typeof entry === 'string',
  );
  setAtPath(['surfaces'], values, false);
}

function setTurnType(next: string | null | undefined): void {
  setStringAt(['turn_type'], next ?? '');
}

function setScoreEnabled(next: unknown): void {
  setAtPath(['match', 'score_match', 'enabled'], Boolean(next), false);
}
</script>

<template>
  <div class="u-col u-gap-3">
    <Fieldset legend="Content">
      <div class="u-col u-gap-3">
        <div class="u-col u-gap-1">
          <label :for="fid('description')">Description <span aria-hidden="true">*</span></label>
          <Textarea
            :id="fid('description')"
            :data-field="`${prefix}.description`"
            :model-value="typeof spec.description === 'string' ? spec.description : ''"
            :rows="6"
            :disabled="disabled"
            style="width: 100%"
            @update:model-value="(next: string | undefined) => setAtPath(['description'], next ?? '', false)"
          />
          <small class="u-muted">
            Trigger matching always uses this text; compressed render text only changes what is
            injected into the prompt.
          </small>
        </div>
        <div v-if="compressed" class="u-col u-gap-1">
          <label :for="fid('compressed')">Compressed render text (server-managed)</label>
          <Textarea
            :id="fid('compressed')"
            :model-value="compressed"
            :rows="2"
            disabled
            style="width: 100%"
          />
        </div>
      </div>
    </Fieldset>

    <Fieldset legend="Placement and scope">
      <div class="u-col u-gap-3">
        <div class="u-flex u-gap-3" style="flex-wrap: wrap; align-items: flex-end">
          <div class="u-col u-gap-1" style="min-width: 13rem">
            <label :for="fid('surfaces')">Surfaces</label>
            <MultiSelect
              :input-id="fid('surfaces')"
              :model-value="surfaces"
              :options="PROMPT_SCOPE_OPTIONS"
              option-label="label"
              option-value="value"
              display="chip"
              placeholder="All surfaces"
              size="small"
              :disabled="disabled"
              @update:model-value="setSurfaces"
            />
            <small class="u-muted">{{ SURFACES_NOTE }}</small>
          </div>
          <div class="u-col u-gap-1" style="min-width: 10rem">
            <label :for="fid('turn_type')">Turn type</label>
            <Select
              :input-id="fid('turn_type')"
              :model-value="typeof spec.turn_type === 'string' && spec.turn_type ? spec.turn_type : null"
              :options="LORE_TURN_TYPE_OPTIONS"
              option-label="label"
              option-value="value"
              placeholder="Default (user)"
              show-clear
              size="small"
              :disabled="disabled"
              @update:model-value="setTurnType"
            />
          </div>
          <div class="u-col u-gap-1" style="width: 8rem">
            <label :for="fid('priority')">Priority</label>
            <InputText
              :id="fid('priority')"
              :data-field="`${prefix}.priority`"
              type="number"
              size="small"
              placeholder="1000"
              :model-value="numberText(spec.priority)"
              :disabled="disabled"
              @update:model-value="(next: string | undefined) => setNumberAt(['priority'], next, { integer: true })"
            />
          </div>
        </div>

        <div class="u-flex u-gap-3" style="flex-wrap: wrap; align-items: center">
          <label class="u-flex u-gap-2" style="align-items: center">
            <Checkbox
              :model-value="spec.enabled !== false"
              binary
              :disabled="disabled"
              @update:model-value="(next: unknown) => setBoolAt(['enabled'], next)"
            />
            Enabled
          </label>
          <label class="u-flex u-gap-1" style="align-items: center">
            <Checkbox
              :model-value="spec.transient === true"
              binary
              :disabled="disabled"
              @update:model-value="(next: unknown) => setBoolAt(['transient'], next)"
            />
            Transient
          </label>
          <label class="u-flex u-gap-1" style="align-items: center">
            <Checkbox
              :model-value="spec.ignore_budget === true"
              binary
              :disabled="disabled"
              @update:model-value="(next: unknown) => setBoolAt(['ignore_budget'], next)"
            />
            Ignore lore budget
          </label>
        </div>

        <div class="u-flex u-gap-3" style="flex-wrap: wrap; align-items: center">
          <span class="u-muted" style="font-size: 0.82rem">Trigger scope (where matching scans):</span>
          <label class="u-flex u-gap-1" style="align-items: center">
            <Checkbox
              :model-value="scope.chat !== false"
              binary
              :disabled="disabled"
              @update:model-value="(next: unknown) => setBoolAt(['scope', 'chat'], next)"
            />
            Chat rows
          </label>
          <label class="u-flex u-gap-1" style="align-items: center">
            <Checkbox
              :model-value="scope.instructions === true"
              binary
              :disabled="disabled"
              @update:model-value="(next: unknown) => setBoolAt(['scope', 'instructions'], next)"
            />
            Instructions
          </label>
          <label class="u-flex u-gap-1" style="align-items: center">
            <Checkbox
              :model-value="scope.active_party !== false"
              binary
              :disabled="disabled"
              @update:model-value="(next: unknown) => setBoolAt(['scope', 'active_party'], next)"
            />
            Active party
          </label>
          <label class="u-flex u-gap-1" style="align-items: center">
            <Checkbox
              :model-value="scope.lorebooks === true"
              binary
              :disabled="disabled"
              @update:model-value="(next: unknown) => setBoolAt(['scope', 'lorebooks'], next)"
            />
            Lore corpus
          </label>
        </div>
      </div>
    </Fieldset>

    <Fieldset legend="Triggers">
      <div class="u-col u-gap-3">
        <div class="u-col u-gap-1">
          <label :for="fid('match.keyword.list')">Keywords</label>
          <InputText
            :id="fid('match.keyword.list')"
            :data-field="`${prefix}.match.keyword.list`"
            :model-value="keywordsText"
            :disabled="disabled"
            placeholder="comma or newline separated"
            @update:model-value="onKeywordsInput"
          />
          <div v-if="keywordTags.length > 0" class="u-flex u-gap-1" style="flex-wrap: wrap">
            <Tag v-for="keyword in keywordTags" :key="keyword" :value="keyword" severity="secondary" />
          </div>
          <small class="u-muted">
            Entries without keywords never scan or score; an empty trigger config is always-on.
          </small>
        </div>
        <label class="u-flex u-gap-2" style="align-items: center">
          <Checkbox
            :model-value="keywordBlock.fuzzy !== false"
            binary
            :disabled="disabled"
            @update:model-value="(next: unknown) => setAtPath(['match', 'keyword', 'fuzzy'], Boolean(next), false)"
          />
          Fuzzy keyword matching
        </label>

        <div class="u-flex u-gap-3" style="flex-wrap: wrap; align-items: flex-end">
          <div class="u-col u-gap-1" style="width: 9rem">
            <label :for="fid('on_turn_count')">On-turn count</label>
            <InputText
              :id="fid('on_turn_count')"
              :data-field="`${prefix}.on_turn_count`"
              type="number"
              size="small"
              placeholder="Off"
              :model-value="numberText(spec.on_turn_count)"
              :disabled="disabled"
              @update:model-value="(next: string | undefined) => setNumberAt(['on_turn_count'], next, { integer: true })"
            />
          </div>
          <div class="u-col u-gap-1" style="width: 9rem">
            <label :for="fid('probability')">Probability (0-100)</label>
            <InputText
              :id="fid('probability')"
              :data-field="`${prefix}.probability`"
              type="number"
              size="small"
              placeholder="Off"
              :model-value="numberText(spec.probability)"
              :disabled="disabled"
              @update:model-value="(next: string | undefined) => setNumberAt(['probability'], next)"
            />
          </div>
          <div class="u-col u-gap-1" style="width: 9rem">
            <label :for="fid('match.match_turns')">Match turns</label>
            <InputText
              :id="fid('match.match_turns')"
              :data-field="`${prefix}.match.match_turns`"
              type="number"
              size="small"
              placeholder="4"
              :model-value="numberText(match.match_turns)"
              :disabled="disabled"
              @update:model-value="(next: string | undefined) => setNumberAt(['match', 'match_turns'], next, { integer: true })"
            />
          </div>
          <div class="u-col u-gap-1" style="width: 9rem">
            <label :for="fid('match.match_token_window')">Match token window</label>
            <InputText
              :id="fid('match.match_token_window')"
              :data-field="`${prefix}.match.match_token_window`"
              type="number"
              size="small"
              placeholder="2000"
              :model-value="numberText(match.match_token_window)"
              :disabled="disabled"
              @update:model-value="(next: string | undefined) => setNumberAt(['match', 'match_token_window'], next, { integer: true })"
            />
          </div>
        </div>
        <small class="u-muted">
          Methods combine with OR in order: cadence (on-turn count) -&gt; keyword/score -&gt;
          probability. No configured method means always-on.
        </small>
        <Message v-if="isExplicitProbabilityZero(spec)" severity="info" :closable="false" size="small">
          {{ PROBABILITY_ZERO_NOTE }}
        </Message>
      </div>
    </Fieldset>

    <Fieldset legend="Recursion">
      <div class="u-col u-gap-2">
        <div class="u-flex u-gap-3" style="flex-wrap: wrap; align-items: flex-end">
          <div class="u-col u-gap-1" style="width: 10rem">
            <label :for="fid('scope.recursion_max')">Recursion max</label>
            <InputText
              :id="fid('scope.recursion_max')"
              :data-field="`${prefix}.scope.recursion_max`"
              type="number"
              size="small"
              placeholder="1"
              :model-value="numberText(scope.recursion_max)"
              :disabled="disabled"
              @update:model-value="(next: string | undefined) => setNumberAt(['scope', 'recursion_max'], next, { integer: true })"
            />
          </div>
          <div class="u-col u-gap-1" style="width: 12rem">
            <label :for="fid('scope.recursion_only')">Recursion only</label>
            <InputText
              :id="fid('scope.recursion_only')"
              :data-field="`${prefix}.scope.recursion_only`"
              type="number"
              size="small"
              placeholder="0"
              :model-value="numberText(scope.recursion_only)"
              :disabled="disabled"
              @update:model-value="(next: string | undefined) => setNumberAt(['scope', 'recursion_only'], next, { integer: true })"
            />
          </div>
        </div>
        <small class="u-muted">{{ RECURSION_ONLY_NOTE }}</small>
      </div>
    </Fieldset>

    <Fieldset legend="Score match (BM25)" toggleable :collapsed="true">
      <div class="u-col u-gap-2">
        <label class="u-flex u-gap-2" style="align-items: center">
          <Checkbox
            :model-value="scoreMatch.enabled !== false"
            binary
            :disabled="disabled"
            @update:model-value="setScoreEnabled"
          />
          Enable BM25 score fallback on keyword misses
        </label>
        <div class="u-flex u-gap-3" style="flex-wrap: wrap; align-items: flex-end">
          <div class="u-col u-gap-1" style="width: 7rem">
            <label :for="fid('score_k')">BM25 k</label>
            <InputText
              :id="fid('score_k')"
              type="number"
              step="0.1"
              size="small"
              :model-value="numberText(bm25.k)"
              :disabled="disabled"
              @update:model-value="(next: string | undefined) => setNumberAt(['match', 'score_match', 'BM25', 'k'], next)"
            />
          </div>
          <div class="u-col u-gap-1" style="width: 7rem">
            <label :for="fid('score_b')">BM25 b</label>
            <InputText
              :id="fid('score_b')"
              type="number"
              step="0.05"
              size="small"
              :model-value="numberText(bm25.b)"
              :disabled="disabled"
              @update:model-value="(next: string | undefined) => setNumberAt(['match', 'score_match', 'BM25', 'b'], next)"
            />
          </div>
          <div class="u-col u-gap-1" style="width: 7rem">
            <label :for="fid('score_tk')">BM25 top-k</label>
            <InputText
              :id="fid('score_tk')"
              type="number"
              size="small"
              :model-value="numberText(bm25.tk)"
              :disabled="disabled"
              @update:model-value="(next: string | undefined) => setNumberAt(['match', 'score_match', 'BM25', 'tk'], next, { integer: true })"
            />
          </div>
        </div>
        <small class="u-muted">
          BM25 runs in pass 0 only on a keyword miss; recursion re-tests keywords only.
        </small>
      </div>
    </Fieldset>
  </div>
</template>
