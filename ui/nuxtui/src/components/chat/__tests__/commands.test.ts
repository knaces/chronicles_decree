import { describe, expect, it } from 'vitest';
import {
  applySlashInsertion,
  buildSlashItems,
  declaredCommands,
  describeCommandResult,
  findCommandDef,
  findSlashContext,
  insertAtCaret,
  parseDiceExpression,
  parseImageArgs,
  parseSlashInput,
  rollDice,
  resolveRollText,
  SLASH_COMMANDS,
} from '../commands';

function seededRng(values: number[]): () => number {
  let index = 0;
  return () => {
    const value = values[index] ?? 0;
    index++;
    return value;
  };
}

describe('slash command parsing', () => {
  it('parses command name and args', () => {
    expect(parseSlashInput('/image scene a dark forest')).toEqual({
      raw: '/image scene a dark forest',
      name: 'image',
      args: 'scene a dark forest',
    });
    expect(parseSlashInput('  /db rows --limit 5  ')).toEqual({
      raw: '/db rows --limit 5',
      name: 'db',
      args: 'rows --limit 5',
    });
  });

  it('returns null for plain text and incomplete command lines', () => {
    expect(parseSlashInput('hello /image')).toBeNull();
    expect(parseSlashInput('/ image')).toBeNull();
    expect(parseSlashInput('')).toBeNull();
  });

  it('resolves aliases to canonical command definitions', () => {
    expect(findCommandDef('img')?.name).toBe('image');
    expect(findCommandDef('roll')?.name).toBe('roll');
    expect(findCommandDef('nope')).toBeNull();
    expect(SLASH_COMMANDS.some((cmd) => cmd.name === 'lastreply')).toBe(false);
  });

  it('finds slash context at start or after whitespace', () => {
    expect(findSlashContext('/im', 3)).toEqual({ start: 0, end: 3, query: 'im' });
    expect(findSlashContext('hello /ro', 9)).toEqual({ start: 6, end: 9, query: 'ro' });
    expect(findSlashContext('line\n/im', 8)).toEqual({ start: 5, end: 8, query: 'im' });
    expect(findSlashContext('http://x', 8)).toBeNull();
    expect(findSlashContext('hello', 5)).toBeNull();
  });

  it('does not treat a slash inside a word as a command context', () => {
    expect(findSlashContext('a/b', 3)).toBeNull();
    expect(findSlashContext('path/to/file', 13)).toBeNull();
  });

  it('inserts slash completion at the token range and returns the caret', () => {
    const res = applySlashInsertion('hello /im world', 6, 9, '/image ');
    expect(res).toEqual({ text: 'hello /image  world', caret: 13 });
    const direct = insertAtCaret('ab', 1, 1, 'XY');
    expect(direct).toEqual({ text: 'aXYb', caret: 3 });
  });
});

describe('slash menu items', () => {
  const replies = [
    { id: 'qr1', name: 'Nod', shortcut: 'nod', text: 'You nod slowly.', category: 'actions', position: 0 },
    { id: 'qr2', name: 'Roll', shortcut: 'roll', text: 'I take a breath.', category: 'actions', position: 1 },
  ];

  it('lists commands and quick replies filtered by prefix', () => {
    const all = buildSlashItems('', replies);
    expect(all.filter((item) => item.kind === 'command').map((item) => item.label)).toEqual([
      '/image',
      '/party',
      '/expression',
      '/reword',
      '/background',
      '/scene',
      '/db',
      '/search',
      '/roll',
      '/if',
      '/calc',
      '/store',
      '/summary',
      '/choices',
    ]);
    expect(all.filter((item) => item.kind === 'quickReply').map((item) => item.label)).toEqual([
      '/nod',
      '/roll',
    ]);
    const filtered = buildSlashItems('im', replies);
    expect(filtered.map((item) => item.label)).toEqual(['/image']);
    expect(buildSlashItems('img', replies).map((item) => item.label)).toEqual(['/image']);
    const byReply = buildSlashItems('nod', replies);
    expect(byReply.some((item) => item.kind === 'quickReply' && item.target === 'qr1')).toBe(true);
  });

  it('accepts quick replies with only id/name/text and skips entries without a shortcut', () => {
    const local = [
      { id: 'qr3', name: 'Silent', text: 'A silent beat.' },
      { id: 'qr4', name: 'Wave', shortcut: '/wave', text: 'A brief wave.' },
    ];
    const items = buildSlashItems('wa', local);
    expect(items.map((item) => item.label)).toEqual(['/wave']);
    expect(buildSlashItems('', local).some((item) => item.target === 'qr3')).toBe(false);
  });
});

describe('/image argument parsing', () => {
  it('extracts an explicit leading mode', () => {
    expect(parseImageArgs('focus a lantern')).toEqual({
      mode: 'focus',
      prompt: 'a lantern',
      modeExplicit: true,
    });
    expect(parseImageArgs('raw')).toEqual({ mode: 'raw', prompt: '', modeExplicit: true });
  });

  it('defaults to scene when no mode is present', () => {
    expect(parseImageArgs('a castle on a cliff')).toEqual({
      mode: 'scene',
      prompt: 'a castle on a cliff',
      modeExplicit: false,
    });
    expect(parseImageArgs('   ')).toEqual({ mode: 'scene', prompt: '', modeExplicit: false });
  });
});

describe('dice expression parsing and rolling', () => {
  it('parses NdM with optional signed modifier', () => {
    expect(parseDiceExpression('2d6')).toEqual({ count: 2, sides: 6, modifier: 0 });
    expect(parseDiceExpression('d20+3')).toEqual({ count: 1, sides: 20, modifier: 3 });
    expect(parseDiceExpression('3d8 - 2')).toEqual({ count: 3, sides: 8, modifier: -2 });
  });

  it('rejects malformed or out-of-range expressions', () => {
    expect(parseDiceExpression('roll 2d6')).toBeNull();
    expect(parseDiceExpression('2d')).toBeNull();
    expect(parseDiceExpression('0d6')).toBeNull();
    expect(parseDiceExpression('1d1')).toBeNull();
    expect(parseDiceExpression('2d6+')).toBeNull();
  });

  it('rolls deterministically with an injected rng', () => {
    // rng 0 -> 1, rng 0.5 -> 4 on d6 (floor(0.5*6)+1 = 4)
    const outcome = rollDice('2d6+3', seededRng([0, 0.5]));
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.rolls).toEqual([1, 4]);
      expect(outcome.total).toBe(8);
      expect(outcome.notation).toBe('2d6+3');
      expect(outcome.text).toBe('[roll 2d6+3: 8]');
    }
  });

  it('keeps the high roll boundary inside the die', () => {
    const outcome = rollDice('1d6', () => 0.999999);
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.total).toBe(6);
  });

  it('returns a typed error for bad expressions and resolveRollText null', () => {
    const bad = rollDice('nope');
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toMatch(/Invalid dice expression/);
    expect(resolveRollText('2d4', seededRng([0.25, 0.75]))).toBe('[roll 2d4: 6]');
    expect(resolveRollText('nope')).toBeNull();
  });
});

describe('command result descriptions', () => {
  it('describes real command result kinds and data fallbacks', () => {
    expect(describeCommandResult({ kind: 'toast', message: 'unknown table' }))
      .toEqual({ ok: true, text: 'unknown table' });
    expect(describeCommandResult({ kind: 'row_change', message: '3 rows' }))
      .toEqual({ ok: true, text: '3 rows' });
    expect(describeCommandResult({ kind: 'job_start' }))
      .toEqual({ ok: true, text: 'Job started' });
    expect(describeCommandResult({ kind: 'summary_write', data: { entries: 2 } }))
      .toEqual({ ok: true, text: JSON.stringify({ entries: 2 }, null, 2) });
    expect(describeCommandResult(null).ok).toBe(false);
  });
});

describe('card-declared commands', () => {
  const definitions = [
    { ext_uid: 'a', commands: [{ name: 'hp', target: 'stats', description: 'Hit points' }, { name: 'doc' }, { name: 'image', target: 'x' }] },
    { ext_uid: 'b', commands: [{ name: 'HP', target: 'other' }] },
    null,
  ];

  it('lists runnable, free names once and offers them in the menu', () => {
    const declared = declaredCommands(definitions);
    expect(declared.map((command) => command.name)).toEqual(['hp']);
    expect(buildSlashItems('h', [], declared)).toContainEqual(
      expect.objectContaining({ label: '/hp', detail: 'Hit points', kind: 'command' }),
    );
  });
});
