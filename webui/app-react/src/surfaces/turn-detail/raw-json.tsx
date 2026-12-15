// Turn-detail raw JSON + exact request body (ui-remaining-surfaces.md 13 P5.4a
// row 16). Both blocks are collapsed and neither mounts until expanded, and the
// `@mantine/code-highlight` component plus its stylesheet are imported inside
// the lazy module (`chat/stream/code-block.tsx:58-95` is the same pattern), so
// the viewer stays its own chunk and the package never reaches the app entry.
//
// The Request block mirrors the legacy `renderPayload`
// (`webui/app/src/components/chat/turn-detail.ts:352`): a truncated capture
// keeps the size notice only, a capture switched off names the setting, and a
// stored body renders verbatim with the byte count. Read-only: nothing here
// writes, regenerates, or refetches.

import { Suspense, lazy } from "react";
import type { CSSProperties, ReactElement, ReactNode } from "react";
import type { ChatTurn, WirePromptMeta } from "../../chat/data/wire";
import { formatTokens } from "./overview";
import { TurnSection } from "./prompt-section";

const JSON_PRE_STYLE: CSSProperties = {
  margin: 0,
  padding: "var(--ui-space-2)",
  whiteSpace: "pre",
  overflowX: "auto",
  overflowWrap: "normal",
  fontFamily: "var(--ui-font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace)",
  fontSize: "var(--ui-font-hint)",
};

const BLOCK_STYLE: CSSProperties = {
  minWidth: 0,
  maxWidth: "100%",
  overflowX: "auto",
};

const HINT_STYLE: CSSProperties = {
  color: "var(--ui-muted)",
  overflowWrap: "anywhere",
};

type JsonModule = typeof import("@mantine/code-highlight");

let jsonModule: Promise<JsonModule> | null = null;

/** One module-level promise: every expanded block shares the fetched chunk. */
function loadJsonViewer(): Promise<JsonModule> {
  jsonModule ??= Promise.all([
    import("@mantine/code-highlight"),
    import("@mantine/code-highlight/styles.layer.css"),
  ]).then(([module]) => module);
  return jsonModule;
}

interface JsonProps {
  value: unknown;
  /** `row` or `request`; names the block in the DOM hooks. */
  label: string;
}

const LazyJsonViewer = lazy(async () => {
  const { JsonViewer } = await loadJsonViewer();

  function JsonView({ value, label }: JsonProps): ReactElement {
    return (
      <JsonViewer
        value={value}
        defaultExpandDepth={1}
        withBorder
        data-ui-turn-json-viewer={label}
      />
    );
  }

  return { default: JsonView };
});

function jsonText(value: unknown): string {
  return JSON.stringify(value, null, 2) ?? "";
}

/** Lazy JSON block; the plain-text fallback keeps the same body while loading. */
function JsonBlock({ value, label }: JsonProps): ReactElement {
  return (
    <div data-ui-turn-json={label} style={BLOCK_STYLE}>
      <Suspense
        fallback={
          <pre data-ui-turn-json-pending={label} style={JSON_PRE_STYLE}>
            {jsonText(value)}
          </pre>
        }
      >
        <LazyJsonViewer value={value} label={label} />
      </Suspense>
    </div>
  );
}

function Hint({ hook, children }: { hook: string; children: ReactNode }): ReactElement {
  return (
    <div data-ui-turn-notice={hook} style={HINT_STYLE}>
      {children}
    </div>
  );
}

function RequestBlock({ prompt }: { prompt: WirePromptMeta }): ReactElement {
  if (prompt.request_truncated) {
    return (
      <Hint hook="request-truncated">
        The exact request was larger than the 1 MiB storage cap and was not kept.
        {prompt.request_bytes === undefined
          ? ""
          : ` Body size: ${formatTokens(prompt.request_bytes)} bytes.`}
      </Hint>
    );
  }
  if (prompt.request === undefined || prompt.request === null) {
    return (
      <>
        <Hint hook="request-storage-off">
          Exact request storage is off. Enable "store exact request payload" in Settings &gt; Debug
          and regenerate this turn to capture it.
        </Hint>
        <Hint hook="request-preview">
          The Debug window can still preview the current request without persisting it.
        </Hint>
      </>
    );
  }
  return (
    <>
      <Hint hook="request-body">
        Exact provider body
        {prompt.request_bytes === undefined
          ? ""
          : ` - ${formatTokens(prompt.request_bytes)} bytes`}
        . Auth headers are not included.
      </Hint>
      <JsonBlock value={prompt.request} label="request" />
    </>
  );
}

export interface TurnRawJsonProps {
  row: ChatTurn;
}

/** Raw row JSON, plus the exact request block when the row recorded a prompt. */
export function TurnRawJson({ row }: TurnRawJsonProps): ReactElement {
  const prompt = row.meta?.prompt;
  return (
    <>
      <TurnSection id="raw" title="Raw JSON">
        <JsonBlock value={row} label="row" />
      </TurnSection>
      {prompt === undefined ? null : (
        <TurnSection id="request" title="Request">
          <RequestBlock prompt={prompt} />
        </TurnSection>
      )}
    </>
  );
}
