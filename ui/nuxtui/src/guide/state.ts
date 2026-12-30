// Where the guide is in this window. Its dialog and its side panel tab show the
// same place, and it opens again where it was left. Small on purpose: the guide
// itself and its texts load only when it is opened.
import { ref, shallowRef } from 'vue';

export interface GuidePlace {
  /** File name of the topic without `.md`; `glossary` for the terms. */
  topic: string;
  /** Slug of the part to open, or of the term. */
  part?: string;
}

export const guideDialogOpen = ref(false);
/** Null is the list of topics. A new object is a new wish, also for the same place. */
export const guidePlace = shallowRef<GuidePlace | null>(null);

/** Open the guide on top of whatever is open; without a topic where it was left. */
export function openGuide(topic?: string, part?: string): void {
  if (topic) guidePlace.value = part ? { topic, part } : { topic };
  guideDialogOpen.value = true;
}

export function closeGuide(): void {
  guideDialogOpen.value = false;
}
