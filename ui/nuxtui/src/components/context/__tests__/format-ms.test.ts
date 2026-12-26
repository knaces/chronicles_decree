import { expect, it } from 'vitest';
import { formatMs } from '../usage-helpers';
it('never shows 60 seconds', () => {
  expect(formatMs(119_600)).toBe('2m 0s');
  expect(formatMs(59_990)).toBe('1m 0s');
});
