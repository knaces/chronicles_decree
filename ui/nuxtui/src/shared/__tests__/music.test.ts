import { describe, expect, it } from 'vitest';
import { distinctWords, evenVolume, joinTrackTags, measureSound, splitTrackTags, trackLength } from '../music';

const RATE = 1000;
/** A tone of so many seconds at a level. */
const tone = (seconds: number, level: number): number[] =>
  Array.from({ length: seconds * RATE }, (_, i) => level * Math.sin(i * 0.7));

describe('tags of a track', () => {
  it('tells moods and categories from other tags, and puts them back', () => {
    const tags = ['mood:calm', 'category:Fantasy', 'tavern', 'Mood: sad'];
    const split = splitTrackTags(tags);
    expect(split).toEqual({ moods: ['calm', 'sad'], categories: ['Fantasy'], others: ['tavern'] });
    expect(joinTrackTags(split)).toEqual(['mood:calm', 'mood:sad', 'category:Fantasy', 'tavern']);
  });

  it('lists a word once however it is written', () => {
    expect(distinctWords([['sad', 'Calm'], ['calm']])).toEqual(['Calm', 'sad']);
  });
});

describe('measureSound', () => {
  it('finds where the fade-out begins and leaves silence out of the level', () => {
    const sound = measureSound([new Float32Array([...tone(10, 0.5), ...tone(2, 0.01), ...tone(3, 0)])], RATE)!;
    expect(sound.seconds).toBe(15);
    expect(sound.ends).toBeCloseTo(10, 0);
    expect(sound.loudness).toBeCloseTo(20 * Math.log10(0.5 / Math.SQRT2), 0);
  });

  it('has nothing to say about silence', () => {
    expect(measureSound([new Float32Array(100)], RATE)).toBeNull();
    expect(measureSound([], RATE)).toBeNull();
  });
});

it('turns loud tracks down and never a quiet one up', () => {
  expect(evenVolume({ seconds: 1, ends: 1, loudness: -10 })).toBeCloseTo(0.316, 2);
  expect(evenVolume({ seconds: 1, ends: 1, loudness: -30 })).toBe(1);
});

it('writes a length as minutes and seconds', () => {
  expect(trackLength(65.4)).toBe('1:05');
});
