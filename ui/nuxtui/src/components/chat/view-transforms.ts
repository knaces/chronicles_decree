// Display-only transforms over the parsed markdown tree. Stored row text, the
// edit box, copy and the prompt never see them.
import type { ElementNode, Node } from '@comark/vue';
import type { MarkdownStreamEffect } from './markdown-policy';

/** Macro name to display value; a name without a value stays as written. */
export type ViewMacros = Readonly<Record<string, string>>;

const MACRO = /\{\{([^{}\s]+)\}\}/g;
const LITERAL_TAGS = new Set(['pre', 'code']);

function expandText(text: string, macros: ViewMacros): string {
  return text.replace(MACRO, (token, name: string) =>
    Object.hasOwn(macros, name) ? (macros[name] as string) : token,
  );
}

function expandNode(node: Node, macros: ViewMacros): Node {
  if (typeof node === 'string') return expandText(node, macros);
  if (!Array.isArray(node) || node[0] === null || LITERAL_TAGS.has(node[0] as string)) return node;
  const [tag, attrs, ...children] = node as ElementNode;
  return [tag, attrs, ...children.map((child) => expandNode(child as Node, macros))] as ElementNode;
}

/**
 * Expands macros in prose text only. Working on the tree keeps code literal and
 * keeps a name containing markdown characters from being read as markdown.
 */
export function macroEffect(macros: ViewMacros): MarkdownStreamEffect {
  return {
    name: 'view-macros',
    apply: (nodes) => nodes.map((node) => expandNode(node, macros)),
  };
}
