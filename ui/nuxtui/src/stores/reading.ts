// Whether something the person asked for is still being read from the server.
import { computed, onScopeDispose, ref } from 'vue';
import { defineStore } from 'pinia';
import { sync } from '@/sync';

export const useReadingStore = defineStore('reading', () => {
  const count = ref(0);
  const watching = sync.reading$.subscribe((next) => {
    count.value = next;
  });
  onScopeDispose(() => watching.unsubscribe());
  return { reading: computed(() => count.value > 0) };
});
