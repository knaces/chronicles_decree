// Streamed prose (ui-chat-stream.md 4.1, 9 A2.1). The whole stage text is
// re-parsed per `textRev`, so retraction and an incomplete trailing delimiter
// both fall out of a full parse: an unclosed `**` stays literal because
// CommonMark only opens an emphasis it can close, and a fence opens only at
// line start, so a half-typed fence stays text. A fence that did open still
// closes at end of document, so a streamed partial block keeps its code text
// as a block. Code blocks render through the lazy `code-block.tsx` bridge; the
// caret is a separate node after the rendered block, never part of the parsed
// text.

import type { CSSProperties, ReactElement, ReactNode } from "react";
import Markdown from "react-markdown";
import type { Components } from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { CodeBlock } from "./code-block";

export interface MarkdownStreamProps {
  text: string;
  streaming?: boolean;
  caret?: boolean;
}

const REMARK_PLUGINS = [remarkGfm];
const REHYPE_PLUGINS = [rehypeSanitize];

interface CodeProps {
  className?: string;
  children?: ReactNode;
}

/** Adapter: `react-markdown`'s `code` element -> the shared `CodeBlock`. */
function MarkdownCode({ className, children }: CodeProps): ReactElement {
  return <CodeBlock className={className}>{children}</CodeBlock>;
}

/**
 * `react-markdown` wraps a fence in `<pre><code>`. `CodeBlock` owns the block
 * chrome, so the wrapper forwards its children rather than nesting a block
 * element inside `<pre>`; inline spans never pass through here.
 */
function MarkdownPre({ children }: CodeProps): ReactElement {
  return <>{children}</>;
}

const COMPONENTS: Components = { code: MarkdownCode, pre: MarkdownPre };

const BODY_STYLE: CSSProperties = {
  minWidth: 0,
  overflowWrap: "anywhere",
};

const CARET_STYLE: CSSProperties = {
  display: "inline-block",
  width: 2,
  height: "1em",
  background: "var(--ui-accent)",
};

/**
 * Default GitHub sanitize schema: raw HTML is never parsed (no `rehype-raw`)
 * and nothing reaches `dangerouslySetInnerHTML`.
 */
export function MarkdownStream({
  text,
  streaming,
  caret,
}: MarkdownStreamProps): ReactElement {
  return (
    <div
      data-ui-prose
      data-streaming={streaming ? "true" : undefined}
      style={BODY_STYLE}
    >
      <Markdown
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={REHYPE_PLUGINS}
        components={COMPONENTS}
      >
        {text}
      </Markdown>
      {caret ? <span data-stream-caret aria-hidden="true" style={CARET_STYLE} /> : null}
    </div>
  );
}
