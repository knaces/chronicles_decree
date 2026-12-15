// Stream projection types (ui-chat-stream.md 2). `ChatTurn` mirrors the DB row
// wire shape. Source of truth: `storage.ChatTurn`
// (server/src/storage/chatlog.go:34) and `storage.TurnMeta`
// (server/src/storage/turnmeta.go:51); the Lit client carries the same shape
// (webui/app/src/api/types-chat.ts:49). `owner_kind` is a `meta` field, not a
// top-level row field, so the projection reads it through `meta.owner_kind`.

export type Role = "user" | "assistant" | "system";

/** `meta.prompt` subset the stream reads (`storage.PromptMeta`). */
export interface TurnPromptMeta {
  stale?: boolean;
  /** `storage.PromptMeta.TotalTokens`; the history index sums it per turn. */
  total_tokens?: number;
}

/** `meta` subset the stream reads (`storage.TurnMeta`). */
export interface TurnMeta {
  slot?: string;
  /** `continue` marks a row appended by the continue action (`chat/continue.go`). */
  phase?: string;
  owner_kind?: string;
  owner_member?: number;
  system?: boolean;
  edited?: boolean;
  prompt?: TurnPromptMeta;
}

/** One chatlog row: the render source for every turn and message. */
export interface ChatTurn {
  id: number;
  ts: number;
  role: Role;
  member: number | null;
  text: string;
  position: number;
  origin?: string;
  meta?: TurnMeta;
}

export type Stage = "primary" | "party" | "followup";

/** One message's candidates for the current turn. */
export interface StageAnnotation {
  stage: Stage;
  member: number | null;
  candidates: string[];
  index: number;
  pending: boolean;
  /** Raw server slot key (`main`, `main:continue`, `party:2`, ...). */
  slotKey?: string;
  /** Committed row id, so a card resolves its own stage (not its stage kind). */
  committedId?: number;
  /**
   * Text has arrived for this stage during the active attempt; cleared on
   * final/commit/reset. It is the one structural signal that lets `status`
   * report `streaming` while the text itself stays in `StageTextStore`
   * (section 2.1 rule 7, 2.2).
   */
  streaming?: boolean;
}

/** The stream buffer for one turn. */
export interface TailAnnotation {
  stages: StageAnnotation[];
  pending: boolean;
  phase?: "reply" | "party" | "universe_reaction";
}

export interface TailRow {
  /** Always the DB row, never a buffer. */
  row: ChatTurn;
  stage: Stage;
  /** `row.ts === 0`: written before the row was committed. */
  provisional: boolean;
}

export interface TurnItem {
  kind: "turn" | "greeting" | "orphan";
  key: string;
  ordinal: number;
  /** `role=user`, a greeting row, or null for the orphan item. */
  opener: ChatTurn | null;
  tail: TailRow[];
  /** null = sealed. */
  annotation: TailAnnotation | null;
}

/** Positional reservation; carries no row. */
export interface Placeholder {
  stage: Stage;
  member: number | null;
  afterRowId: number;
  reservedPosition: number;
}

export type StreamStatus =
  | "greeting"
  | "idle"
  | "pending"
  | "streaming"
  | "completed"
  | "broken";

export interface StreamProgress {
  steps: number;
  done: number;
}

export interface StreamModel {
  items: TurnItem[];
  placeholders: Placeholder[];
  orphanTail: ChatTurn[];
  status: StreamStatus;
  sealedCount: number;
  progress: StreamProgress;
}

export interface ProjectionInput {
  rows: ChatTurn[];
  annotation: TailAnnotation | null;
  anchorId: number | null;
  placeholders?: Placeholder[];
  structureRev: number;
  /**
   * A text job is queued/running for this chat (`reply-job.ts` phase). The
   * stream ends on a boundary while it is true, so the missing reply is
   * "pending", not "broken".
   */
  generationPending?: boolean;
}
