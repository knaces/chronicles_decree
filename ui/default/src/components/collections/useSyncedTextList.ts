import { ref, watch } from 'vue';
import type { Ref } from 'vue';
import { deepEqualJson } from './collection-helpers';

// Local text state for a string-list field (tags/keywords) edited as free text
// while the canonical list lives in the entity draft. Typing updates the draft
// and keeps the raw text (separators, pending comma); an external draft change
// (JSON mode, reload, guided merge, another window) always resyncs the text and
// clears stale local divergence. An emit-echo token distinguishes our own write
// from an external update whose content happens to equal the last local list.

export interface SyncedTextListOptions {
  /** Initial model value used to seed the text field. */
  initial: unknown;
  /** Reactive getter for the canonical model value. */
  read: () => unknown;
  /** Format a canonical list for display in the text field. */
  format: (value: unknown) => string;
  /** Parse typed text into the list written back to the model. */
  parse: (text: string) => string[];
  /** Normalize an incoming model value into a comparable list. */
  normalize: (raw: unknown) => string[];
  /** Write the parsed list into the draft/store. */
  write: (next: string[]) => void;
}

export interface SyncedTextList {
  text: Ref<string>;
  onInput: (text: string | undefined) => void;
}

export function useSyncedTextList(options: SyncedTextListOptions): SyncedTextList {
  const text = ref(options.format(options.initial));
  let last = options.normalize(options.initial);
  let pendingEmit: string | null = null;

  watch(
    () => options.read(),
    (raw) => {
      const next = options.normalize(raw);
      const emitted = pendingEmit;
      pendingEmit = null;
      if (emitted !== null && emitted === JSON.stringify(next) && deepEqualJson(next, last)) {
        return;
      }
      last = next;
      text.value = options.format(next);
    },
    { deep: true },
  );

  function onInput(input: string | undefined): void {
    text.value = input ?? '';
    const next = options.parse(text.value);
    last = next;
    pendingEmit = JSON.stringify(next);
    options.write(next);
  }

  return { text, onInput };
}
