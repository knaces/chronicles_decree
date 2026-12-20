// Scoped hotkey dispatcher: filters the hotkey registry by scope and handler
// map, applies the shared input/IME/repeat guards once, and runs the first
// match only. The app shell registers one global listener through this
// composable (mirrors the chat/composer local handlers that own their scopes).
// A shortcut only prevents the browser default when its binding is active and
// its handler reports the event as handled (returns true).
import { onBeforeUnmount, onMounted } from 'vue';
import { SHORTCUTS, detectPlatform, isEditableTarget, shouldHandleShortcut } from '@/app/hotkeys';
import type { Platform, ShortcutScope } from '@/app/hotkeys';

/** Handler reports whether it acted on the event (`true` = handled). */
export type HotkeyHandler = (event: KeyboardEvent) => boolean;

export interface HotkeyBinding {
  handler: HotkeyHandler;
  /** Activation gate (boolean or getter, re-evaluated per keydown). */
  active?: boolean | (() => boolean);
}

export type HotkeyHandlers = Partial<Record<string, HotkeyHandler | HotkeyBinding>>;

export interface UseHotkeysOptions {
  platform?: Platform;
  target?: Window;
  scope?: ShortcutScope;
  /** Only dispatch while enabled (re-evaluated per keydown). */
  enabled?: () => boolean;
  /** Per-entry activation gate; inactive entries stay inert (no preventDefault). */
  active?: (id: string) => boolean;
}

function resolveBinding(entry: HotkeyHandler | HotkeyBinding): HotkeyBinding {
  return typeof entry === 'function' ? { handler: entry } : entry;
}

function isBindingActive(binding: HotkeyBinding): boolean {
  if (binding.active === undefined) return true;
  return typeof binding.active === 'function' ? binding.active() === true : binding.active === true;
}

export function useHotkeys(handlers: HotkeyHandlers, options: UseHotkeysOptions = {}): void {
  const platform = options.platform ?? detectPlatform();
  const target = options.target ?? (typeof window !== 'undefined' ? window : undefined);
  const scope = options.scope ?? 'global';
  if (!target) return;

  function onKeydown(event: KeyboardEvent): void {
    if (event.defaultPrevented) return;
    if (options.enabled && !options.enabled()) return;
    const editable = isEditableTarget(event);
    for (const entry of SHORTCUTS) {
      if (entry.scope !== scope) continue;
      const raw = handlers[entry.id];
      if (!raw) continue;
      if (options.active && !options.active(entry.id)) continue;
      const binding = resolveBinding(raw);
      if (!isBindingActive(binding)) continue;
      if (!shouldHandleShortcut(event, entry, { platform, scope, editable })) continue;
      const handled = binding.handler(event) === true;
      if (handled) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
  }

  onMounted(() => target.addEventListener('keydown', onKeydown));
  onBeforeUnmount(() => target.removeEventListener('keydown', onKeydown));
}
