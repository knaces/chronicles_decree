// Pure builders for the tail surface: which committed turns, draft carousels,
// and live/pending boxes render, in what order. The element owns subscriptions
// and actions; these functions only read the supplied snapshots.
import type { ChatTurn, DraftGroup, DraftState, PartyJob } from "../../api/types";
import { reasoningOf, turnMetaLabel } from "../../state/turn-meta";

export interface DraftBox {
  draft: DraftState;
  name: string;
  editable: boolean;
  canRegenerate: boolean;
  reasoning: string;
}

export interface PendingBox {
  key: string;
  name: string;
  role: "assistant" | "party";
  text: string;
  state: string;
  reasoning?: string;
  error?: string;
}

export function draftBoxes(
  drafts: Record<string, DraftState>,
  groups: DraftGroup[],
  partyVisible: boolean,
  memberName: (id: number) => string,
): DraftBox[] {
  const groupOrder = new Map(groups.map((group, index) => [group.group_id, index]));
  return Object.values(drafts)
    .filter((draft) => draft.total > 0 && !draft.pending)
    .filter((draft) => partyVisible || draft.owner_kind !== "party")
    .sort((a, b) => {
      const ga = groupOrder.get(a.group_id) ?? 0;
      const gb = groupOrder.get(b.group_id) ?? 0;
      if (ga !== gb) return ga - gb;
      if (a.position !== b.position) return a.position - b.position;
      return a.slot.localeCompare(b.slot);
    })
    .map((draft) => ({
      draft,
      name: draft.kind === "greeting"
        ? "Greeting"
        : draft.owner_kind === "party"
          ? memberName(draft.owner_member ?? 0)
          : "Universe",
      editable: true,
      canRegenerate: draft.can_regenerate,
      reasoning: (draft.reasons?.[draft.index] ?? reasoningOf(draft.meta)).trim(),
    }));
}

export interface PendingBoxInput {
  drafts: Record<string, DraftState>;
  jobs: Record<number, PartyJob>;
  streaming: boolean;
  buffer: string;
  reasoning: string;
  partyVisible: boolean;
  memberName: (id: number) => string;
}

export function pendingBoxes(input: PendingBoxInput): PendingBox[] {
  const out: PendingBox[] = [];
  const drafts = Object.values(input.drafts);
  const hasMain = drafts.some((draft) => draft.kind === "reply");
  if (input.streaming && !hasMain) {
    out.push({
      key: "main",
      name: "Universe",
      role: "assistant",
      text: input.buffer,
      state: "generating",
      reasoning: input.reasoning.trim(),
    });
  } else if (
    !hasMain &&
    input.buffer.trim() !== "" &&
    Object.values(input.jobs).some((job) => job.state !== "done")
  ) {
    // The main draft exists on the server but the draft refresh has not landed
    // yet. Keep its text in place so party boxes render after the universe
    // reply instead of jumping above it.
    out.push({
      key: "main-ready",
      name: "Universe",
      role: "assistant",
      text: input.buffer,
      state: "ready",
    });
  }
  // Pending drafts reserve their ordered slot before a party/universe call
  // starts. Render them as placeholders and borrow the live party job text so
  // streaming never hides behind an empty reserved row.
  const reserved = new Set<number>();
  const placeholders = drafts
    .filter((draft) => draft.pending)
    .sort((a, b) => {
      if (a.position !== b.position) return a.position - b.position;
      return a.slot.localeCompare(b.slot);
    });
  for (const draft of placeholders) {
    if (draft.kind === "party") {
      if (!input.partyVisible) continue;
      const member = draft.owner_member ?? 0;
      if (member <= 0) continue;
      reserved.add(member);
      const job = input.jobs[member];
      out.push({
        key: draft.draft_key,
        name: input.memberName(member),
        role: "party",
        text: job?.text ?? "",
        state: job?.state ?? "queued",
        reasoning: (job?.reasoning ?? "").trim(),
        error: job?.error,
      });
      continue;
    }
    // Universe reactions stream without a member id, so the placeholder shows
    // progress until the finished draft replaces it.
    out.push({
      key: draft.draft_key,
      name: "Universe",
      role: "assistant",
      text: "",
      state: "generating",
    });
  }
  for (const [key, job] of Object.entries(input.jobs)) {
    if (!input.partyVisible) break;
    if (job.state === "done") continue;
    const member = Number(key);
    if (!Number.isFinite(member) || member <= 0) continue;
    if (reserved.has(member)) continue;
    const hasDraft = drafts.some(
      (draft) => draft.kind === "party" && draft.owner_member === member,
    );
    if (hasDraft) continue;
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

/**
 * Committed turns captured before a swipe. They render above the draft
 * carousel until the new variant lands (terminal handlers clear the capture),
 * and stay hidden while the same rows are still in the tail.
 */
export function originalBoxes(
  turns: ChatTurn[],
  groups: DraftGroup[],
  swipeOriginals: Record<string, ChatTurn[]>,
): ChatTurn[] {
  const visible = new Set(turns.map((turn) => turn.id));
  const order = new Map(groups.map((group, index) => [group.group_id, index]));
  return Object.entries(swipeOriginals ?? {})
    .sort(([a], [b]) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
    .flatMap(([, captured]) => captured)
    .filter((turn) => !visible.has(turn.id));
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

export function draftIdentifier(draft: DraftState): string {
  const parts = [draft.slot];
  const label = turnMetaLabel(draft.meta);
  if (label) parts.push(label);
  if (draft.anchor_turn_id) parts.push(`after #${draft.anchor_turn_id}`);
  if (draft.stale) parts.push("stale");
  return parts.join(" · ");
}

export function draftRole(draft: DraftState): string {
  if (draft.kind === "greeting") return "greeting";
  return draft.owner_kind === "party" ? "party" : "assistant";
}
