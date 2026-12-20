// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import MarkdownProse from '../MarkdownProse.vue';

enableAutoUnmount(afterEach);

type ProseProps = { text: string; streaming?: boolean };

async function renderMarkdown(props: ProseProps, attrs?: Record<string, string>) {
  const wrapper = mount(MarkdownProse, { props, attrs });
  await flushPromises();
  return wrapper;
}

describe('MarkdownProse contract', () => {
  it('exposes the root data contract and passes class attrs through', async () => {
    const wrapper = await renderMarkdown({ text: 'Hello' }, { class: 'extra-prose-class' });
    const root = wrapper.find('[data-markdown-prose]');
    expect(root.exists()).toBe(true);
    expect(root.attributes('data-streaming')).toBe('false');
    expect(root.classes()).toContain('markdown-prose');
    expect(root.classes()).toContain('extra-prose-class');
    expect(root.text()).toContain('Hello');
  });

  it('renders nothing for empty or whitespace text', async () => {
    for (const text of ['', '   \n  ']) {
      const wrapper = await renderMarkdown({ text });
      expect(wrapper.find('[data-markdown-prose]').exists()).toBe(true);
      expect(wrapper.find('.comark-content').exists()).toBe(false);
      expect(wrapper.text().trim()).toBe('');
    }
  });

  it('re-renders when the text prop changes', async () => {
    const wrapper = await renderMarkdown({ text: '# First' });
    expect(wrapper.find('h1').text()).toBe('First');

    await wrapper.setProps({ text: 'Second paragraph' });
    await flushPromises();
    expect(wrapper.find('h1').exists()).toBe(false);
    expect(wrapper.find('p').text()).toBe('Second paragraph');
  });
});

describe('MarkdownProse formatting', () => {
  it('renders headings, emphasis, links, lists, blockquotes, code fences/classes, and tables', async () => {
    const source = [
      '# Heading one',
      '',
      '## Heading two',
      '',
      '**bold** and *italic* and `inline` with [link](https://example.com)',
      '',
      '- one',
      '- two',
      '',
      '1. first',
      '2. second',
      '',
      '> quoted **line**',
      '',
      '```js',
      'const answer = 42;',
      '```',
      '',
      '| Name | Value |',
      '| --- | --- |',
      '| Alpha | 1 |',
    ].join('\n');
    const wrapper = await renderMarkdown({ text: source });

    expect(wrapper.find('h1').text()).toBe('Heading one');
    expect(wrapper.find('h2').text()).toBe('Heading two');
    expect(wrapper.find('strong').text()).toBe('bold');
    expect(wrapper.find('em').text()).toBe('italic');
    expect(wrapper.find('p code').text()).toBe('inline');
    const link = wrapper.find('a');
    expect(link.text()).toBe('link');
    expect(link.attributes('href')).toBe('https://example.com');
    expect(wrapper.findAll('ul li').map((item) => item.text())).toEqual(['one', 'two']);
    expect(wrapper.findAll('ol li').map((item) => item.text())).toEqual(['first', 'second']);
    expect(wrapper.find('blockquote').text()).toContain('quoted');
    expect(wrapper.find('blockquote strong').text()).toBe('line');

    const code = wrapper.find('pre code');
    expect(code.classes()).toContain('language-js');
    expect(code.text()).toBe('const answer = 42;');
    expect(wrapper.find('pre').attributes('data-language')).toBe('js');

    expect(wrapper.find('.markdown-table-scroll > table').exists()).toBe(true);
    expect(wrapper.findAll('thead th').map((cell) => cell.text())).toEqual(['Name', 'Value']);
    expect(wrapper.findAll('tbody td').map((cell) => cell.text())).toEqual(['Alpha', '1']);
  });

  it('does not interpret markdown inside fenced code', async () => {
    const wrapper = await renderMarkdown({ text: '```\n**not bold** <tag>\n```' });
    expect(wrapper.find('strong').exists()).toBe(false);
    const code = wrapper.find('pre code');
    expect(code.text()).toContain('**not bold**');
    expect(code.text()).toContain('<tag>');
  });
});

describe('MarkdownProse security', () => {
  it('keeps raw HTML tags and event attributes inert as escaped text', async () => {
    const source = '<script>alert("x")</script> <img src=x onerror=alert(1)> <span onclick="steal()">tag</span>';
    const wrapper = await renderMarkdown({ text: source });

    expect(wrapper.find('script').exists()).toBe(false);
    expect(wrapper.find('img').exists()).toBe(false);
    expect(wrapper.find('span[onclick]').exists()).toBe(false);
    expect(wrapper.find('[onclick]').exists()).toBe(false);
    expect(wrapper.find('[onerror]').exists()).toBe(false);

    const html = wrapper.html();
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(wrapper.text()).toContain('<script>alert("x")</script>');
  });

  it('escapes HTML inside inline code and fenced code', async () => {
    const inline = await renderMarkdown({ text: 'use `<b>tag</b>` here' });
    expect(inline.find('code').text()).toBe('<b>tag</b>');
    expect(inline.find('b').exists()).toBe(false);

    const fenced = await renderMarkdown({ text: '```html\n<script>bad()</script>\n```' });
    const code = fenced.find('pre code');
    expect(code.classes()).toContain('language-html');
    expect(code.text()).toContain('<script>bad()</script>');
    expect(fenced.find('script').exists()).toBe(false);
    expect(fenced.html()).not.toContain('<script>bad()');
  });

  it('sanitizes fenced language metadata and classes', async () => {
    const wrapper = await renderMarkdown({ text: '```js" onload="x\ncode\n```' });
    expect(wrapper.find('pre').attributes('onload')).toBeUndefined();
    expect(wrapper.findAll('[onload]')).toHaveLength(0);
    const code = wrapper.find('pre code');
    expect(code.classes()).toEqual(['language-js']);
  });

  it('keeps unsafe javascript links inert as text', async () => {
    const wrapper = await renderMarkdown({ text: '[click](javascript:alert(1))' });
    expect(wrapper.find('a').exists()).toBe(false);
    expect(wrapper.find('[href]').exists()).toBe(false);
    expect(wrapper.text()).toContain('javascript:alert(1)');
  });
});

describe('MarkdownProse streaming', () => {
  it('toggles data-streaming, closes unfinished markdown, and mounts the caret only while live', async () => {
    const wrapper = mount(MarkdownProse, {
      props: { text: '# Live\n\n**unfinished', streaming: true },
    });
    await flushPromises();

    const root = wrapper.find('[data-markdown-prose]');
    expect(root.attributes('data-streaming')).toBe('true');
    expect(wrapper.find('h1').text()).toBe('Live');
    expect(wrapper.find('strong').text()).toBe('unfinished');

    const caret = wrapper.find('.markdown-stream-caret');
    expect(caret.exists()).toBe(true);
    expect(caret.attributes('aria-hidden')).toBe('true');

    await wrapper.setProps({ streaming: false });
    await flushPromises();
    expect(root.attributes('data-streaming')).toBe('false');
    expect(wrapper.find('.markdown-stream-caret').exists()).toBe(false);
  });

  it('renders incomplete code fences and tables while streaming without throwing', async () => {
    const fence = await renderMarkdown({ text: '```ts\nconst live = 1', streaming: true });
    expect(fence.find('pre code').classes()).toContain('language-ts');
    expect(fence.find('pre code').text()).toBe('const live = 1');

    const table = await renderMarkdown({ text: '| A | B |\n| --- | --- |\n| 1', streaming: true });
    expect(table.find('table').exists()).toBe(true);
    expect(table.find('.markdown-stream-caret').exists()).toBe(true);
  });
});
