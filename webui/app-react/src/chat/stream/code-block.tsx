// Lazy code-block bridge (ui-design-spec.md 0.1; ui-foundation.md 311). Both
// `@mantine/code-highlight` and its `styles.layer.css` are imported inside the
// lazy module, so neither the component nor its CSS reaches the app entry
// chunk; the stylesheet self-declares `@layer mantine` like the other Mantine
// packages and needs no new layer name. The adapter is `plainTextAdapter`, so
// no shiki/highlight.js grammar dependency ships; swapping in
// `createShikiAdapter` later replaces this adapter constant only and never
// changes `CodeBlock`'s props.
//
// This component renders under the app's single `MantineProvider`
// (main.ts/AppProviders) like every Mantine surface and owns no provider of
// its own; the adapter provider below is the code-highlight one.
//
// Inline spans (no `language-*` class and no line break) render as Mantine
// `Code`; everything else renders `CodeHighlight`. The Suspense fallback is a
// plain `<pre><code>` with the same text, so a half-streamed block never blanks
// and the surrounding markdown is never unmounted.

import { Suspense, lazy } from "react";
import type { ReactElement, ReactNode } from "react";
import { Code } from "@mantine/core";

export interface CodeBlockProps {
  /** react-markdown's `code` class: `language-<x>` on a fenced block. */
  className?: string;
  children?: ReactNode;
}

const LANGUAGE_CLASS = /(?:^|\s)language-([^\s]+)/;

/** `language-ts` -> `ts`; `undefined` when the renderer supplied no language. */
export function codeLanguage(className: string | undefined): string | undefined {
  if (!className) return undefined;
  const match = LANGUAGE_CLASS.exec(className);
  return match ? match[1] : undefined;
}

/**
 * A fenced or indented block always arrives with either a `language-*` class
 * or an embedded line break; an inline span has neither (CommonMark keeps a
 * code span on one line). A language class wins over line count because only a
 * fence header can produce one, including for an empty body.
 */
export function isBlockCode(
  className: string | undefined,
  text: string,
): boolean {
  return codeLanguage(className) !== undefined || text.includes("\n");
}

function toText(children: ReactNode): string {
  if (typeof children === "string") return children;
  if (typeof children === "number") return String(children);
  if (Array.isArray(children)) return children.map(toText).join("");
  return "";
}

type HighlightModule = typeof import("@mantine/code-highlight");

let highlightModule: Promise<HighlightModule> | null = null;

/** One module-level promise: every block shares the same fetched chunk. */
function loadCodeHighlight(): Promise<HighlightModule> {
  highlightModule ??= Promise.all([
    import("@mantine/code-highlight"),
    import("@mantine/code-highlight/styles.layer.css"),
  ]).then(([module]) => module);
  return highlightModule;
}

interface HighlightProps {
  code: string;
  language?: string;
}

const LazyCodeHighlight = lazy(async () => {
  const { CodeHighlight, CodeHighlightAdapterProvider, plainTextAdapter } =
    await loadCodeHighlight();

  function Highlighted({ code, language }: HighlightProps): ReactElement {
    return (
      <CodeHighlightAdapterProvider adapter={plainTextAdapter}>
        <CodeHighlight
          code={code}
          language={language}
          withCopyButton
          radius="sm"
          data-ui-code-block
        />
      </CodeHighlightAdapterProvider>
    );
  }

  return { default: Highlighted };
});

export function CodeBlock({
  className,
  children,
}: CodeBlockProps): ReactElement {
  const text = toText(children);
  if (!isBlockCode(className, text)) {
    return <Code data-ui-inline-code>{text}</Code>;
  }
  return (
    <Suspense
      fallback={
        <pre data-ui-code-block data-pending="true">
          <code>{text}</code>
        </pre>
      }
    >
      <LazyCodeHighlight code={text} language={codeLanguage(className)} />
    </Suspense>
  );
}
