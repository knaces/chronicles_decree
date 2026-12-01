// Pure builders for the tail surface: which committed turns and live/pending
// boxes render, in what order. The element owns subscriptions and actions;
// these functions only read the supplied snapshots.
import type { ChatTurn, PartyJob } from "../../api/types";

export interface PendingBox {
  key: string;
  name: string;
  role: "assistant" | "party";
  text: string;
  state: string;
  reasoning?: string;
  error?: string;
}

export interface PendingBoxInput {
  jobs: Record<number, PartyJob>;
  streaming: boolean;
  buffer: string;
  reasoning: string;
  partyVisible: boolean;
  memberName: (id: number) => string;
}

export function pendingBoxes(input: PendingBoxInput): PendingBox[] {
  const out: PendingBox[] = [];
  if (input.streaming) {
    out.push({
      key: "main",
      name: "Universe",
      role: "assistant",
      text: input.buffer,
      state: "generating",
      reasoning: input.reasoning.trim(),
    });
  }
  for (const [key, job] of Object.entries(input.jobs)) {
    if (!input.partyVisible) break;
    if (job.state === "done") continue;
    const member = Number(key);
    if (!Number.isFinite(member) || member <= 0) continue;
    out.push({
      key: `job:${member}`,
      name: input.memberName(member),
      role: "party",
      text: job.text,
      state: job.state,
      reasoning: (job.reasoning ?? "").trim(),
      error: job.error,
    });
  }
  return out;
}

export function canSwipe(turn: ChatTurn): boolean {
  if (turn.role !== "assistant") return false;
  const meta = turn.meta;
  if (!meta) return true;
  if (meta.system || meta.source === "injected" || meta.owner_kind === "greeting") return false;
  return true;
}

export function greetingTurn(turn: ChatTurn): boolean {
  const meta = turn.meta;
  return meta?.owner_kind === "greeting" || meta?.source === "injected";
}
