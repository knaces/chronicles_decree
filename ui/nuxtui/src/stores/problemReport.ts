import { defineStore } from 'pinia';
import { ref, shallowRef } from 'vue';
import { sync } from '@/sync';
import type { ProblemReportRequestStrict } from '@/contracts/wire.generated';
import { toUiError } from './helpers';
import type { UiError } from './types';

// The problem report open in this window. The server writes it from what is
// already recorded; it is shown to the user and goes nowhere else.

/** What a report is about, and the message the user saw. */
export type ProblemReportTarget = Omit<ProblemReportRequestStrict, 'include_texts'>;

export const useProblemReportStore = defineStore('problemReport', () => {
  const target = shallowRef<ProblemReportTarget | null>(null);
  const text = ref('');
  const loading = ref(false);
  const error = ref<UiError | null>(null);
  let latest = 0;

  async function write(includeTexts: boolean): Promise<void> {
    if (!target.value) return;
    const seq = (latest += 1);
    loading.value = true;
    error.value = null;
    try {
      const report = await sync.problemReport({ ...target.value, include_texts: includeTexts });
      if (seq === latest) text.value = report.text;
    } catch (cause) {
      if (seq === latest) error.value = toUiError(cause);
    } finally {
      if (seq === latest) loading.value = false;
    }
  }

  function open(next: ProblemReportTarget): void {
    target.value = next;
    text.value = '';
    void write(false);
  }

  function close(): void {
    latest += 1;
    target.value = null;
    text.value = '';
    loading.value = false;
    error.value = null;
  }

  return { target, text, loading, error, open, write, close };
});
