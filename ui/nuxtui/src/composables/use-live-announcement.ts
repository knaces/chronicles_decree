import { getCurrentScope, nextTick, onScopeDispose, ref } from 'vue';
import type { Ref } from 'vue';

// Live-region announcer: every announcement clears the region, waits one
// render tick, then sets the text so identical consecutive messages are still
// observed as changes by assistive tech. A later announce supersedes an
// earlier pending tick (last wins); clear cancels pending ticks; scope
// disposal clears the region and refuses late writes.

export interface LiveAnnouncementController {
  readonly message: Ref<string>;
  announce(text: string): void;
  clear(): void;
}

export function useLiveAnnouncement(): LiveAnnouncementController {
  const message = ref('');
  let generation = 0;
  let disposed = false;

  function clear(): void {
    generation += 1;
    message.value = '';
  }

  function announce(text: string): void {
    if (disposed) return;
    const token = ++generation;
    message.value = '';
    void nextTick(() => {
      if (disposed || token !== generation) return;
      message.value = text;
    });
  }

  if (getCurrentScope()) {
    onScopeDispose(() => {
      disposed = true;
      generation += 1;
      message.value = '';
    });
  }

  return { message, announce, clear };
}
