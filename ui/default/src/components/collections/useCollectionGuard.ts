import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { ComputedRef, Ref } from 'vue';
import { useCollectionsStore } from '@/stores';
import type { DirtyDraftSummary } from '@/stores';
import { shouldWarnBeforeUnload } from './collection-helpers';

// Shared close/switch guard for collection editors (one Save/Discard/Stay
// sheet across all dirty drafts) plus the unload guard. The browser unload
// guard applies only to dirty editor drafts in the collections store; composer
// drafts are owned elsewhere and never trigger it.

export interface CollectionGuardApi {
  open: Ref<boolean>;
  actionLabel: Ref<string>;
  busy: Ref<boolean>;
  error: Ref<string | null>;
  summaries: ComputedRef<DirtyDraftSummary[]>;
  isMulti: ComputedRef<boolean>;
  /** Run an action immediately when clean; otherwise open the guard first. */
  request: (action: () => void | Promise<void>, label?: string) => Promise<void>;
  saveAndContinue: () => Promise<void>;
  discardAndContinue: () => void;
  stay: () => void;
}

export function useCollectionGuard(): CollectionGuardApi {
  const collections = useCollectionsStore();
  const open = ref(false);
  const actionLabel = ref('Leaving editor');
  const busy = ref(false);
  const error = ref<string | null>(null);
  let pending: (() => void | Promise<void>) | null = null;

  const summaries = computed<DirtyDraftSummary[]>(() => collections.dirtyDrafts());
  const isMulti = computed(() => summaries.value.length > 1);

  function close(): void {
    open.value = false;
    busy.value = false;
    error.value = null;
  }

  async function runPending(): Promise<void> {
    const action = pending;
    pending = null;
    close();
    if (action) await action();
  }

  async function request(action: () => void | Promise<void>, label = 'Leaving editor'): Promise<void> {
    if (collections.dirtyCount() === 0) {
      await action();
      return;
    }
    pending = action;
    actionLabel.value = label;
    error.value = null;
    open.value = true;
  }

  async function saveAndContinue(): Promise<void> {
    if (busy.value) return;
    busy.value = true;
    error.value = null;
    const result = await collections.saveAll();
    busy.value = false;
    if (result.failed.length > 0) {
      const first = result.failed[0];
      const message = first
        ? `${first.kind}: ${first.error.message}`
        : 'Some drafts could not be saved';
      error.value = message;
      return;
    }
    await runPending();
  }

  function discardAndContinue(): void {
    if (busy.value) return;
    collections.discardAll();
    void runPending();
  }

  function stay(): void {
    pending = null;
    close();
  }

  function onBeforeUnload(event: BeforeUnloadEvent): void {
    if (!shouldWarnBeforeUnload(collections.dirtyCount())) return;
    event.preventDefault();
    event.returnValue = '';
  }

  onMounted(() => {
    if (typeof window !== 'undefined') window.addEventListener('beforeunload', onBeforeUnload);
  });
  onBeforeUnmount(() => {
    if (typeof window !== 'undefined') window.removeEventListener('beforeunload', onBeforeUnload);
  });

  return {
    open,
    actionLabel,
    busy,
    error,
    summaries,
    isMulti,
    request,
    saveAndContinue,
    discardAndContinue,
    stay,
  };
}
