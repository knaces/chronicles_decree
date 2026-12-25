import { describe, expect, it } from 'vitest';
import { spokenParts } from '../spoken-text';

const parts = (text: string, options = {}) =>
  spokenParts(text, { dialogueOnly: false, voice: 'ana', narrator: '', ...options }).map(({ voice, text: said }) => [voice, said]);

// The first cases are those of server/internal/speech/text_test.go.
describe('spokenParts', () => {
  it('speaks plain text', () => {
    const text =
      '# Dawn\n\n*She* smiles at **you**.<br>\n```\ncode\n```\n![map](a.png) See [the gate](http://x) for a snake_case _word_.\n\n---\n- One';
    expect(parts(text)).toEqual([['ana', 'Dawn\nShe smiles at you.\nSee the gate for a snake_case word.\nOne']]);
    expect(parts('*** ... ***')).toEqual([]);
  });

  it('keeps dialogue and narration apart', () => {
    const text = 'She turns. "Who\'s there?" A pause. “Show yourself!”\n"Left open\nThe wind answers.';
    expect(parts(text, { narrator: 'nar' })).toEqual([
      ['nar', 'She turns.'],
      ['ana', '"Who\'s there?"'],
      ['nar', 'A pause.'],
      ['ana', '“Show yourself!”\n"Left open'],
      ['nar', 'The wind answers.'],
    ]);
    expect(parts(text, { narrator: 'nar', dialogueOnly: true })).toEqual([
      ['ana', '"Who\'s there?" “Show yourself!”\n"Left open'],
    ]);
  });

  it('cuts long text into short parts and loses nothing', () => {
    const text = `${'The road went on past the mill. '.repeat(20)}${'word '.repeat(200)}${'字'.repeat(300)}`;
    const said = parts(text).map(([, part]) => part!);
    expect(said[0]).toMatch(/mill\.$/);
    expect(Math.max(...said.map((part) => part.length))).toBeLessThanOrEqual(160);
    expect(Math.max(...said.filter((part) => part.startsWith('字')).map((part) => part.length))).toBeLessThanOrEqual(40);
    expect(said.join('').replaceAll(' ', '')).toBe(text.replaceAll(' ', ''));
  });
});
