import { defineStore } from 'pinia';
import { computed } from 'vue';
import { useObservable } from '@vueuse/rxjs';
import { sync } from '@/sync';
import type { RecordDoc } from '@/sync';
import type { TemplatesResponse } from '../contracts/wire.generated';
import { useLibraryStore } from './library';

// What a new profile can start with. The library store imports the choice.

export const useStarterStore = defineStore('starter', () => {
  const library = useLibraryStore();
  const listed = useObservable(sync.observeRecord<TemplatesResponse>('templates', 'default'), {
    initialValue: undefined as RecordDoc<TemplatesResponse> | undefined,
    // Without the list nothing is asked; Library > Templates tells what is wrong.
    onError: () => undefined,
  });

  /**
   * What ships, while nobody chose what this profile starts with; else null.
   * Read from the mirror, so an answer in one window counts in all, and only
   * once this window asked the server: the mirror may be from an earlier visit.
   */
  const offer = computed<TemplatesResponse | null>(() => {
    const data = library.templatesCatalog.catalog ? listed.value?.data : undefined;
    return data?.choice_pending ? data : null;
  });

  return { offer };
});
