// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import MarkdownProse from '../MarkdownProse.vue';
import { HIGHLIGHT_MAX_CHARS, highlightCode } from '../code-highlight';

async function prose(text: string, streaming = false) {
  const wrapper = mount(MarkdownProse, { props: { text, streaming } });
  await flushPromises();
  return wrapper;
}

describe('code highlighting', () => {
  it('colours a labelled block without changing its text or making markup', async () => {
    const source = 'const a = "<img src=x onerror=alert(1)>";';
    const wrapper = await prose('```js\n' + source + '\n```');
    await expect.poll(() => wrapper.find('[data-highlighted]').exists()).toBe(true);
    const code = wrapper.get('pre code');
    expect(code.text()).toBe(source);
    expect(code.find('.hljs-keyword').text()).toBe('const');
    expect(wrapper.find('img').exists()).toBe(false);
  });

  it('leaves unlabelled, unknown and oversized blocks plain', async () => {
    for (const fence of ['```\nconst a = 1;\n```', '```nosuchthing\nconst a = 1;\n```']) {
      const wrapper = await prose(fence);
      expect(wrapper.find('[data-highlighted]').exists()).toBe(false);
      expect(wrapper.get('pre').text()).toBe('const a = 1;');
    }
    expect(await highlightCode('x'.repeat(HIGHLIGHT_MAX_CHARS + 1), 'js')).toBeNull();
  });

  it('waits for a streaming block to close', async () => {
    const wrapper = await prose('```js\nconst a = 1;', true);
    await flushPromises();
    expect(wrapper.find('[data-highlighted]').exists()).toBe(false);
    await wrapper.setProps({ text: '```js\nconst a = 1;\n```\n\nDone' });
    await expect.poll(() => wrapper.find('[data-highlighted]').exists()).toBe(true);
  });
});
