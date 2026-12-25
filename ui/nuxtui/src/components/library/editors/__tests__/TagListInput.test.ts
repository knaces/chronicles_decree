// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { defineComponent, h, ref } from 'vue';
import { enableAutoUnmount, flushPromises } from '@vue/test-utils';
import { mountInApp } from '@/components/container/__tests__/mount';
import TagListInput from '../TagListInput.vue';

enableAutoUnmount(afterEach);

function mountTags(initial: string[] = []) {
  const tags = ref<string[]>(initial);
  const field = mountInApp(
    defineComponent(() => () => h(TagListInput, { modelValue: tags.value, 'onUpdate:modelValue': (next: string[]) => (tags.value = next) })),
  );
  return { tags, input: field.find('input') };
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
});
