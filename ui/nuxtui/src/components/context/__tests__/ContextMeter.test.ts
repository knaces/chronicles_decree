// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import type { PromptContextResponse } from '@/contracts/wire.generated';
import ContextMeter from '../ContextMeter.vue';
import { contextUsage } from '../context-helpers';

it('names each part with its tokens and its share of the context', () => {
  const app = mount(ContextMeter, {
    props: {
      detailed: true,
      usage: {
        used: 6020, size: 8000, state: 'ok', heavyInstructions: true, hints: [],
        parts: [
          { key: 'instructions', label: 'Instructions and cards', value: 6000 },
          { key: 'lore', label: 'Lore', value: 20 },
          { key: 'free', label: 'Free', value: 1980 },
        ],
      },
    },
  });
  expect(app.text()).toContain('Instructions and cards');
  expect(app.text()).toContain('6,000');
  expect(app.findAll('[data-context-share]').map((el) => el.text())).toEqual(['75%', '<1%', '25%']);
  // The list names every part, so nothing pops up over it.
  expect(app.find('[title]').exists()).toBe(false);
  // Oversized instructions carry a sign in words, not only a colour.
  expect(app.findAll('[data-context-heavy]').map((el) => el.text())).toEqual(['A lot']);
});

it('shows an empty Compressed row when that room went to turns sent whole', () => {
  const usage = contextUsage({
    token_estimate: 700,
    budget: {
      mcw: 1000,
      hard: { instructions: 100, lore: 0, current_turn: 0, recent_rounds: 0 },
      used: { compression: 300, lore: 0, summary: 0, verbatim: 300 },
    },
  } as unknown as PromptContextResponse)!;
  const row = usage.parts.find((part) => part.label === 'Compressed');
  expect(row?.value).toBe(0);
  expect(row?.help).toContain('word for word');
});

it('tells which part the pointer is on, and marks it in the list', async () => {
  const usage = {
    used: 60, size: 100, state: 'ok' as const, heavyInstructions: false, hints: [],
    parts: [
      { key: 'instructions' as const, label: 'Instructions and cards', value: 40 },
      { key: 'lore' as const, label: 'Lore', value: 20 },
    ],
  };
  const bar = mount(ContextMeter, { props: { usage } });
  const segments = bar.findAll('[data-slot="segment"]');
  await segments[1]!.find('[data-slot="indicator"]').trigger('pointermove');
  expect(bar.emitted('point')).toEqual([['lore']]);
  const list = mount(ContextMeter, { props: { usage, detailed: true, pointed: 'lore' } });
  expect(list.findAll('li').map((item) => item.classes('font-medium'))).toEqual([false, true]);
});

it('shows the history by the form it was sent in, and counts its turns', () => {
  const part = (turns: number, tokens: number) => ({ turns, tokens });
  const usage = (history: object) =>
    contextUsage({
      token_estimate: 700,
      budget: {
        mcw: 1000,
        hard: { instructions: 100, lore: 0, current_turn: 0, recent_rounds: 0 },
        used: { compression: 0, lore: 0, summary: 0, verbatim: 0 },
        history,
      },
    } as unknown as PromptContextResponse)!;
  const all = usage({
    cot: part(12, 100), compressed: part(40, 200), verbatim: part(18, 290),
    without_cot: 3, first_turn: 31, last_turn: 100,
  });
  expect(all.parts.map(({ label, value }) => [label, value])).toEqual([
    ['Instructions and cards', 100], ['Lore', 0], ['COT', 100], ['Compressed', 200], ['Verbatim', 300], ['Free', 300],
  ]);
  expect(all.parts[2]?.help).toContain('3 turns had no usable COT');
  const list = mount(ContextMeter, { props: { usage: all, detailed: true } });
  expect(list.get('[data-context-turns]').text()).toBe(
    'History turns: 12 COT, 40 compressed, 18 verbatim (from turn 31 of 100)',
  );
  expect(list.findAll('[data-field-help]')).toHaveLength(3);

  // Forms that are not in the prompt take no row and no count.
  const whole = usage({
    cot: part(0, 0), compressed: part(0, 0), verbatim: part(6, 600), without_cot: 0, first_turn: 0, last_turn: 5,
  });
  expect(whole.parts.map(({ key }) => key)).toEqual(['instructions', 'lore', 'turns', 'free']);
  expect(whole.turns).toBe('6 verbatim (from turn 0 of 5)');
  // No old reply has a COT: the row stays, so that is noticed.
  const missing = usage({
    cot: part(0, 0), compressed: part(1, 50), verbatim: part(6, 600), without_cot: 1, first_turn: 0, last_turn: 6,
  });
  expect(missing.parts[2]).toMatchObject({ key: 'summary', value: 0 });
  expect(missing.parts[2]?.help).toContain('1 turn had no usable COT and was');
});

it('marks instructions from half of the context on, or when the server blames them', () => {
  const heavy = (instructions: number, cause?: string) =>
    contextUsage({
      token_estimate: 700,
      budget: {
        mcw: 1000,
        hard: { instructions, lore: 0, current_turn: 0, recent_rounds: 0 },
        used: { compression: 0, lore: 0, summary: 0, verbatim: 0 },
        hints: cause ? [{ kind: 'append', cause, message: 'tight' }] : [],
      },
    } as unknown as PromptContextResponse)?.heavyInstructions;
  expect(heavy(499)).toBe(false);
  expect(heavy(500)).toBe(true);
  expect(heavy(300, 'instructions')).toBe(true);
  expect(heavy(300, 'lore')).toBe(false);
});
