import { describe, expect, it } from 'vitest';
import { expandNegations } from '../algorithm';

describe('expandNegations', () => {
  it('turns n\x27t contractions into whole-word negations', () => {
    expect(expandNegations("I don't know. Can't you? She won\u2019t, we shan't. Ain't that so? Don's ant.")).toBe(
      'I do not know. Can not you? She will not, we shall not. Is not that so? Don\x27s ant.',
    );
  });
});
