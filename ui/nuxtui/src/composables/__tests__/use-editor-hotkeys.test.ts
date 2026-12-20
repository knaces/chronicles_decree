import { describe, expect, it, vi } from 'vitest';
import { useEditorHotkeys } from '../use-editor-hotkeys';

interface FakeKeyEvent {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  defaultPrevented?: boolean;
  preventDefault: ReturnType<typeof vi.fn>;
  stopPropagation: ReturnType<typeof vi.fn>;
}

function keyEvent(init: Partial<FakeKeyEvent> & { key: string }): FakeKeyEvent {
  const event: FakeKeyEvent = {
    key: init.key,
    ctrlKey: init.ctrlKey ?? false,
    metaKey: init.metaKey ?? false,
    altKey: init.altKey ?? false,
    shiftKey: init.shiftKey ?? false,
    ...(init.isComposing !== undefined ? { isComposing: init.isComposing } : {}),
    ...(init.keyCode !== undefined ? { keyCode: init.keyCode } : {}),
    defaultPrevented: init.defaultPrevented ?? false,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  };
  return event;
}

function setup(
  overrides: Partial<{
    ready: boolean;
    dirty: boolean;
    saving: boolean;
    saveDisabled: boolean;
    cancel: boolean;
    platform: 'mac' | 'other';
  }> = {},
) {
  const state = {
    ready: overrides.ready ?? true,
    dirty: overrides.dirty ?? true,
    saving: overrides.saving ?? false,
    saveDisabled: overrides.saveDisabled ?? false,
  };
  const onSave = vi.fn();
  const onCancel = vi.fn();
  const controller = useEditorHotkeys({
    ready: () => state.ready,
    dirty: () => state.dirty,
    saving: () => state.saving,
    saveDisabled: () => state.saveDisabled,
    onSave,
    ...(overrides.cancel === false ? {} : { onCancel }),
    platform: overrides.platform ?? 'other',
  });
  return { controller, state, onSave, onCancel };
}

function dispatch(controller: { onKeydown(event: KeyboardEvent): void }, event: FakeKeyEvent) {
  controller.onKeydown(event as unknown as KeyboardEvent);
}

describe('useEditorHotkeys', () => {
  it('saves on Mod+S only when ready, dirty, not saving, and enabled', () => {
    const { controller, state, onSave } = setup();
    const save = keyEvent({ key: 's', ctrlKey: true });
    dispatch(controller, save);
    expect(save.preventDefault).toHaveBeenCalledTimes(1);
    expect(save.stopPropagation).not.toHaveBeenCalled();
    expect(onSave).toHaveBeenCalledTimes(1);

    // Clean, saving, and save-disabled drafts still consume the shortcut but do not save.
    const cases = [
      () => {
        state.dirty = false;
      },
      () => {
        state.dirty = true;
        state.saving = true;
      },
      () => {
        state.saving = false;
        state.saveDisabled = true;
      },
    ];
    for (const change of cases) {
      change();
      const gated = keyEvent({ key: 's', ctrlKey: true });
      dispatch(controller, gated);
      expect(gated.preventDefault).toHaveBeenCalledTimes(1);
    }
    expect(onSave).toHaveBeenCalledTimes(1);

    // Non-ready editors ignore the shortcut entirely (not prevented, no save).
    state.saveDisabled = false;
    state.ready = false;
    const notReady = keyEvent({ key: 's', ctrlKey: true });
    dispatch(controller, notReady);
    expect(notReady.preventDefault).not.toHaveBeenCalled();
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('rejects extra modifiers, wrong platform modifier, IME, and already-prevented saves', () => {
    const { controller, onSave } = setup();
    const rejected = [
      keyEvent({ key: 's', metaKey: true }),
      keyEvent({ key: 's', ctrlKey: true, shiftKey: true }),
      keyEvent({ key: 's', ctrlKey: true, altKey: true }),
      keyEvent({ key: 's', ctrlKey: true, metaKey: true }),
      keyEvent({ key: 's', ctrlKey: true, isComposing: true }),
      keyEvent({ key: 's', ctrlKey: true, keyCode: 229 }),
      keyEvent({ key: 's', ctrlKey: true, defaultPrevented: true }),
      keyEvent({ key: 'S', metaKey: true }),
    ];
    for (const event of rejected) {
      dispatch(controller, event);
      expect(event.preventDefault).not.toHaveBeenCalled();
      expect(event.stopPropagation).not.toHaveBeenCalled();
    }
    expect(onSave).not.toHaveBeenCalled();

    const mac = setup({ platform: 'mac' });
    const ctrl = keyEvent({ key: 's', ctrlKey: true });
    dispatch(mac.controller, ctrl);
    expect(ctrl.preventDefault).not.toHaveBeenCalled();
    const meta = keyEvent({ key: 'S', metaKey: true });
    dispatch(mac.controller, meta);
    expect(meta.preventDefault).toHaveBeenCalledTimes(1);
    expect(mac.onSave).toHaveBeenCalledTimes(1);
  });

  it('cancels on Esc via optional callback only when handled and keyed to the guard rules', () => {
    const { controller, state, onCancel, onSave } = setup();
    const esc = keyEvent({ key: 'Escape' });
    dispatch(controller, esc);
    expect(esc.preventDefault).toHaveBeenCalledTimes(1);
    expect(esc.stopPropagation).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();

    // Clean or saving: Esc bubbles (not prevented/stopped) and does not cancel.
    state.dirty = false;
    const clean = keyEvent({ key: 'Escape' });
    dispatch(controller, clean);
    expect(clean.preventDefault).not.toHaveBeenCalled();
    expect(clean.stopPropagation).not.toHaveBeenCalled();
    state.dirty = true;
    state.saving = true;
    const saving = keyEvent({ key: 'Escape' });
    dispatch(controller, saving);
    expect(saving.preventDefault).not.toHaveBeenCalled();
    expect(saving.stopPropagation).not.toHaveBeenCalled();
    state.saving = false;

    // Modified, IME, legacy IME, already-prevented Esc is inert (and legacy Esc alias works).
    for (const event of [
      keyEvent({ key: 'Escape', ctrlKey: true }),
      keyEvent({ key: 'Escape', metaKey: true }),
      keyEvent({ key: 'Escape', altKey: true }),
      keyEvent({ key: 'Escape', shiftKey: true }),
      keyEvent({ key: 'Escape', isComposing: true }),
      keyEvent({ key: 'Escape', keyCode: 229 }),
      keyEvent({ key: 'Escape', defaultPrevented: true }),
    ]) {
      dispatch(controller, event);
      expect(event.preventDefault).not.toHaveBeenCalled();
      expect(event.stopPropagation).not.toHaveBeenCalled();
    }
    expect(onCancel).toHaveBeenCalledTimes(1);
    const legacy = keyEvent({ key: 'Esc' });
    dispatch(controller, legacy);
    expect(legacy.preventDefault).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it('leaves Esc untouched when no cancel callback is supplied (dialog-owned dismissal)', () => {
    const { controller, onSave } = setup({ cancel: false });
    const esc = keyEvent({ key: 'Escape' });
    dispatch(controller, esc);
    expect(esc.preventDefault).not.toHaveBeenCalled();
    expect(esc.stopPropagation).not.toHaveBeenCalled();
    expect(onSave).not.toHaveBeenCalled();

    const save = keyEvent({ key: 's', ctrlKey: true });
    dispatch(controller, save);
    expect(save.preventDefault).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledTimes(1);
  });
});
