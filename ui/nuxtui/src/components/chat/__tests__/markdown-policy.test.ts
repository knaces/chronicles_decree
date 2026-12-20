import { describe, expect, it } from 'vitest';
import type { ElementNode, Node } from '@comark/vue';
import {
  MARKDOWN_CARET_CLASS,
  markdownEffects,
  markdownParserOptions,
  markdownParserPlugins,
  streamingCaretEffect,
} from '../markdown-policy';

describe('markdown policy', () => {
  it('disables raw HTML parsing by disabling comark default plugins and registers security', () => {
    expect(markdownParserOptions.registerDefaultPlugins).toBe(false);
    expect(markdownParserOptions.headingIds).toBe(false);
    expect(markdownParserOptions.autoClose).toEqual({ htmlTags: false });
    expect(markdownParserPlugins).toHaveLength(1);
    expect(markdownParserPlugins?.[0]?.name).toBe('security');
  });

  it('appends a caret after the last text only while streaming and copies the touched path', () => {
    const nodes: Node[] = [
      ['p', {}, 'first'],
      ['p', {}, 'last ', ['strong', {}, 'word']],
    ];
    const context = { now: 0, state: undefined, backlog: false };

    expect(streamingCaretEffect.apply(nodes, { ...context, streaming: false })).toBe(nodes);
    expect(streamingCaretEffect.apply([], { ...context, streaming: true })).toEqual([]);

    const decorated = streamingCaretEffect.apply(nodes, { ...context, streaming: true });
    expect(decorated).not.toBe(nodes);
    const lastParagraph = decorated[1] as ElementNode;
    const strong = lastParagraph[3] as ElementNode;
    const caret = strong[strong.length - 1] as ElementNode;
    expect(caret[0]).toBe('span');
    expect(caret[1].class).toBe(MARKDOWN_CARET_CLASS);
    expect(caret[1]['aria-hidden']).toBe('true');

    // The original tree is untouched (no mutation of parser output).
    expect(nodes[1]).toHaveLength(4);
    expect((nodes[1] as ElementNode)[3]).toHaveLength(3);
    expect(markdownEffects[0]).toBe(streamingCaretEffect);
  });

  it('falls back to a top-level caret when the last node has no text', () => {
    const nodes: Node[] = [['hr', {}]];
    const decorated = streamingCaretEffect.apply(nodes, {
      now: 0,
      state: undefined,
      backlog: false,
      streaming: true,
    });
    expect(decorated).toHaveLength(2);
    expect(decorated[0]).toBe(nodes[0]);
    expect((decorated[1] as ElementNode)[0]).toBe('span');
  });
});
