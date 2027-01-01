// Saves what is changed by itself: a switch or a choice at once, typing when it
// stops for a moment or the field is left. What was saved can be taken back, step
// by step. For everything that belongs to one chat; definitions in the library
// and the settings keep their Save button.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { ComputedRef, Ref } from 'vue';

export const TYPING_PAUSE_MS = 1000;
/** Quick clicks on one control are one save. */
export const CHOICE_PAUSE_MS = 250;
const MAX_STEPS = 20;

export interface AutoSaveResult {
  /** Why it was not saved. */
  error?: string;
  /** Puts back what this save changed, for the next save. */
  undo?: () => void;
}

export interface AutoSaveSource {
  /** What a save would store now, as text that changes with every edit; empty when nothing would. */
  pending: () => string;
  save: () => Promise<AutoSaveResult>;
  /** Where the fields are. */
  root: () => HTMLElement | null | undefined;
}

export type AutoSaveState = 'idle' | 'saving' | 'saved' | 'failed';

export interface AutoSave {
  state: Ref<AutoSaveState>;
  error: Ref<string>;
  canUndo: ComputedRef<boolean>;
  undo: () => Promise<void>;
  /** Save now, also after a failure. */
  flush: () => Promise<void>;
  /** Another record is shown: what was done to the last one cannot be undone here. */
  forget: () => void;
}

const NOT_TYPED = new Set(['checkbox', 'radio', 'button', 'range', 'color', 'file', 'submit', 'reset']);

function isTextField(element: unknown): element is HTMLElement {
  if (element instanceof HTMLInputElement) return !NOT_TYPED.has(element.type) && !element.readOnly;
  return element instanceof HTMLTextAreaElement || (element instanceof HTMLElement && element.isContentEditable);
}

export function useAutoSave(source: AutoSaveSource): AutoSave {
  const state = ref<AutoSaveState>('idle');
  const error = ref('');
  const steps = ref<(() => void)[]>([]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | null = null;
  let undoing = false;
  let epoch = 0;
  /** What was left over by a save that failed; it goes again with the next edit or on request. */
  let refused = '';

  const typing = (): boolean =>
    isTextField(document.activeElement) && source.root()?.contains(document.activeElement) === true;

  async function run(): Promise<void> {
    // What is changed during a save goes along with the next one.
    for (let last = ''; ; ) {
      const now = source.pending();
      if (!now || now === last) return;
      last = now;
      const [step, at] = [!undoing, epoch];
      undoing = false;
      state.value = 'saving';
      const result = await source.save();
      // Another record is shown: what was changed there meanwhile is next.
      if (at !== epoch) {
        last = '';
        continue;
      }
      error.value = result.error ?? '';
      state.value = result.error === undefined ? 'saved' : 'failed';
      if (result.error !== undefined) {
        refused = source.pending();
        clearTimeout(timer);
        timer = undefined;
        return;
      }
      if (step && result.undo) steps.value = [...steps.value, result.undo].slice(-MAX_STEPS);
    }
  }

  async function flush(): Promise<void> {
    clearTimeout(timer);
    timer = undefined;
    if (running) return running;
    running = run().finally(() => {
      running = null;
    });
    return running;
  }

  async function undo(): Promise<void> {
    // Something not saved yet is the newest step.
    await flush();
    const step = steps.value.at(-1);
    if (!step || state.value === 'failed') return;
    steps.value = steps.value.slice(0, -1);
    undoing = true;
    step();
    await flush();
    undoing = false;
  }

  function forget(): void {
    epoch += 1;
    clearTimeout(timer);
    timer = undefined;
    steps.value = [];
    state.value = 'idle';
    error.value = '';
  }

  watch(source.pending, (now) => {
    clearTimeout(timer);
    if (now === refused) return;
    refused = '';
    timer = now ? setTimeout(() => void flush(), typing() ? TYPING_PAUSE_MS : CHOICE_PAUSE_MS) : undefined;
  });

  const settleNow = (): void => {
    if (timer !== undefined) void flush();
  };
  /** A field may still hand over its value while it is being left. */
  const onFocusOut = (event: FocusEvent): void => {
    if (isTextField(event.target) && source.root()?.contains(event.target)) setTimeout(settleNow);
  };
  const onHidden = (): void => {
    if (document.visibilityState === 'hidden') settleNow();
  };
  const onOnline = (): void => {
    if (state.value === 'failed') void flush();
  };
  onMounted(() => {
    document.addEventListener('focusout', onFocusOut);
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('online', onOnline);
  });
  onBeforeUnmount(() => {
    document.removeEventListener('focusout', onFocusOut);
    document.removeEventListener('visibilitychange', onHidden);
    window.removeEventListener('online', onOnline);
    settleNow();
  });

  return { state, error, canUndo: computed(() => steps.value.length > 0), undo, flush, forget };
}
