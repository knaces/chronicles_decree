import { describe, expect, it } from 'vitest';
import { shownBackground } from '../chat-background';

const own = { backgrounds: true, backgroundOpacity: 40, backgroundMax: 60 };

describe('shownBackground', () => {
  it('shows nothing unless the user allows it', () => {
    expect(shownBackground({ opacity: 50 }, { ...own, backgrounds: false })).toBeNull();
  });

  it('takes what is asked for up to the maximum, and the default without it', () => {
    expect(shownBackground({}, own)).toMatchObject({ opacity: 40, fit: 'fill' });
    expect(shownBackground({ opacity: 90, fit: 'stretch' }, own)).toMatchObject({ opacity: 60, fit: 'stretch' });
    expect(shownBackground({ opacity: 20, fit: 'zoom' }, own)).toMatchObject({ opacity: 20, fit: 'fill' });
    expect(shownBackground({}, { ...own, backgroundMax: 30 })?.opacity).toBe(30);
  });

  it('never lets more than a little of the picture through under text', () => {
    for (const opacity of [10, 15, 40, 100]) {
      const look = shownBackground({ opacity }, { ...own, backgroundMax: 100 })!;
      expect((look.opacity * (100 - look.veil)) / 100).toBeLessThanOrEqual(15);
    }
  });
});
