import { describe, expect, it } from 'vitest';
import { escapeHtml, renderMarkdown } from '../markdown';

describe('markdown renderer escaping', () => {
  it('escapes raw HTML tags and event handlers', () => {
    const html = renderMarkdown('<script>alert("x")</script> <img src=x onerror=alert(1)>');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('escapes HTML inside inline code and fenced code', () => {
    const inline = renderMarkdown('use `<b>tag</b>` here');
    expect(inline).toContain('<code>&lt;b&gt;tag&lt;/b&gt;</code>');
    expect(inline).not.toContain('<b>tag</b>');

    const fenced = renderMarkdown('```html\n<script>bad()</script>\n```');
    expect(fenced).toContain('<pre><code class="language-html">');
    expect(fenced).toContain('&lt;script&gt;bad()&lt;/script&gt;');
    expect(fenced).not.toContain('<script>');
  });

  it('sanitizes fenced language classes', () => {
    const fenced = renderMarkdown('```js" onload="x\ncode\n```');
    expect(fenced).not.toContain('onload="x"');
    expect(fenced).not.toContain('<pre><code class="js"');
  });

  it('does not linkify or inject URLs', () => {
    const html = renderMarkdown('[click](javascript:alert(1))');
    expect(html).not.toContain('<a');
    expect(html).not.toContain('href=');
    expect(html).toContain('javascript:alert(1)');
  });

  it('leaves nested/malformed placeholder markers harmless', () => {
    const html = renderMarkdown('\u0000PH0\u0000 plain');
    expect(html).not.toContain('\u0000');
    expect(html).toContain('PH0');
  });

  it('escapeHtml handles all five characters', () => {
    expect(escapeHtml(`<>&"'`)).toBe('&lt;&gt;&amp;&quot;&#39;');
  });
});

describe('markdown block and inline rendering', () => {
  it('renders paragraphs and line breaks', () => {
    const html = renderMarkdown('first line\nsecond line\n\nsecond paragraph');
    expect(html).toBe('<p>first line<br>second line</p><p>second paragraph</p>');
  });

  it('renders headings, bold, italic and inline code', () => {
    const html = renderMarkdown('## Title\n\n**bold** and *italic* and _also italic_ and `code`');
    expect(html).toContain('<h2>Title</h2>');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<em>italic</em>');
    expect(html).toContain('<em>also italic</em>');
    expect(html).toContain('<code>code</code>');
  });

  it('renders unordered and ordered lists', () => {
    const ul = renderMarkdown('- one\n- two');
    expect(ul).toBe('<ul><li>one</li><li>two</li></ul>');
    const ol = renderMarkdown('1. first\n2. second');
    expect(ol).toBe('<ol><li>first</li><li>second</li></ol>');
  });

  it('renders blockquotes', () => {
    const html = renderMarkdown('> quoted **line**\n> next');
    expect(html).toBe('<blockquote><p>quoted <strong>line</strong><br>next</p></blockquote>');
  });

  it('returns empty string for empty input', () => {
    expect(renderMarkdown('')).toBe('');
    expect(renderMarkdown(null)).toBe('');
    expect(renderMarkdown('   \n  ')).toBe('');
  });

  it('does not interpret markdown inside fenced code', () => {
    const html = renderMarkdown('```\n**not bold** <tag>\n```');
    expect(html).not.toContain('<strong>');
    expect(html).toContain('**not bold**');
    expect(html).toContain('&lt;tag&gt;');
  });
});
