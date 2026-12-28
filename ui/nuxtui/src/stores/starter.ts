import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { useObservable } from '@vueuse/rxjs';
import { sync } from '@/sync';
import type { RecordDoc } from '@/sync';
import type { TemplatesResponse } from '../contracts/wire.generated';
import { useLibraryStore } from './library';

// Whether the guided start shows. It comes by itself while the profile has not
// chosen what its library starts with, and when the user opens it.

export const useStarterStore = defineStore('starter', () => {
  const library = useLibraryStore();
  const listed = useObservable(sync.observeRecord<TemplatesResponse>('templates', 'default'), {
    initialValue: undefined as RecordDoc<TemplatesResponse> | undefined,
    // Without the list nothing is asked; Library > Templates tells what is wrong.
    onError: () => undefined,
  });

  /**
   * What ships. Read from the mirror, so an answer in one window counts in all,
   * and only once this window asked the server: the mirror may be from an
   * earlier visit.
   */
  const shipped = computed<TemplatesResponse | null>(() =>
    library.templatesCatalog.catalog ? (listed.value?.data ?? null) : null,
  );
  /** Nobody chose yet what this profile starts with. */
  const pending = computed(() => shipped.value?.choice_pending === true);

  const asked = ref(false);
  const later = ref(false);
  const open = computed(() => asked.value || (pending.value && !later.value));

  /** Opens it because the user wants to. */
  function start(): void {
    asked.value = true;
  }
  /** Closes it; a choice still open is asked again at the next start. */
  function close(): void {
    asked.value = false;
    later.value = pending.value;
  }
  // A profile reset asks again, also in a window that put it off before.
  watch(pending, (now) => {
    if (!now) later.value = false;
  });

  return { shipped, pending, open, start, close };
});
