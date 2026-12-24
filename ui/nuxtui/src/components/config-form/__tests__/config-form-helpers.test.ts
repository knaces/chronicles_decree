import { describe, expect, it } from 'vitest';
import { isSimpleConfigControl } from '../config-form-helpers';

describe('isSimpleConfigControl', () => {
  it('treats single-value controls as compact-row candidates', () => {
    for (const control of ['string', 'select', 'boolean', 'integer', 'number']) {
      expect(isSimpleConfigControl(control), control).toBe(true);
    }
  });

  it('keeps grouped and multi-line controls on the stacked layout', () => {
    for (const control of ['textarea', 'string-list', 'engines', 'promptbook-refs', '']) {
      expect(isSimpleConfigControl(control), control).toBe(false);
    }
  });
});
