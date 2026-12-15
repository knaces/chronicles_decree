// Turn-detail overview (ui-remaining-surfaces.md 13 P5.4a row 14): the one stat
// grid over the fetched row, plus the number/time vocabulary every detail
// section shares. One formatter set means the header, the stat grid, and the
// prompt rows can never disagree about a token count or a stamp.
//
// Pure and read-only: it renders the row it is handed and issues no request.
// `summary` and `compressed` stats exist only when the server set them; their
// fallback copy belongs to the sections (`prompt-section.tsx`), not here.
//
// Member names need the session roster, which this reader never fetches
// (D-4a-4), so the owner label derives from `member` and `meta.owner_kind` only.

import type { ReactElement } from "react";
import type { ChatTurn } from "../../chat/data/wire";

const GRID_STYLE = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))",
  gap: "var(--ui-space-2)",
  padding: "var(--ui-space-2)",
} as const;

const STAT_STYLE = {
  border: "1px solid var(--ui-border)",
  borderRadius: "var(--ui-radius-sm, 4px)",
  padding: "4px 6px",
  minWidth: 0,
} as const;

const LABEL_STYLE = {
  display: "block",
  color: "var(--ui-muted)",
  fontSize: "var(--ui-font-hint)",
  textTransform: "uppercase",
  letterSpacing: "0.04em",
} as const;

const VALUE_STYLE = {
  display: "block",
  color: "var(--ui-text)",
  overflowWrap: "anywhere",
} as const;

const DETAIL_STYLE = {
  display: "block",
  color: "var(--ui-muted)",
  fontSize: "var(--ui-font-hint)",
  overflowWrap: "anywhere",
} as const;

/** `You` / `Member <n>` / `Greeting` / `Universe` / `System`, from the row. */
export function ownerLabel(row: ChatTurn): string {
  if (row.member !== null) return row.member === 0 ? "You" : `Member ${row.member}`;
  const ownerKind = row.meta?.owner_kind;
  if (ownerKind === "greeting") return "Greeting";
  if (ownerKind === "user") return "User";
  if (row.role === "assistant") return "Universe";
  if (row.role === "system") return "System";
  return "User";
}

/** A token/byte count; an absent value reads as zero, like the legacy reader. */
export function formatTokens(value?: number): string {
  return (value ?? 0).toLocaleString();
}

/** Unix seconds -> short local date+time; an absent stamp is empty. */
export function formatTurnTime(ts: number): string {
  if (!ts) return "";
  return new Date(ts * 1000).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Epoch milliseconds -> local date+time; a missing stamp is `-`. */
export function formatStamp(ms?: number): string {
  if (!ms) return "-";
  return new Date(ms).toLocaleString();
}

/** `850 ms`, `1.50 s`, or `-` when the server reported no duration. */
export function formatDuration(ms?: number): string {
  if (ms === undefined || ms < 0) return "-";
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

/** `provider usage` / `tokenizer estimate`, the two legacy token sources. */
export function tokenSource(source: string | undefined): string {
  return source === "usage" ? "provider usage" : "tokenizer estimate";
}

interface StatProps {
  field: string;
  label: string;
  value: string;
  detail?: string;
}

function Stat({ field, label, value, detail }: StatProps): ReactElement {
  return (
    <div data-ui-turn-stat={field} style={STAT_STYLE}>
      <span data-ui-turn-stat-label="true" style={LABEL_STYLE}>
        {label}
      </span>
      <span data-ui-turn-stat-value="true" style={VALUE_STYLE}>
        {value}
      </span>
      {detail === undefined ? null : (
        <span data-ui-turn-stat-detail="true" style={DETAIL_STYLE}>
          {detail}
        </span>
      )}
    </div>
  );
}

export interface TurnOverviewProps {
  row: ChatTurn;
}

export function TurnOverview({ row }: TurnOverviewProps): ReactElement {
  const prompt = row.meta?.prompt;
  const jobId = row.meta?.job_id;
  return (
    <div data-ui-turn-section="overview" data-ui-turn-stats="true" style={GRID_STYLE}>
      <Stat field="id" label="id" value={String(row.id)} />
      <Stat field="role" label="role" value={row.role} />
      <Stat field="origin" label="origin" value={row.origin ?? "-"} />
      <Stat field="owner" label="owner" value={ownerLabel(row)} />
      <Stat field="position" label="position" value={String(row.position)} />
      <Stat field="time" label="time" value={formatTurnTime(row.ts) || "-"} />
      <Stat field="prompt-tokens" label="prompt tokens" value={formatTokens(prompt?.prompt_tokens)} />
      <Stat
        field="completion-tokens"
        label="completion tokens"
        value={formatTokens(prompt?.completion_tokens)}
        detail={`total ${formatTokens(prompt?.total_tokens)}`}
      />
      <Stat field="total-tokens" label="total tokens" value={formatTokens(prompt?.total_tokens)} />
      <Stat field="model" label="model" value={prompt?.model || "-"} />
      <Stat
        field="connection"
        label="connection"
        value={prompt?.connection_id ? `#${prompt.connection_id}` : "-"}
      />
      <Stat field="job" label="generation job" value={jobId || "-"} />
      <Stat
        field="token-source"
        label="token source"
        value={prompt === undefined ? "-" : tokenSource(prompt.source)}
      />
      <Stat
        field="stale"
        label="prompt"
        value={prompt === undefined ? "-" : prompt.stale ? "stale after edit" : "current context"}
      />
      {row.summary === undefined ? null : (
        <Stat field="summary" label="summary" value="present" />
      )}
      {row.compressed ? <Stat field="compressed" label="compressed" value="present" /> : null}
    </div>
  );
}
