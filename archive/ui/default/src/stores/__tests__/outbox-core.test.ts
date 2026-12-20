import { describe, expect, it } from 'vitest';
import {
  FAILED_UI_WRITE_DEFAULT_DETAIL,
  describeFailedUiWrite,
} from '../outbox-core';

describe('describeFailedUiWrite', () => {
  it('parses namespace/key from ui outbox message keys with the error detail', () => {
    const result = describeFailedUiWrite({
      messageKey: 'ui:ui.prefs:theme:ui',
      path: '/ui-state/default/ui.prefs/theme?scope=ui',
      error: { code: 'step_up_required', message: 'Verify your session' },
    });
    expect(result).toEqual({
      label: 'ui.prefs / theme',
      detail: 'Verify your session',
      code: 'step_up_required',
    });
  });

  it('marks delete intents in the label and supports scopes containing colons', () => {
    expect(describeFailedUiWrite({ messageKey: 'ui:ui.prefs:theme:ui:delete' }).label).toBe(
      'ui.prefs / theme (delete)',
    );
    expect(describeFailedUiWrite({ messageKey: 'ui:ui.surfaces:editor:chat:c1' }).label).toBe(
      'ui.surfaces / editor',
    );
  });

  it('falls back to the default detail and error code when missing', () => {
    const result = describeFailedUiWrite({ messageKey: 'ui:ui.layout:layout:ui' });
    expect(result.label).toBe('ui.layout / layout');
    expect(result.detail).toBe(FAILED_UI_WRITE_DEFAULT_DETAIL);
    expect(result.detail).toBe(
      'The write failed; writes to this area are paused until retried or discarded.',
    );
    expect(result.code).toBe('error');
  });

  it('keeps the message key as label when it is not a UI-state key', () => {
    expect(describeFailedUiWrite({ messageKey: 'other:key' }).label).toBe('other:key');
  });
});
