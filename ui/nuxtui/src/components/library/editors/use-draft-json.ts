// Advanced JSON editor state shared by the Universe and Character editors:
// keeps local text (so invalid/typing text is never formatted under the
// cursor), parses/validates inline, and applies valid JSON to the one draft
// value immutably. External draft changes (form edits, echo, reload, discard)
// reformat the textarea.

import { computed, ref, watch } from 'vue';
import type { ComputedRef, Ref } from 'vue';
import { jsonEqual } from '@/stores/helpers';
import {
  parseJsonText,
  prettyJson,
  validateCharacterDraftJson,
  validateUniverseDraftJson,
} from './editor-helpers';
import type {
  CharacterDraftValue,
  JsonShapeResult,
  UniverseDraftValue,
} from './editor-helpers';
import type { EditorDraftBinding } from './use-editor-draft';

type JsonBinding<T> = Pick<EditorDraftBinding<T>, 'value' | 'setValue'>;

export interface DraftJsonState {
  text: ComputedRef<string>;
  errors: Ref<string[]>;
  invalid: ComputedRef<boolean>;
  setText(next: string): void;
}

function createDraftJsonState<T>(
  binding: JsonBinding<T>,
  validate: (raw: unknown) => JsonShapeResult<T>,
): DraftJsonState {
  const text = ref('');
  const errors = ref<string[]>([]);
  let pendingApplied: T | null = null;
  let hasPending = false;

  watch(
    binding.value,
    (next) => {
      if (!next) return;
      if (hasPending && pendingApplied !== null && jsonEqual(next, pendingApplied)) {
        pendingApplied = null;
        hasPending = false;
        return;
      }
      pendingApplied = null;
      hasPending = false;
      text.value = prettyJson(next);
      errors.value = [];
    },
    { immediate: true },
  );

  function setText(next: string): void {
    text.value = next;
    pendingApplied = null;
    hasPending = false;
    const parsed = parseJsonText(next);
    if (!parsed.ok) {
      errors.value = parsed.errors;
      return;
    }
    const result = validate(parsed.value);
    if (!result.ok) {
      errors.value = result.errors;
      return;
    }
    errors.value = [];
    const current = binding.value.value;
    if (current !== null && jsonEqual(current, result.value)) return;
    pendingApplied = result.value;
    hasPending = true;
    binding.setValue(result.value);
  }

  const invalid = computed(() => errors.value.length > 0);
  return {
    text: computed(() => text.value),
    errors,
    invalid,
    setText,
  };
}

export function useUniverseDraftJson(
  binding: EditorDraftBinding<UniverseDraftValue>,
): DraftJsonState {
  // The stored names of the scenarios belong to the draft, not to the card shown here.
  const shown = computed<UniverseDraftValue | null>(() => {
    if (!binding.value.value) return null;
    const { scenario_names: _names, ...card } = binding.value.value;
    return card;
  });
  const setValue = (next: UniverseDraftValue): void => {
    const names = binding.value.value?.scenario_names;
    binding.setValue(names ? { ...next, scenario_names: names } : next);
  };
  return createDraftJsonState({ value: shown, setValue }, validateUniverseDraftJson);
}

export function useCharacterDraftJson(
  binding: EditorDraftBinding<CharacterDraftValue>,
): DraftJsonState {
  return createDraftJsonState(binding, validateCharacterDraftJson);
}
