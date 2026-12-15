// Turn-detail section bodies (ui-remaining-surfaces.md 13 P5.4a row 15). One
// disclosure shell (`TurnSection`) and the five read-only sections the legacy
// turn-detail reader exposed: Original, Compressed, Summary, Thinking, and the
// `renderPrompt` metadata rows. Original is the only section open on mount;
// every other section mounts its body on first expand, so the prompt rows and
// (in `raw-json.tsx`) the JSON chunk cost nothing until asked for.
//
// Collapse state is per mount, per window: this surface persists nothing
// (D-4a-7). Copy parity with `webui/app/src/components/chat/turn-detail.ts:237`
// (the prompt rows) and `:323` (the section bodies); `ChatTurn` has no `edited`
// field, so `prompt.stale` is the only edit signal.

import { useState } from "react";
import type { CSSProperties, ReactElement, ReactNode } from "react";
import { UnstyledButton } from "@mantine/core";
import { IconChevronDown, IconChevronRight } from "@tabler/icons-react";
import type { ChatTurn, WirePromptMeta } from "../../chat/data/wire";
import { formatDuration, formatStamp, formatTokens, tokenSource } from "./overview";

export const NO_COMPRESSED =
  "No compressed version for this turn. The background compressor fills it asynchronously " +
  "(the browser worker or the server compressor, depending on settings).";
export const NO_SUMMARY = "No summary. Summaries come from the extracted <preplan> block.";
export const NO_THINKING = "No thinking recorded for this turn.";
export const NO_PROMPT =
  "No prompt metadata recorded for this turn. It predates metadata storage, or the turn was " +
  "injected rather than generated.";

const SECTION_STYLE: CSSProperties = {
  borderBottom: "1px solid var(--ui-border)",
  minWidth: 0,
};

const TOGGLE_STYLE: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "var(--ui-space-1)",
  padding: "4px 8px",
  color: "var(--ui-text)",
  fontWeight: 600,
};

const BODY_STYLE: CSSProperties = {
  padding: "4px 8px 8px",
  minWidth: 0,
  overflowWrap: "anywhere",
};

const TEXT_STYLE: CSSProperties = {
  whiteSpace: "pre-wrap",
  overflowWrap: "anywhere",
  margin: 0,
};

const HINT_STYLE: CSSProperties = {
  color: "var(--ui-muted)",
  overflowWrap: "anywhere",
};

const ROW_STYLE: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "minmax(120px, max-content) 1fr",
  gap: "var(--ui-space-2)",
  alignItems: "baseline",
  minWidth: 0,
};

const ROW_LABEL_STYLE: CSSProperties = {
  color: "var(--ui-muted)",
  fontSize: "var(--ui-font-hint)",
  textTransform: "uppercase",
  letterSpacing: "0.04em",
};

const ROW_VALUE_STYLE: CSSProperties = {
  color: "var(--ui-text)",
  fontVariantNumeric: "tabular-nums",
  overflowWrap: "anywhere",
};

export interface TurnSectionProps {
  /** Section hook value: `original`, `compressed`, `prompt`, `raw`, ... */
  id: string;
  title: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}

/** One collapsible section; the body mounts only while expanded. */
export function TurnSection({
  id,
  title,
  defaultOpen = false,
  children,
}: TurnSectionProps): ReactElement {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section data-ui-turn-section={id} style={SECTION_STYLE}>
      <UnstyledButton
        data-ui-turn-section-toggle={id}
        aria-expanded={open}
        style={TOGGLE_STYLE}
        onClick={() => setOpen((value) => !value)}
      >
        {open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
        <span data-ui-turn-section-title="true">{title}</span>
      </UnstyledButton>
      {open ? (
        <div data-ui-turn-section-body={id} style={BODY_STYLE}>
          {children}
        </div>
      ) : null}
    </section>
  );
}

/** Plain pre-wrapped body text (no markdown pass: this is the stored value). */
function BodyText({ value, hook }: { value: string; hook: string }): ReactElement {
  return (
    <pre data-ui-turn-text={hook} style={TEXT_STYLE}>
      {value}
    </pre>
  );
}

/** The legacy hint paragraph; every "not stored" reason keeps this shape. */
function Hint({ children, hook }: { children: ReactNode; hook: string }): ReactElement {
  return (
    <div data-ui-turn-hint={hook} style={HINT_STYLE}>
      {children}
    </div>
  );
}

function PromptRow({
  field,
  label,
  value,
  detail,
}: {
  field: string;
  label: string;
  value: string;
  detail?: string;
}): ReactElement {
  return (
    <div data-ui-turn-prompt-field={field} style={ROW_STYLE}>
      <span data-ui-turn-prompt-label="true" style={ROW_LABEL_STYLE}>
        {label}
      </span>
      <span data-ui-turn-prompt-value="true" style={ROW_VALUE_STYLE}>
        {value}
        {detail === undefined ? null : (
          <span data-ui-turn-prompt-detail="true" style={ROW_LABEL_STYLE}>
            {detail}
          </span>
        )}
      </span>
    </div>
  );
}

const PROMPT_ROWS_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--ui-space-1)",
  minWidth: 0,
};

/** The cache read share of every reported cache token, or `-`. */
function cacheRatioText(prompt: WirePromptMeta): string {
  const read = prompt.cache_read_tokens ?? 0;
  const created = prompt.cache_creation_tokens ?? 0;
  const accounted = read + created;
  if (accounted <= 0) return "-";
  return `${Math.round((read / accounted) * 100)}%`;
}

function PromptRows({ row, prompt }: { row: ChatTurn; prompt: WirePromptMeta }): ReactElement {
  const read = prompt.cache_read_tokens ?? 0;
  const created = prompt.cache_creation_tokens ?? 0;
  const cacheText =
    read > 0 || created > 0
      ? `read ${formatTokens(read)} / created ${formatTokens(created)}`
      : "none reported";
  const ratio = cacheRatioText(prompt);
  const jobId = row.meta?.job_id;
  return (
    <div data-ui-turn-prompt-rows="true" style={PROMPT_ROWS_STYLE}>
      <div data-ui-turn-prompt-status={prompt.stale ? "stale" : "current"} style={HINT_STYLE}>
        {prompt.stale ? "stale after edit" : "current context"}
        {" - "}
        {prompt.stale
          ? "the transcript changed after this prompt was sent; the stored request no longer matches the current scene."
          : "the transcript still matches the context this turn was generated from."}
      </div>
      <PromptRow
        field="prompt-tokens"
        label="prompt tokens"
        value={formatTokens(prompt.prompt_tokens)}
      />
      <PromptRow
        field="completion-tokens"
        label="completion tokens"
        value={formatTokens(prompt.completion_tokens)}
        detail={`total ${formatTokens(prompt.total_tokens)}`}
      />
      <PromptRow field="total-tokens" label="total tokens" value={formatTokens(prompt.total_tokens)} />
      <PromptRow field="cache" label="prompt cache" value={cacheText} />
      <PromptRow
        field="cache-ratio"
        label="cache reads"
        value={ratio === "-" ? "-" : `${ratio} of reported cache tokens were reads`}
        detail={ratio === "-" ? "read tokens are billed at the cached rate" : undefined}
      />
      <PromptRow
        field="time-to-generate"
        label="time to generate"
        value={formatDuration(prompt.time_to_generate_ms)}
      />
      <PromptRow
        field="first-token"
        label="first token"
        value={formatDuration(prompt.first_token_ms)}
      />
      <PromptRow field="generated" label="generated" value={formatStamp(prompt.generated_at)} />
      <PromptRow field="finished" label="finished" value={formatStamp(prompt.finished_at)} />
      <PromptRow field="model" label="model" value={prompt.model || "-"} />
      <PromptRow
        field="connection"
        label="connection"
        value={prompt.connection_id ? `#${prompt.connection_id}` : "-"}
      />
      <PromptRow
        field="token-source"
        label="token source"
        value={tokenSource(prompt.source)}
        detail={
          prompt.source === "usage"
            ? "exact accounting from the provider"
            : "local estimate; the provider reported no usage"
        }
      />
      <PromptRow field="job" label="generation job" value={jobId || "-"} />
    </div>
  );
}

export interface TurnSectionsProps {
  row: ChatTurn;
}

/** Original, Compressed, Summary, Thinking, Prompt metadata, in legacy order. */
export function TurnSections({ row }: TurnSectionsProps): ReactElement {
  const reasoning =
    typeof row.meta?.extra?.reasoning === "string" ? row.meta.extra.reasoning.trim() : "";
  const prompt = row.meta?.prompt;
  return (
    <div data-ui-turn-sections="true">
      <TurnSection id="original" title="Original" defaultOpen>
        <BodyText value={row.text} hook="original" />
      </TurnSection>
      <TurnSection id="compressed" title="Compressed">
        {row.compressed && row.compressed_text ? (
          <BodyText value={row.compressed_text} hook="compressed" />
        ) : (
          <Hint hook="compressed">{NO_COMPRESSED}</Hint>
        )}
      </TurnSection>
      <TurnSection id="summary" title="Summary">
        {row.summary ? (
          <BodyText value={row.summary} hook="summary" />
        ) : (
          <Hint hook="summary">{NO_SUMMARY}</Hint>
        )}
      </TurnSection>
      <TurnSection id="thinking" title="Thinking">
        {reasoning === "" ? (
          <Hint hook="thinking">{NO_THINKING}</Hint>
        ) : (
          <BodyText value={reasoning} hook="thinking" />
        )}
      </TurnSection>
      <TurnSection id="prompt" title="Prompt metadata">
        {prompt === undefined ? (
          <Hint hook="prompt">{NO_PROMPT}</Hint>
        ) : (
          <PromptRows row={row} prompt={prompt} />
        )}
      </TurnSection>
    </div>
  );
}
