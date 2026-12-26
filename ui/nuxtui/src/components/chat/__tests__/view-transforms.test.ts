// @vitest-environment happy-dom
// Display transforms: macros, line breaks and code blocks change what is shown,
// never the text passed in.
import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import MarkdownProse from '../MarkdownProse.vue';

async function render(text: string, macros?: Record<string, string>) {
  const wrapper = mount(MarkdownProse, { props: { text, macros } });
  await flushPromises();
  await flushPromises();
  return wrapper;
}

describe('view transforms', () => {
  it('expands known macros in prose and leaves code and unknown names', async () => {
    const wrapper = await render('{{user}} meets *{{firstnotuser}}* at {{nowhere}}\n\n`{{user}}`', {
      user: 'Ada_*x*',
      firstnotuser: 'Bo',
    });
    expect(wrapper.find('p').text()).toBe('Ada_*x* meets Bo at {{nowhere}}');
    expect(wrapper.find('code').text()).toBe('{{user}}');
    expect(wrapper.find('em').text()).toBe('Bo');
  });

  it('follows a name that arrives after the text', async () => {
    const wrapper = await render('Hi {{user}}', {});
    expect(wrapper.text()).toContain('Hi {{user}}');
    await wrapper.setProps({ macros: { user: 'Ada' } });
    await flushPromises();
    expect(wrapper.text()).toContain('Hi Ada');
  });

  it('marks quoted speech across emphasis, not measures or code', async () => {
    const wrapper = await render('"Go *now*," she said. A 6" nail, `"x"`.\n\n"Never closed\n\nNext');
    const spoken = wrapper.findAll('.chat-speech').map((span) => span.text());
    expect(spoken).toEqual(['"Go', 'now', ',"', '"Never closed']);
    expect(wrapper.find('p').text()).toBe('"Go now," she said. A 6" nail, "x".');
  });

  it('keeps single line breaks', async () => {
    const wrapper = await render('one\ntwo');
    expect(wrapper.findAll('br')).toHaveLength(1);
  });

  it('shows tables, including one without a divider row', async () => {
    const wrapper = await render('|a|b|\n|1|2|');
    expect(wrapper.find('table td').text()).toBe('1');
  });

  it('labels a code block and copies only its code', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const wrapper = await render('```js\nconst a = 1;\nconst b = 2;\n```');
    expect(wrapper.find('[data-code-language]').text()).toBe('js');
    expect(wrapper.findAll('pre br')).toHaveLength(0);
    await wrapper.find('[data-code-copy]').trigger('click');
    expect(writeText).toHaveBeenCalledWith('const a = 1;\nconst b = 2;');
  });
});
