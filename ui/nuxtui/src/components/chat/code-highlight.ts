// Syntax highlighting for fenced code blocks. The grammars are a separate chunk
// fetched when a message first shows a labelled block. The result is rendered
// as Vue nodes, so code can never become markup.
import { h, type VNode } from 'vue';

/** Larger blocks stay plain; colouring them would stall a streaming reply. */
export const HIGHLIGHT_MAX_CHARS = 50_000;

interface HastNode {
  type: string;
  value?: string;
  properties?: { className?: unknown };
  children?: HastNode[];
}

interface Highlighter {
  registered(language: string): boolean;
  highlight(language: string, code: string): { children: unknown[] };
}

let loading: Promise<Highlighter> | undefined;

function highlighter(): Promise<Highlighter> {
  loading ??= import('lowlight').then(
    ({ createLowlight, common }) => createLowlight(common) as unknown as Highlighter,
  );
  return loading;
}

function toNodes(nodes: HastNode[]): (VNode | string)[] {
  return nodes.map((node) => {
    if (node.type !== 'element') return node.value ?? '';
    const className = node.properties?.className;
    return h(
      'span',
      { class: Array.isArray(className) ? className.join(' ') : undefined },
      toNodes(node.children ?? []),
    );
  });
}

/** Coloured nodes for the code, or null to leave it as plain text. */
export async function highlightCode(
  code: string,
  language: string,
): Promise<(VNode | string)[] | null> {
  if (!language || code.length > HIGHLIGHT_MAX_CHARS) return null;
  try {
    const low = await highlighter();
    const name = language.toLowerCase();
    if (!low.registered(name)) return null;
    return toNodes(low.highlight(name, code).children as HastNode[]);
  } catch {
    // A grammar chunk that fails to load leaves the code readable.
    loading = undefined;
    return null;
  }
}
