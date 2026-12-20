import { ref, watch } from 'vue';
import type { Ref } from 'vue';
import { useLiveAnnouncement } from './use-live-announcement';

// Dedupe-safe saved confirmation for form/editor shells: announces once when
// a real save settles (saving true -> false with no inline error/conflict),
// clears on the next save start so repeated saves re-announce identically,
// and ignores dirty/discard/reset transitions (saving never toggled). The
// single live announcer owns the clear-tick so consecutive "Saved" messages
// still reach the status region.

export interface SaveAnnouncementInput {
  saving: () => boolean;
  error: () => string | null | undefined;
  conflict: () => boolean;
  message?: () => string;
}

export interface SaveAnnouncementController {
  savedMessage: Ref<string>;
}

export function useSaveAnnouncement(input: SaveAnnouncementInput): SaveAnnouncementController {
  const { message: savedMessage, announce, clear } = useLiveAnnouncement();
  const resolveMessage = (): string => input.message?.() || 'Saved';

  watch(
    () =>
      [Boolean(input.saving()), (input.error() ?? '').trim(), Boolean(input.conflict())] as const,
    ([saving, error, conflict], previous) => {
      const wasSaving = previous ? previous[0] : false;
      if (saving) {
        clear();
        return;
      }
      if (!wasSaving) return;
      if (error.length > 0 || conflict) return;
      announce(resolveMessage());
    },
  );

  return { savedMessage };
}
