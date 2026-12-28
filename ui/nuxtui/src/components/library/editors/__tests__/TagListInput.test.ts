// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { defineComponent, h, ref } from 'vue';
import { enableAutoUnmount, flushPromises } from '@vue/test-utils';
import { mountInApp } from '@/components/container/__tests__/mount';
import TagListInput from '../TagListInput.vue';

enableAutoUnmount(afterEach);

function mountTags(initial: string[] = [], suggestions?: string[], sortable = false) {
  const tags = ref<string[]>(initial);
  const field = mountInApp(
    defineComponent(() => () => h(TagListInput, { modelValue: tags.value, suggestions, sortable, 'onUpdate:modelValue': (next: string[]) => (tags.value = next) })),
  );
  return { tags, field, input: field.find('input') };
}

describe('TagListInput', () => {
  it('adds on Enter and ignores Enter that belongs to an input method', async () => {
    const { tags, input } = mountTags();
    (input.element as HTMLInputElement).value = '  hero ';
    await input.trigger('keydown', { key: 'Enter', isComposing: true });
    await flushPromises();
    (input.element as HTMLInputElement).value = '  hero ';
    await input.trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect(tags.value).toEqual(['hero']);
  });

  it('adds what is typed on leaving the field, once', async () => {
    const { tags, input } = mountTags(['hero']);
    (input.element as HTMLInputElement).value = 'king';
    await input.trigger('blur');
    await flushPromises();
    expect(tags.value).toEqual(['hero', 'king']);
    (input.element as HTMLInputElement).value = 'king ';
    await input.trigger('blur');
    await flushPromises();
    expect(tags.value).toEqual(['hero', 'king']);
  });

  it('splits a pasted list', async () => {
    const { tags, input } = mountTags();
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', { value: { getData: () => 'alpha, beta\ngamma' } });
    input.element.dispatchEvent(paste);
    await flushPromises();
    expect(tags.value).toEqual(['alpha', 'beta', 'gamma']);
  });

  it('keeps exact words as typed, with a line break shown as \\n', async () => {
    const words = ref<string[]>(['\n']);
    const field = mountInApp(
      defineComponent(() => () =>
        h(TagListInput, { modelValue: words.value, exact: true, 'onUpdate:modelValue': (next: string[]) => (words.value = next) }),
      ),
    );
    expect(field.text()).toContain('\\n');
    for (const text of ['a, b ', 'x\\ny']) {
      const input = field.find('input');
      (input.element as HTMLInputElement).value = text;
      await input.trigger('keydown', { key: 'Enter' });
      await flushPromises();
    }
    expect(words.value).toEqual(['\n', 'a, b ', 'x\ny']);
  });

  describe('with suggestions', () => {
    const type = async (input: ReturnType<typeof mountTags>['input'], text: string) => {
      // The menu clears its text once, right after it is mounted.
      await flushPromises();
      (input.element as HTMLInputElement).focus();
      await input.setValue(text);
      await flushPromises();
    };
    const offered = () =>
      [...document.body.querySelectorAll('[role="option"]')].map((item) => item.textContent?.trim());

    it('offers matching words not in the list yet, and adds the picked one alone', async () => {
      const { tags, input } = mountTags(['sea'], ['gothic victorian', 'sea', 'Victorian', 'city']);
      await type(input, 'vic');
      expect(offered()).toEqual(['Add "vic"', 'Victorian', 'gothic victorian']);
      await input.trigger('keydown', { key: 'ArrowDown' });
      await input.trigger('keydown', { key: 'Enter' });
      await flushPromises();
      expect(tags.value).toEqual(['sea', 'Victorian']);
      await input.trigger('focusout');
      await flushPromises();
      expect(tags.value).toEqual(['sea', 'Victorian']);
    });

    it('moves a word by its grip, and the focus goes with it', async () => {
      const { tags, field } = mountTags(['Narrative', 'sea', 'Free-form party'], [], true);
      await flushPromises();
      for (let press = 0; press < 2; press += 1) {
        const grip = document.activeElement?.matches('[data-drag-grip]')
          ? document.activeElement
          : field.findAll('[data-drag-grip]')[2]!.element;
        (grip as HTMLElement).focus();
        grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
        await flushPromises();
      }
      expect(tags.value).toEqual(['Free-form party', 'Narrative', 'sea']);
      expect(document.activeElement?.getAttribute('aria-label')).toBe('Move tag Free-form party');
    });

    it('adds the word as typed on Enter, a comma, leaving and paste', async () => {
      const { tags, input } = mountTags([], ['artist']);
      await type(input, 'art');
      await input.trigger('keydown', { key: 'Enter' });
      await flushPromises();
      expect(tags.value).toEqual(['art']);
      await type(input, 'king,');
      expect(tags.value).toEqual(['art', 'king']);
      await type(input, 'queen');
      await input.trigger('focusout');
      await flushPromises();
      expect(tags.value).toEqual(['art', 'king', 'queen']);
      const paste = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(paste, 'clipboardData', { value: { getData: () => 'a, b\nc' } });
      input.element.dispatchEvent(paste);
      await flushPromises();
      expect(tags.value).toEqual(['art', 'king', 'queen', 'a', 'b', 'c']);
    });
  });
});
