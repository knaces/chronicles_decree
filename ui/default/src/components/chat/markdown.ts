// Small, safe local markdown renderer for chat message bodies.
// All raw text is HTML-escaped before any markup is emitted; user content can
// never inject tags, attributes, or URLs. Returns a sanitized HTML string for
// v-html consumption (headings, paragraphs, line breaks, bold, italic, inline
// code, fenced code blocks, lists, blockquotes).

const ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ESCAPE_MAP[char] ?? char);
}

class PlaceholderStore {
  private readonly values: string[] = [];

  add(html: string): string {
    const token = `\u0000PH${this.values.length}\u0000`;
    this.values.push(html);
    return token;
  }

  restore(html: string): string {
    return html.replace(/\u0000PH(\d+)\u0000/g, (_match, index: string) => {
      return this.values[Number(index)] ?? '';
    });
  }
}

const TOKEN_LINE_RE = /^\u0000PH\d+\u0000$/;

function extractFencedCode(source: string, store: PlaceholderStore): string {
  return source.replace(/```([^\n`]*)\n?([\s\S]*?)```/g, (_match, info: string, code: string) => {
    const lang = (info ?? '').trim().split(/\s+/)[0]?.replace(/[^A-Za-z0-9_+-]/g, '') ?? '';
    const cls = lang ? ` class="language-${lang}"` : '';
    const html = `<pre><code${cls}>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`;
    return `\n${store.add(html)}\n`;
  });
}

function extractInlineCode(source: string, store: PlaceholderStore): string {
  return source.replace(/`([^`\n]+)`/g, (_match, code: string) => {
    return store.add(`<code>${escapeHtml(code)}</code>`);
  });
}

function renderInline(raw: string): string {
  let text = escapeHtml(raw);
  text = text.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/\*([^*\n]+?)\*/g, '<em>$1</em>');
  text = text.replace(/(^|[\s(])_([^_\n]+?)_(?=$|[\s).,;:!?])/g, '$1<em>$2</em>');
  return text;
}

function isBlockStart(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (TOKEN_LINE_RE.test(trimmed)) return true;
  if (/^#{1,6}\s+/.test(trimmed)) return true;
  if (/^>\s?/.test(trimmed)) return true;
  if (/^\s*[-*+]\s+/.test(line)) return true;
  if (/^\s*\d+[.)]\s+/.test(line)) return true;
  return false;
}

function renderBlocks(lines: string[]): string {
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();
    if (!trimmed) {
      i++;
      continue;
    }
    if (TOKEN_LINE_RE.test(trimmed)) {
      out.push(trimmed);
      i++;
      continue;
    }
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(trimmed);
    if (heading) {
      const level = (heading[1] ?? '#').length;
      out.push(`<h${level}>${renderInline(heading[2] ?? '')}</h${level}>`);
      i++;
      continue;
    }
    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test((lines[i] ?? '').trim())) {
        quoteLines.push((lines[i] ?? '').trim().replace(/^>\s?/, ''));
        i++;
      }
      out.push(`<blockquote><p>${quoteLines.map(renderInline).join('<br>')}</p></blockquote>`);
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i] ?? '')) {
        items.push((lines[i] ?? '').replace(/^\s*[-*+]\s+/, ''));
        i++;
      }
      out.push(`<ul>${items.map((item) => `<li>${renderInline(item)}</li>`).join('')}</ul>`);
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i] ?? '')) {
        items.push((lines[i] ?? '').replace(/^\s*\d+[.)]\s+/, ''));
        i++;
      }
      out.push(`<ol>${items.map((item) => `<li>${renderInline(item)}</li>`).join('')}</ol>`);
      continue;
    }
    const paragraph: string[] = [line];
    i++;
    while (i < lines.length && !isBlockStart(lines[i] ?? '')) {
      paragraph.push(lines[i] ?? '');
      i++;
    }
    out.push(`<p>${paragraph.map(renderInline).join('<br>')}</p>`);
  }
  return out.join('');
}

/** Render markdown to sanitized HTML. Raw HTML in the source is always escaped. */
export function renderMarkdown(source: string | null | undefined): string {
  if (!source) return '';
  const normalized = String(source).replace(/\r\n?/g, '\n').replace(/\u0000/g, '');
  if (normalized.trim().length === 0) return '';
  const store = new PlaceholderStore();
  const withFences = extractFencedCode(normalized, store);
  const withInline = extractInlineCode(withFences, store);
  const lines = withInline.split('\n');
  const html = renderBlocks(lines);
  return store.restore(html);
}
