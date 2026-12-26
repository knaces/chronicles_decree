// Display-only transforms over the parsed markdown tree. Stored row text, the
// edit box, copy and the prompt never see them.
import type { ElementNode, Node } from '@comark/vue';
import type { MarkdownStreamEffect } from './markdown-policy';

/** Macro name to display value; a name without a value stays as written. */
export type ViewMacros = Readonly<Record<string, string>>;

const MACRO = /\{\{([^{}\s]+)\}\}/g;
const LITERAL_TAGS = new Set(['pre', 'code']);

const BLOCK_TAGS = new Set(['p', 'li', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'td', 'th']);
/** A sentence ended, closing quotes and marks included. */
const SENTENCE_END = /[.!?\u2026]["'\u201d\u2019)\]]*\s+$/;
const OPENING_MARKS = /^[\s"'\u201c\u2018([]*$/;

/** Whether the next text begins a sentence; follows the prose across nodes. */
interface Prose {
  sentenceStart: boolean;
}

function capitalized(value: string): string {
  return value.charAt(0).toLocaleUpperCase() + value.slice(1);
}

function expandText(text: string, macros: ViewMacros, prose: Prose): string {
  const expanded = text.replace(MACRO, (token, name: string, at: number) => {
    if (!Object.hasOwn(macros, name)) return token;
    const before = text.slice(0, at);
    const starts = OPENING_MARKS.test(before) ? prose.sentenceStart : SENTENCE_END.test(before);
    const value = macros[name] as string;
    return starts ? capitalized(value) : value;
  });
  if (!OPENING_MARKS.test(text)) prose.sentenceStart = SENTENCE_END.test(text);
  return expanded;
}

/** One line of plain text with its macros filled in, as the prose shows them. */
export function expandMacros(text: string, macros: ViewMacros): string {
  return expandText(text, macros, { sentenceStart: true });
}

function expandNode(node: Node, macros: ViewMacros, prose: Prose): Node {
  if (typeof node === 'string') return expandText(node, macros, prose);
  if (!Array.isArray(node) || node[0] === null) return node;
  const [tag, attrs, ...children] = node as ElementNode;
  if (BLOCK_TAGS.has(tag as string) || tag === 'br') prose.sentenceStart = true;
  if (LITERAL_TAGS.has(tag as string)) {
    prose.sentenceStart = false;
    return node;
  }
  return [
    tag,
    attrs,
    ...children.map((child) => expandNode(child as Node, macros, prose)),
  ] as ElementNode;
}

/**
 * Expands macros in prose text only. Working on the tree keeps code literal and
 * keeps a name containing markdown characters from being read as markdown. A
 * value that begins a sentence starts with a capital ("A companion crouches").
 */
export function macroEffect(macros: ViewMacros): MarkdownStreamEffect {
  return {
    name: 'view-macros',
    apply: (nodes) => {
      const prose: Prose = { sentenceStart: true };
      return nodes.map((node) => expandNode(node, macros, prose));
    },
  };
}
