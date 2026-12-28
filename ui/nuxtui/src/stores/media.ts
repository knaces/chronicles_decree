import { defineStore } from 'pinia';
import { ref } from 'vue';

// Ephemeral media dialog + session-only collapsed-group state for the chat
// media gallery. Nothing here persists or touches sync/Dexie.

export interface MediaDialogTarget {
  chatId: string;
  imageId: string;
  /** The part of the inspector to start in; its top without one. */
  part?: 'regenerate';
}

export const useMediaStore = defineStore('media', () => {
  const lightbox = ref<MediaDialogTarget | null>(null);
  const inspector = ref<MediaDialogTarget | null>(null);
  /** Session-only collapsed media groups keyed `${chatId}:${groupKey}`. */
  const collapsedGroups = ref<Record<string, true>>({});

  function openLightbox(chatId: string, imageId: string): void {
    if (!chatId || !imageId) return;
    lightbox.value = { chatId, imageId };
  }

  function closeLightbox(): void {
    lightbox.value = null;
  }

  function openInspector(chatId: string, imageId: string, part?: MediaDialogTarget['part']): void {
    if (!chatId || !imageId) return;
    inspector.value = { chatId, imageId, part };
  }

  function closeInspector(): void {
    inspector.value = null;
  }

  function groupKey(chatId: string, group: string): string {
    return `${chatId}:${group}`;
  }

  function isGroupCollapsed(chatId: string, group: string): boolean {
    if (!chatId || !group) return false;
    return collapsedGroups.value[groupKey(chatId, group)] === true;
  }

  function toggleGroup(chatId: string, group: string): void {
    if (!chatId || !group) return;
    const key = groupKey(chatId, group);
    const next = { ...collapsedGroups.value };
    if (next[key]) delete next[key];
    else next[key] = true;
    collapsedGroups.value = next;
  }

  function resetCollapsed(chatId?: string): void {
    if (!chatId) {
      collapsedGroups.value = {};
      return;
    }
    const prefix = `${chatId}:`;
    const next: Record<string, true> = {};
    for (const [key, value] of Object.entries(collapsedGroups.value)) {
      if (!key.startsWith(prefix)) next[key] = value;
    }
    collapsedGroups.value = next;
  }

  return {
    // state
    lightbox,
    inspector,
    collapsedGroups,
    // dialog actions
    openLightbox,
    closeLightbox,
    openInspector,
    closeInspector,
    // collapsed groups
    isGroupCollapsed,
    toggleGroup,
    resetCollapsed,
  };
});
