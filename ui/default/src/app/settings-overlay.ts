// Settings overlay shell state: when opened from the chat workspace the
// settings UI renders as a full-screen overlay above the still-mounted
// workspace (no route change, no workspace remount); closing restores it.
// Deep links / new-window routes keep using /settings/:tab directly.
import { ref } from 'vue';

export interface SettingsOverlayState {
  tab?: string;
}

export const settingsOverlayState = ref<SettingsOverlayState | null>(null);

export function openSettingsOverlay(tab?: string): void {
  settingsOverlayState.value = tab && tab.length > 0 ? { tab } : {};
}

export function closeSettingsOverlay(): void {
  if (settingsOverlayState.value !== null) settingsOverlayState.value = null;
}

export function settingsOverlayTab(): string | undefined {
  return settingsOverlayState.value?.tab;
}
