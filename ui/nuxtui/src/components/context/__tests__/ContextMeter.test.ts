// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import ContextMeter from '../ContextMeter.vue';

it('names each part with its tokens and its share of the context', () => {
  const app = mount(ContextMeter, {
    props: {
      detailed: true,
      usage: {
        used: 6020, size: 8000, state: 'ok', hints: [],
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
});
