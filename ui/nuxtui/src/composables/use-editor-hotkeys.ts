// Shared feature-layer editor keyboard contract (EntityEditorShell chrome,
// dialog-hosted editors): owns ready/dirty/saving/saveDisabled gating around
// the registry's `editor.save` / `editor.escape` bindings and the exact
// `shortcutBlocked` rules (defaultPrevented, IME composition, modifiers,
// platform). Save consumes Mod+S while the editor is ready so the browser save
// dialog never opens; it emits only when the draft can save (dirty, not
// saving, not save-disabled). Optional Esc cancel consumes the event and stops
// propagation only for a handled dirty/clean-gated cancel; dialog-hosted
// editors omit `onCancel` so vendor dialog dismissal (DialogContainer/UModal
// close -> guarded requestClose) stays the single Escape owner.

import { detectPlatform, shortcutBlocked, shortcutKeys } from '@/app/hotkeys';
import type { Platform } from '@/app/hotkeys';

export interface EditorHotkeysOptions {
  /** Editor is loaded/mounted and allowed to claim editor shortcuts. */
  ready: () => boolean;
  dirty: () => boolean;
  saving: () => boolean;
  saveDisabled: () => boolean;
  /** Called for Mod+S when dirty, not saving, and not save-disabled. */
  onSave: () => void;
  /**
   * Optional Esc cancel callback. Omit when an outer dialog owns Escape
   * dismissal so the leave guard runs once (no second Esc handler/cancel).
   */
  onCancel?: () => void;
  /** Override platform detection (tests). */
  platform?: Platform;
}

export interface EditorHotkeysController {
  /** Keydown handler; attach to the editor root or a scoped window listener. */
  onKeydown(event: KeyboardEvent): void;
}

export function useEditorHotkeys(options: EditorHotkeysOptions): EditorHotkeysController {
  const platform = options.platform ?? detectPlatform();
  const saveKeys = shortcutKeys('editor.save');
  const escapeKeys = shortcutKeys('editor.escape');

  function onKeydown(event: KeyboardEvent): void {
    if (!options.ready()) return;
    if (!shortcutBlocked(event, saveKeys, { platform })) {
      // Consume the shortcut while this editor is ready so the browser save
      // dialog never opens; emit only when the draft can actually save.
      event.preventDefault();
      if (options.saving() || options.saveDisabled() || !options.dirty()) return;
      options.onSave();
      return;
    }
    const cancel = options.onCancel;
    if (!cancel) return;
    if (shortcutBlocked(event, escapeKeys, { platform })) return;
    if (options.saving() || !options.dirty()) return;
    event.preventDefault();
    event.stopPropagation();
    cancel();
  }

  return { onKeydown };
}
