import { describe, expect, it } from 'vitest';
import { DEFAULT_APPEARANCE, appearanceStyles, parseAppearance, pictureBox } from '../appearance';

describe('appearance', () => {
  it('leaves the shipped tokens alone at the defaults, except the text colors', () => {
    const { '--chat-speech': speech, '--chat-action': action, ...rest } =
      appearanceStyles(DEFAULT_APPEARANCE);
    expect(speech).toBe('var(--ui-warning)');
    expect(action).toBe('var(--ui-text-muted)');
    expect(Object.values(rest).every((value) => value === '')).toBe(true);
  });

  it('keeps the chat size when the app size changes', () => {
    const styles = appearanceStyles({ ...DEFAULT_APPEARANCE, appSize: 20, chatSize: 16 });
    const root = (parseFloat(styles['font-size']!) / 100) * 16;
    expect(parseFloat(styles['--text-chat']!) * root).toBeCloseTo(16, 1);
  });

  it('drops unknown values and keeps sizes in range', () => {
    expect(parseAppearance({ chatSize: 99, appSize: 1, density: 7, chatFont: 'x', pictureSide: 'top', pictureSize: 500 })).toEqual({
      ...DEFAULT_APPEARANCE,
      chatSize: 28,
      appSize: 11,
    });
    expect(parseAppearance(null)).toEqual(DEFAULT_APPEARANCE);
  });

  it('fits pictures into a named size or a box of the user\'s own', () => {
    expect(pictureBox(DEFAULT_APPEARANCE).height).toBe('min(24rem, 70svh)');
    const own = parseAppearance({ pictureSize: 0, pictureWidth: 900, pictureHeight: 20 });
    expect(pictureBox(own)).toEqual({ width: '900px', height: '160px' });
  });

  it('names an installed font without letting it end the value', () => {
    const styles = appearanceStyles({
      ...DEFAULT_APPEARANCE,
      chatFont: 'other',
      chatFontName: 'Ver"da\\na',
    });
    expect(styles['--font-chat']).toMatch(/^"Verdana", /);
  });
});
