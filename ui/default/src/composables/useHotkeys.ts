// Scoped hotkey dispatcher. Filters the registry by scope and handler map,
// applies the input/IME/repeat guards once, and runs the first match only.
import { onBeforeUnmount, onMounted } from 'vue';
import { SHORTCUTS, detectPlatform, isEditableTarget, shouldHandleShortcut } from './shortcuts';
import type { Platform, ShortcutScope } from './shortcuts';

export type HotkeyHandlers = Partial<Record<string, (event: KeyboardEvent) => void>>;

export interface UseHotkeysOptions {
  platform?: Platform;
  target?: Window;
  scope?: ShortcutScope;
}

export function useHotkeys(handlers: HotkeyHandlers, options: UseHotkeysOptions = {}): void {
  const platform = options.platform ?? detectPlatform();
  const target = options.target ?? (typeof window !== 'undefined' ? window : undefined);
  const scope = options.scope ?? 'global';
  if (!target) return;

  function onKeydown(event: KeyboardEvent): void {
    if (event.defaultPrevented) return;
    const editable = isEditableTarget(event.target);
    for (const entry of SHORTCUTS) {
      if (entry.scope !== scope) continue;
      const handler = handlers[entry.id];
      if (!handler) continue;
      if (!shouldHandleShortcut(event, entry, editable, platform, scope)) continue;
      event.preventDefault();
      handler(event);
      return;
    }
  }

  onMounted(() => target.addEventListener('keydown', onKeydown));
  onBeforeUnmount(() => target.removeEventListener('keydown', onKeydown));
}
