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

const SPEECH_CLASS = 'chat-speech';
const SPEECH_MARK = /["\u201c\u201d\u201e\u00ab\u00bb\u300c\u300d]/g;
const SPEECH_OPENERS = new Set(['\u201c', '\u201e', '\u00ab', '\u300c']);
/** After these a straight quote closes or measures (6"), it does not open. */
const WORD_END = /[\p{L}\p{N}]$/u;

/** Whether the text is inside quotes; follows a block across its nodes. */
interface Speech {
  open: boolean;
}

function speechSpan(text: string): ElementNode {
  return ['span', { class: SPEECH_CLASS }, text];
}

function markSpeech(text: string, speech: Speech): Node[] {
  const out: Node[] = [];
  let from = 0;
  const flush = (to: number): void => {
    const part = text.slice(from, to);
    if (part) out.push(speech.open ? speechSpan(part) : part);
    from = to;
  };
  for (const match of text.matchAll(SPEECH_MARK)) {
    const at = match.index;
    if (speech.open) {
      // A German quote closes with the mark that opens an English one.
      flush(at + 1);
      speech.open = false;
    } else if (
      SPEECH_OPENERS.has(match[0]) ||
      (match[0] === '"' && !WORD_END.test(text.slice(0, at)))
    ) {
      flush(at);
      speech.open = true;
    }
  }
  flush(text.length);
  return out;
}

function speechNode(node: Node, speech: Speech): Node[] {
  if (typeof node === 'string') return markSpeech(node, speech);
  if (!Array.isArray(node) || node[0] === null) return [node];
  const [tag, attrs, ...children] = node as ElementNode;
  if (LITERAL_TAGS.has(tag as string)) return [node];
  // Quotes left open end with their paragraph.
  const inner = BLOCK_TAGS.has(tag as string) ? { open: false } : speech;
  return [
    [tag, attrs, ...children.flatMap((child) => speechNode(child as Node, inner))] as ElementNode,
  ];
}

/** Marks quoted speech, so it can have its own color (`--chat-speech`). */
export const speechEffect: MarkdownStreamEffect = {
  name: 'view-speech',
  apply: (nodes) => nodes.flatMap((node) => speechNode(node, { open: false })),
};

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
