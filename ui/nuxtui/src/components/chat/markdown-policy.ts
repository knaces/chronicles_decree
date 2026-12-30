// Markdown prose owner policy: parser/plugin options and the
// streaming caret effect shared by MarkdownProse.
//
// Sanitizer policy: raw HTML and Comark component/attribute syntax are disabled
// at parse time (`registerDefaultPlugins: false` is comark's supported switch),
// so raw tags remain plain text nodes that Vue renders escaped (never v-html).
// The explicit `security` plugin is defense-in-depth for AST props/URLs
// (blocked active tags, safe protocols only, no data images).
import type { ElementNode, MarkdownProps, Node } from '@comark/vue';
import breaks from '@comark/vue/plugins/breaks';
import security from '@comark/vue/plugins/security';

export type MarkdownStreamEffect = NonNullable<MarkdownProps['effects']>[number];
export type MarkdownParserOptions = NonNullable<MarkdownProps['options']>;

export const MARKDOWN_CARET_CLASS = 'markdown-stream-caret';
const STREAMING_CARET_KEY = 'markdown-prose-caret';

const BLOCKED_TAGS = [
  'script',
  'style',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'option',
  'link',
  'meta',
  'base',
  'svg',
  'math',
  'noscript',
  'template',
];

/**
 * Parser options for the prose owner. Default plugins (HTML, components,
 * attributes, frontmatter) are off; markdown-exit keeps raw HTML as literal
 * text. Heading ids are disabled so repeated headings in separate messages do
 * not duplicate DOM ids, and autoClose ignores raw HTML tag fragments so they
 * stream immediately as text.
 */
export const markdownParserOptions: MarkdownParserOptions = {
  registerDefaultPlugins: false,
  headingIds: false,
  autoClose: { htmlTags: false },
};

export const markdownParserPlugins: NonNullable<MarkdownProps['plugins']> = [
  // Chat text breaks lines with single newlines.
  breaks(),
  security({
    allowedProtocols: ['http', 'https', 'mailto', 'tel'],
    allowDataImages: false,
    blockedTags: BLOCKED_TAGS,
  }),
];

/** For texts that ship with the app: their links also name places in it (`app:`). */
export const ownTextPlugins: NonNullable<MarkdownProps['plugins']> = [
  security({ allowDataImages: false, blockedTags: BLOCKED_TAGS }),
];

function createCaretNode(): ElementNode {
  return [
    'span',
    {
      class: MARKDOWN_CARET_CLASS,
      'aria-hidden': 'true',
      $: { key: STREAMING_CARET_KEY },
    },
  ];
}

function appendCaretToLastText(node: ElementNode, caret: ElementNode): ElementNode | null {
  for (let index = node.length - 1; index >= 2; index -= 1) {
    const child = node[index];
    if (typeof child === 'string') {
      return [...node, caret];
    }
    if (Array.isArray(child) && child[0] !== null) {
      const updated = appendCaretToLastText(child as ElementNode, caret);
      if (updated) {
        const copy = node.slice() as ElementNode;
        copy[index] = updated;
        return copy;
      }
    }
  }
  return null;
}

function appendCaret(nodes: Node[], caret: ElementNode): Node[] {
  const lastIndex = nodes.length - 1;
  const last = nodes[lastIndex];
  if (Array.isArray(last) && last[0] !== null) {
    const updated = appendCaretToLastText(last as ElementNode, caret);
    if (updated) {
      const copy = nodes.slice();
      copy[lastIndex] = updated;
      return copy;
    }
  }
  return [...nodes, caret];
}

/**
 * Comark stream effect: while streaming, append an inert caret span after the
 * last text node (copies only the touched path; never mutates input nodes).
 * Visuals are owned by MarkdownProse scoped CSS (absolute, zero layout shift).
 */
export const streamingCaretEffect: MarkdownStreamEffect = {
  name: 'markdown-prose-caret',
  apply(nodes, context) {
    if (!context.streaming || nodes.length === 0) return nodes;
    return appendCaret(nodes, createCaretNode());
  },
};

export const markdownEffects: readonly MarkdownStreamEffect[] = [streamingCaretEffect];
