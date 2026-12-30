// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import OptionalContentDialog from '../OptionalContentDialog.vue';
import type { OptionalGroup } from '../content-size';

enableAutoUnmount(afterEach);

const groups: OptionalGroup[] = [
  { key: 'greetings', label: 'Greetings', tab: 'scenarios', items: [
    { name: 'Hello', text: 'hello', when: 'Chosen when a chat starts' },
    { name: 'Rain', text: 'rain', when: 'Chosen when a chat starts' },
  ] },
];

async function open(tokens: Map<string, number>, reading = false) {
  const opened: string[] = [];
  mount(() => h(UApp, null, () =>
    h(OptionalContentDialog, { groups, free: ['2 displays'], tokens, reading, onOpen: (tab: string) => opened.push(tab) }),
  ), { attachTo: document.body });
  await nextTick();
  await nextTick();
  return opened;
}
const text = (selector: string) => document.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim();

it('sums the items, lists each with its size, and leads to its tab', async () => {
  const opened = await open(new Map([['hello', 5], ['rain', 7]]));
  expect(text('[data-optional-content-summary]')).toBe('2 items, about 12 tokens in all');
  expect(text('[data-optional-content-item]')).toBe('HelloChosen when a chat starts5 tokens');
  expect(text('[data-optional-content]')).toContain('2 displays, which take no tokens');
  document.querySelector<HTMLElement>('[aria-label="Edit Greetings"]')!.click();
  expect(opened).toEqual(['scenarios']);
});

it('gives no sum before every item is counted, and no way to edit where one only reads', async () => {
  await open(new Map([['hello', 5]]), true);
  expect(text('[data-optional-content-summary]')).toBe('2 items. Counting tokens...');
  expect(document.querySelector('[aria-label="Edit Greetings"]')).toBeNull();
});
