import { Text, type VNode } from 'vue';
import { MARKDOWN_CARET_CLASS } from './markdown-policy';

/**
 * The source text of a rendered code block, or null while the streaming caret
 * is still in it (the block is not finished, so it stays as it is).
 */
export function codeText(children: unknown): string | null {
  if (typeof children === 'string') return children;
  if (Array.isArray(children)) {
    let out = '';
    for (const child of children) {
      const text = codeText(child);
      if (text === null) return null;
      out += text;
    }
    return out;
  }
  if (!children || typeof children !== 'object') return '';
  const node = children as VNode & { default?: () => unknown };
  if (typeof node.default === 'function') return codeText(node.default());
  if (node.props?.class === MARKDOWN_CARET_CLASS) return null;
  if (node.type === Text) return String(node.children ?? '');
  return codeText(node.children);
}
