// Streamed prose (ui-chat-stream.md 4.1, 9 A2.1). The whole stage text is
// re-parsed per `textRev`, so retraction and an incomplete trailing delimiter
// both fall out of a full parse: an unclosed `**` or fence stays literal
// because CommonMark only opens an emphasis/fence it can close. The caret is a
// separate node after the rendered block, never part of the parsed text.

import type { CSSProperties, ReactElement } from "react";
import Markdown from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";

export interface MarkdownStreamProps {
  text: string;
  streaming?: boolean;
  caret?: boolean;
}

const REMARK_PLUGINS = [remarkGfm];
const REHYPE_PLUGINS = [rehypeSanitize];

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
      <Markdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={REHYPE_PLUGINS}>
        {text}
      </Markdown>
      {caret ? <span data-stream-caret aria-hidden="true" style={CARET_STYLE} /> : null}
    </div>
  );
}
