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
  expect(app.get('[data-context-segment=lore]').attributes('title')).toBe(
    'Lore: 20 tokens, <1% of the context',
  );
  // Oversized instructions carry a sign in words, not only a colour.
  expect(app.findAll('[data-context-heavy]').map((el) => el.text())).toEqual(['A lot']);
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
