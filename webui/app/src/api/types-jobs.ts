// Generation jobs and the local composer queue.

export type GenerationState = {
  streaming: boolean;
  buffer: string;
  /** Provider "thinking" streamed alongside the reply. */
  reasoning?: string;
  error: string;
  jobId?: string;
  state?: "idle" | "queued" | "running" | "done" | "error" | "cancelled";
  queuePosition?: number;
  retryAfter?: number;
  networkIssue?: boolean;
};

export type JobKind = "reply" | "regenerate" | "image" | "entity_image";

export interface JobView {
  id: string;
  chat_id: number;
  member: number;
  /** Turn the job regenerated or produced (absent for new replies). */
  turn_id?: number;
  /** Draft slot the job fills, when it is a draft job. */
  draft_key?: string;
  kind: JobKind;
  operation: string;
  state: "queued" | "running" | "done" | "error" | "cancelled";
  phase: string;
  priority: number;
  queue_position?: number;
  prompt_text?: string;
  attempt?: number;
  max_attempts?: number;
  retry_after?: number;
  network_issue?: boolean;
  created_at: number;
  started_at?: number;
  finished_at?: number;
  error?: string;
  /** Stable machine code for `error` (see apperr.Code). */
  code?: string;
}

export type QueueItemState = "pending" | "running" | "done" | "error";

export interface QueueItem {
  id: number;
  text: string;
  state: QueueItemState;
  error?: string;
}
