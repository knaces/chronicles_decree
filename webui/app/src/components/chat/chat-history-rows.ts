// Pure row builders for the chat history scroller: which turns form the
// reserved tail, how image variants collapse, and the interleaved row list.
// The element owns subscriptions/actions and renders the rows.
import type { ChatTurn, ImageView } from "../../api/types";

export interface ImageGroup {
  root: number;
  position: number;
  variants: ImageView[];
  index: number;
}

export type ChatRow =
  | { kind: "turn"; turn: ChatTurn }
  | { kind: "image"; group: ImageGroup }
  | { kind: "tail"; turns: ChatTurn[]; images: ImageGroup[] };

export interface TailState {
  hasDrafts: boolean;
  streaming: boolean;
  partyBusy: boolean;
}

/** Newest assistant group, reserved for the tail row when nothing is open. */
export function tailTurns(turns: ChatTurn[], state: TailState): ChatTurn[] {
  // Committed turns are never hidden while drafts/pending refresh: when any
  // draft exists the tail returns empty, so those rows stay in history, and
  // last-reply always renders a reserved tail group before drafts/pending.
  if (turns.length === 0) return [];
  if (state.hasDrafts) return [];
  const last = turns[turns.length - 1];
  // A trailing user prompt is the tail only while idle. Once a reply is being
  // generated for it, the prompt belongs to history immediately and the
  // pending generation takes the tail row.
  if (last.role === "user") {
    return state.streaming || state.partyBusy ? [] : [last];
  }
  if (last.role !== "assistant") return [];
  const meta = last.meta;
  // A committed greeting is the tail too (it is the only assistant left after
  // rewinding to the start); last-reply swipes its scenario greetings.
  if (meta?.owner_kind === "greeting" || meta?.source === "injected") return [last];
  if (meta?.system) return [];
  const groupId = meta?.group_id ?? "";
  if (!groupId) return [last];
  const out: ChatTurn[] = [];
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    if (turn.role !== "assistant" || (turn.meta?.group_id ?? "") !== groupId) break;
    out.unshift(turn);
  }
  return out;
}

/** Collapses regenerated variants into one group per original image. */
export function imageGroups(
  images: ImageView[],
  turnIds: Set<number>,
  minPosition: number,
  variantPick: Record<number, number>,
): ImageGroup[] {
  const byRoot = new Map<number, ImageView[]>();
  for (const img of images) {
    if (img.status === "cancelled") continue;
    const anchored =
      img.anchor_turn_id != null ? turnIds.has(img.anchor_turn_id) : img.position >= minPosition;
    if (!anchored) continue;
    const root = img.variant_of || img.id;
    const list = byRoot.get(root) ?? [];
    list.push(img);
    byRoot.set(root, list);
  }
  const groups: ImageGroup[] = [];
  for (const [root, list] of byRoot) {
    list.sort((a, b) => a.id - b.id);
    const picked = variantPick[root];
    let index = picked ? list.findIndex((img) => img.id === picked) : -1;
    if (index < 0) {
      // Default to the newest ready variant, else the newest row.
      index = list.map((img) => img.status === "ready").lastIndexOf(true);
      if (index < 0) index = list.length - 1;
    }
    const origin = list.find((img) => img.id === root) ?? list[0];
    groups.push({ root, position: origin.position, variants: list, index });
  }
  return groups.sort((a, b) => a.position - b.position || a.root - b.root);
}

export interface BuildRowsInput extends TailState {
  turns: ChatTurn[];
  images: ImageView[];
  variantPick: Record<number, number>;
}

export function buildRows(input: BuildRowsInput): ChatRow[] {
  const turns = input.turns;
  const tail = tailTurns(turns, input);
  const tailIds = new Set(tail.map((turn) => turn.id));
  const historyTurns = turns.filter((turn) => !tailIds.has(turn.id));
  const minPosition = turns.length ? turns[0].position : Number.NEGATIVE_INFINITY;
  const turnIds = new Set(turns.map((turn) => turn.id));
  const images = imageGroups(input.images, turnIds, minPosition, input.variantPick);
  // Images anchored to the reserved tail group belong after that reply, not
  // above it, so they render inside the tail block instead of the history
  // merge.
  const isTailImage = (group: ImageGroup) => {
    const origin = group.variants.find((img) => img.id === group.root) ?? group.variants[0];
    return origin.anchor_turn_id != null && tailIds.has(origin.anchor_turn_id);
  };
  const tailImages = images.filter(isTailImage);
  const historyImages = images.filter((group) => !isTailImage(group));
  const rows: ChatRow[] = [];
  let ti = 0;
  let ii = 0;
  while (ti < historyTurns.length || ii < historyImages.length) {
    const turn = historyTurns[ti];
    const image = historyImages[ii];
    if (turn && (!image || turn.position <= image.position)) {
      rows.push({ kind: "turn", turn });
      ti++;
    } else if (image) {
      rows.push({ kind: "image", group: image });
      ii++;
    }
  }
  if (tail.length > 0 || input.hasDrafts || input.streaming || input.partyBusy) {
    rows.push({ kind: "tail", turns: tail, images: tailImages });
  }
  return rows;
}

export function rowKey(row: ChatRow): string {
  if (row.kind === "turn") return `t:${row.turn.id}`;
  if (row.kind === "image") return `i:${row.group.root}`;
  return "tail";
}
