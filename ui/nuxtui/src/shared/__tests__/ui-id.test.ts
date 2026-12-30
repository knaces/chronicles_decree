import { describe, expect, it } from 'vitest';
import { ownKey, uiIdOf } from '../ui-id';

describe('ui id', () => {
  it('is the folder the interface is served from', () => {
    expect(uiIdOf('/my-ui/')).toBe('my-ui');
    expect(uiIdOf('/')).toBe('nuxtui');
    expect(uiIdOf(undefined)).toBe('nuxtui');
  });

  it('keeps the values of a copy apart from the original', () => {
    expect(ownKey('nuxtui-look', 'nuxtui')).toBe('nuxtui-look');
    expect(ownKey('nuxtui-look', 'my-ui')).toBe('my-ui:nuxtui-look');
  });
});
