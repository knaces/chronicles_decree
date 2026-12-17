// Shell-level global hotkey dispatcher. Filters the registry by handler map,
// applies the input/IME/repeat guards once, and runs the first match only.
import { onBeforeUnmount, onMounted } from 'vue';
import { SHORTCUTS, detectPlatform, isEditableTarget, shouldHandleShortcut } from './shortcuts';
import type { Platform } from './shortcuts';

export type HotkeyHandlers = Partial<Record<string, (event: KeyboardEvent) => void>>;

export interface UseHotkeysOptions {
  platform?: Platform;
  target?: Window;
}

export function useHotkeys(handlers: HotkeyHandlers, options: UseHotkeysOptions = {}): void {
  const platform = options.platform ?? detectPlatform();
  const target = options.target ?? (typeof window !== 'undefined' ? window : undefined);
  if (!target) return;

  function onKeydown(event: KeyboardEvent): void {
    if (event.defaultPrevented) return;
    const editable = isEditableTarget(event.target);
    for (const entry of SHORTCUTS) {
      const handler = handlers[entry.id];
      if (!handler) continue;
      if (!shouldHandleShortcut(event, entry, editable, platform)) continue;
      event.preventDefault();
      handler(event);
      return;
    }
  }

  onMounted(() => target.addEventListener('keydown', onKeydown));
  onBeforeUnmount(() => target.removeEventListener('keydown', onKeydown));
}
