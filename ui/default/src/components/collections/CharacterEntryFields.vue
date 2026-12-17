<script setup lang="ts">
import { computed } from 'vue';
import { Checkbox, Fieldset, InputText, Select, Tag, Textarea } from 'openvue';
import { useCollectionsStore } from '@/stores';
import type { CollectionKind } from '@/stores';
import {
  fieldDomId,
  formatTagList,
  getPathValue,
  isPlainObject,
  parseTagList,
} from './collection-helpers';
import {
  LORE_TURN_TYPE_OPTIONS,
  IGNORE_BUDGET_HELP,
  IGNORE_BUDGET_LABEL,
  PRIORITY_HELP,
  PROBABILITY_HELP,
  PROBABILITY_PLACEHOLDER,
  hasProbability,
  keywordList,
  numberText,
  parseOptionalNumber,
} from '../lorebook/lorebook-helpers';
import JsonFieldEditor from './JsonFieldEditor.vue';
import { useSyncedTextList } from './useSyncedTextList';

// Editor for one character.Entry block (description or notes): `content` plus
// the optional flat trigger fields (keywords, enabled, transient, priority,
// ignore_budget, turn_type, match_turns, match_token_window, on_turn_count,
// probability, scope). Writes the nested draft object at `pathPrefix`.

const props = withDefaults(
  defineProps<{
    kind: CollectionKind;
    pathPrefix: string;
    legend?: string;
    contentLabel?: string;
  }>(),
  {
    legend: 'Entry',
    contentLabel: 'Content',
  },
);

const collections = useCollectionsStore();

const value = computed<Record<string, unknown>>(
  () => collections.workspace(props.kind).draft?.value ?? {},
);
const entry = computed<Record<string, unknown>>(() => {
  const raw = getPathValue(value.value, props.pathPrefix);
  return isPlainObject(raw) ? raw : {};
});
const scopeValue = computed<Record<string, unknown>>(() =>
  isPlainObject(entry.value.scope) ? (entry.value.scope as Record<string, unknown>) : {},
);

function fid(field: string): string {
  return fieldDomId(`${props.pathPrefix}.${field}`);
}

function fieldData(field: string): string {
  return `${props.pathPrefix}.${field}`;
}

function cloneEntry(): Record<string, unknown> {
  try {
    const cloned = JSON.parse(JSON.stringify(entry.value)) as unknown;
    if (isPlainObject(cloned)) return cloned;
  } catch {
    // fall through to shallow clone
  }
  return { ...entry.value };
}

function write(patch: Record<string, unknown>): void {
  const next = cloneEntry();
  for (const [key, val] of Object.entries(patch)) {
    if (val === undefined) delete next[key];
    else next[key] = val;
  }
  collections.setField(props.kind, props.pathPrefix, next);
}

function setNumber(field: string, raw: string | undefined, opts: { integer?: boolean } = {}): void {
  const text = (raw ?? '').trim();
  if (text.length === 0) {
    write({ [field]: undefined });
    return;
  }
  const parsed = parseOptionalNumber(text);
  if (parsed === null) return;
  if (opts.integer && !Number.isInteger(parsed)) return;
  write({ [field]: parsed });
}

function setTurnType(next: string | null | undefined): void {
  write({ turn_type: next || undefined });
}

// Keywords text while typing; external edits resync through the shared helper.
const {
  text: keywordsText,
  onInput: onKeywordsInput,
} = useSyncedTextList({
  initial: entry.value.keywords,
  read: () => entry.value.keywords,
  format: formatTagList,
  parse: (text) => parseTagList(text, true),
  normalize: (raw) => parseTagList(formatTagList(raw)),
  write: (next) => write({ keywords: next }),
});

const keywordTags = computed(() => parseTagList(keywordsText.value, true).slice(0, 12));

const triggerConfigured = computed(() => {
  const current = entry.value;
  if (keywordList(current.keywords).length > 0) return true;
  if (hasProbability(current)) return true;
  if (typeof current.on_turn_count === 'number') return true;
  if (typeof current.match_turns === 'number' || typeof current.match_token_window === 'number') {
    return true;
  }
  if (current.enabled === false || current.transient === true || current.ignore_budget === true) {
    return true;
  }
  if (typeof current.priority === 'number' && current.priority !== 1000) return true;
  if (
    typeof current.turn_type === 'string' &&
    current.turn_type.length > 0 &&
    current.turn_type !== 'user'
  ) {
    return true;
  }
  if (isPlainObject(current.scope) && Object.keys(current.scope).length > 0) return true;
  return false;
});

function setScope(next: unknown): void {
  if (isPlainObject(next)) write({ scope: next });
}
</script>

<template>
  <Fieldset :legend="legend">
    <div class="u-col u-gap-3">
      <div class="u-col u-gap-1">
        <label :for="fid('content')">{{ contentLabel }} <span aria-hidden="true">*</span></label>
        <Textarea
          :id="fid('content')"
          :data-field="fieldData('content')"
          :model-value="typeof entry.content === 'string' ? entry.content : ''"
          :rows="5"
          style="width: 100%"
          @update:model-value="(next: string | undefined) => write({ content: next ?? '' })"
        />
      </div>

      <Fieldset legend="Trigger fields" toggleable :collapsed="!triggerConfigured">
        <div class="u-col u-gap-3">
          <div class="u-flex u-gap-3" style="flex-wrap: wrap; align-items: center">
            <label class="u-flex u-gap-1" style="align-items: center">
              <Checkbox
                :model-value="entry.enabled !== false"
                binary
                :data-field="fieldData('enabled')"
                @update:model-value="(next: unknown) => write({ enabled: Boolean(next) })"
              />
              Enabled
            </label>
            <label class="u-flex u-gap-1" style="align-items: center">
              <Checkbox
                :model-value="entry.transient === true"
                binary
                :data-field="fieldData('transient')"
                @update:model-value="(next: unknown) => write({ transient: Boolean(next) })"
              />
              Transient
            </label>
            <label class="u-flex u-gap-1" style="align-items: center">
              <Checkbox
                :model-value="entry.ignore_budget === true"
                binary
                :data-field="fieldData('ignore_budget')"
                @update:model-value="(next: unknown) => write({ ignore_budget: Boolean(next) })"
              />
              {{ IGNORE_BUDGET_LABEL }}
            </label>
          </div>
          <small class="u-muted">{{ IGNORE_BUDGET_HELP }}</small>

          <div class="u-flex u-gap-3" style="flex-wrap: wrap; align-items: flex-end">
            <div class="u-col u-gap-1" style="width: 9rem">
              <label :for="fid('priority')">Priority</label>
              <InputText
                :id="fid('priority')"
                :data-field="fieldData('priority')"
                type="number"
                size="small"
                placeholder="1000"
                :model-value="numberText(entry.priority)"
                @update:model-value="(next: string | undefined) => setNumber('priority', next, { integer: true })"
              />
            </div>
            <div class="u-col u-gap-1" style="min-width: 9rem">
              <label :for="fid('turn_type')">Turn type</label>
              <Select
                :input-id="fid('turn_type')"
                :data-field="fieldData('turn_type')"
                :model-value="typeof entry.turn_type === 'string' && entry.turn_type ? entry.turn_type : null"
                :options="LORE_TURN_TYPE_OPTIONS"
                option-label="label"
                option-value="value"
                placeholder="Default (user)"
                show-clear
                size="small"
                @update:model-value="setTurnType"
              />
            </div>
          </div>
          <small class="u-muted">{{ PRIORITY_HELP }}</small>

          <Fieldset legend="Turn trigger">
            <div class="u-col u-gap-2">
              <div class="u-col u-gap-1" style="width: 12rem">
                <label :for="fid('on_turn_count')">Every N turns (cadence)</label>
                <InputText
                  :id="fid('on_turn_count')"
                  :data-field="fieldData('on_turn_count')"
                  type="number"
                  size="small"
                  placeholder="Unset"
                  :model-value="numberText(entry.on_turn_count)"
                  @update:model-value="(next: string | undefined) => setNumber('on_turn_count', next, { integer: true })"
                />
              </div>
              <small class="u-muted">
                Cadence fires on the configured interval using the zero-based main-response index
                (greeting = 0). Blank leaves this trigger unset.
              </small>
            </div>
          </Fieldset>

          <Fieldset legend="Keyword trigger">
            <div class="u-col u-gap-3">
              <div class="u-col u-gap-1">
                <label :for="fid('keywords')">Keywords</label>
                <InputText
                  :id="fid('keywords')"
                  :data-field="fieldData('keywords')"
                  :model-value="keywordsText"
                  size="small"
                  placeholder="comma or newline separated"
                  @update:model-value="onKeywordsInput"
                />
                <div v-if="keywordTags.length > 0" class="u-flex u-gap-1" style="flex-wrap: wrap">
                  <Tag v-for="keyword in keywordTags" :key="keyword" :value="keyword" severity="secondary" />
                </div>
                <small class="u-muted">
                  Entries without keywords never scan or score. When no cadence, keyword, or
                  probability trigger is configured, the entry is always-on.
                </small>
              </div>
              <div class="u-flex u-gap-3" style="flex-wrap: wrap; align-items: flex-end">
                <div class="u-col u-gap-1" style="width: 8rem">
                  <label :for="fid('match_turns')">Match turns</label>
                  <InputText
                    :id="fid('match_turns')"
                    :data-field="fieldData('match_turns')"
                    type="number"
                    size="small"
                    placeholder="4"
                    :model-value="numberText(entry.match_turns)"
                    @update:model-value="(next: string | undefined) => setNumber('match_turns', next, { integer: true })"
                  />
                </div>
                <div class="u-col u-gap-1" style="width: 9rem">
                  <label :for="fid('match_token_window')">Match token window</label>
                  <InputText
                    :id="fid('match_token_window')"
                    :data-field="fieldData('match_token_window')"
                    type="number"
                    size="small"
                    placeholder="2000"
                    :model-value="numberText(entry.match_token_window)"
                    @update:model-value="(next: string | undefined) => setNumber('match_token_window', next, { integer: true })"
                  />
                </div>
              </div>
            </div>
          </Fieldset>

          <Fieldset legend="Probability trigger">
            <div class="u-col u-gap-1" style="width: 12rem">
              <label :for="fid('probability')">Probability (0-100)</label>
              <InputText
                :id="fid('probability')"
                :data-field="fieldData('probability')"
                type="number"
                size="small"
                :placeholder="PROBABILITY_PLACEHOLDER"
                :model-value="numberText(entry.probability)"
                @update:model-value="(next: string | undefined) => setNumber('probability', next)"
              />
              <small class="u-muted">{{ PROBABILITY_HELP }}</small>
            </div>
          </Fieldset>

          <Fieldset legend="Recursion and scan scope">
            <div class="u-col u-gap-1">
              <JsonFieldEditor
                label="Scope (JSON object)"
                expect="object"
                :id="fid('scope')"
                :model-value="scopeValue"
                :rows="4"
                @update:model-value="setScope"
              />
              <small class="u-muted">
                Scope narrows where matching scans (chat/instructions/active_party/lorebooks plus
                recursion limits). Empty means defaults.
              </small>
            </div>
          </Fieldset>
        </div>
      </Fieldset>
    </div>
  </Fieldset>
</template>
