// Real-overlay projection input (ui-chat-stream.md 2.1, 9 Phase B1). Pure: it
// maps the Query pages plus the landed overlay (`state/chat-overlay.ts`) onto
// the `ProjectionInput` that `projectStream` consumes, and it never decides
// membership. The boundary identity slot (`user`/`greeting`) is a committed
// row, so it is never an annotation stage (M-1, TR-1); the optimistic boundary
// is a local pre-write view and is never projected (TR-11, F19).
//
// Stage keys follow the server (`turnmanager.go`): `main`, `main:continue`,
// `party:<member>`, `party:group` (grouped live, member null), `universe:<n>`.
// `main:<n>` is accepted as the same primary family so a continuation never
// overwrites the prior primary annotation.

import type { OverlayStage } from "./state/chat-overlay";
import type { ChatOverlayState } from "./state/chat-overlay";
import { stageFromSlotKey } from "./state/chat-overlay";
import type {
  ChatTurn,
  Placeholder,
  ProjectionInput,
  Stage,
  StageAnnotation,
  TailAnnotation,
} from "./stream/types";
import type { TurnWindowPage } from "./data/wire";

/** The boundary identity slot is the row itself, never a stage. */
const BOUNDARY_SLOT_KEYS = new Set(["user", "greeting"]);

const PARTY_MEMBER_SLOT = /^party:(\d+)$/;

export { stageFromSlotKey };

/** Grouped live is `party:group`; an individual party key carries its member id. */
function memberFromSlotKey(slotKey: string): number | null {
  if (slotKey === "party:group") return null;
  const match = PARTY_MEMBER_SLOT.exec(slotKey);
  return match ? Number(match[1]) : null;
}

function stageOf(stage: OverlayStage): Stage | null {
  return stageFromSlotKey(stage.slotKey) ?? stage.stage;
}

function boundedIndex(index: number, length: number): number {
  if (length === 0) return 0;
  if (index < 0) return 0;
  return index >= length ? length - 1 : index;
}

function selectedText(candidates: readonly string[], index: number): string {
  if (candidates.length === 0) return "";
  return candidates[boundedIndex(index, candidates.length)] ?? "";
}

function orderedStages(stages: readonly OverlayStage[]): OverlayStage[] {
  // Stable sort: equal reserved positions keep the server slot order.
  return [...stages].sort((a, b) => a.reservedPosition - b.reservedPosition);
}

/**
 * The progress phase is derivable only from a pending stage: the first pending
 * family names the phase. A turn whose stages are all settled has none.
 */
function derivePhase(stages: readonly StageAnnotation[]): TailAnnotation["phase"] | undefined {
  const pending = stages.find((stage) => stage.pending);
  if (!pending) return undefined;
  if (pending.stage === "primary") return "reply";
  if (pending.stage === "party") return "party";
  return "universe_reaction";
}

/** One turn's annotation from the overlay stages; null when it is sealed. */
export function slotsToAnnotation(stages: readonly OverlayStage[]): TailAnnotation | null {
  const mapped: StageAnnotation[] = [];
  for (const stage of orderedStages(stages)) {
    if (BOUNDARY_SLOT_KEYS.has(stage.slotKey)) continue;
    // A committed stage with no candidate is an identity slot (a continuation
    // anchors on the tail row under its stored key), not a renderable message.
    if (stage.committedId > 0 && stage.candidates.length === 0 && !stage.pending) continue;
    const kind = stageOf(stage);
    if (!kind) continue;
    mapped.push({
      stage: kind,
      member: kind === "party" ? (memberFromSlotKey(stage.slotKey) ?? stage.member) : null,
      candidates: [...stage.candidates],
      index: boundedIndex(stage.index, stage.candidates.length),
      pending: stage.pending,
      // The raw server key: a continuation keeps streaming under
      // `main:continue` while its committed row says `meta.slot=main`.
      slotKey: stage.slotKey,
      committedId: stage.committedId > 0 ? stage.committedId : undefined,
      // Text has arrived: the projection reports `streaming` from this mark
      // alone, without reading the per-token `StageTextStore` (2.1 rule 7).
      streaming: stage.streaming,
    });
  }
  if (mapped.length === 0) return null;
  const phase = derivePhase(mapped);
  const pending = mapped.some((stage) => stage.pending);
  return phase ? { stages: mapped, pending, phase } : { stages: mapped, pending };
}

/**
 * A pending stage with no selected text still occupies its reserved position.
 * `afterRowId` is the last committed tail row before it in slot order (the
 * committed rows of that turn are the stages with a `committedId`), else the
 * anchor row. The projection attaches the placeholder to its turn by row id.
 *
 * A stage that has already streamed text reserves nothing: its live slot
 * renders the text, and only "placeholders without text" report `pending`
 * (2.1 rule 7).
 */
export function placeholdersFromStages(
  stages: readonly OverlayStage[],
  anchorId: number | null,
): Placeholder[] {
  if (anchorId === null) return [];
  const out: Placeholder[] = [];
  let lastCommitted = anchorId;
  for (const stage of orderedStages(stages)) {
    if (BOUNDARY_SLOT_KEYS.has(stage.slotKey)) continue;
    const kind = stageOf(stage);
    if (!kind) continue;
    if (stage.committedId > 0) {
      lastCommitted = stage.committedId;
      continue;
    }
    if (!stage.pending) continue;
    if (stage.streaming) continue;
    if (selectedText(stage.candidates, stage.index) !== "") continue;
    out.push({
      stage: kind,
      member: kind === "party" ? (memberFromSlotKey(stage.slotKey) ?? stage.member) : null,
      afterRowId: lastCommitted,
      reservedPosition: stage.reservedPosition,
    });
  }
  return out;
}

export interface BuildProjectionInputArgs {
  /** Query pages, newest first; the snapshot window may ride as one more page. */
  pages: readonly TurnWindowPage[];
  overlay: ChatOverlayState;
  structureRev?: number;
  /** A queued/running text job for this chat (`reply-job.ts` phase). */
  generationPending?: boolean;
}

/**
 * `pages` + overlay -> `ProjectionInput`. A reservation belongs to its anchor
 * turn, so both the annotation and the placeholders are withheld until the
 * anchor row is loaded: without the opener there is no turn to attach them to
 * (the projection would otherwise reject a placeholder after an unknown row).
 */
export function buildProjectionInput({
  pages,
  overlay,
  structureRev,
  generationPending,
}: BuildProjectionInputArgs): ProjectionInput {
  const rows: ChatTurn[] = [];
  for (const page of pages) {
    for (const row of page.turns) rows.push(row);
  }
  const anchorId = overlay.anchorId;
  const anchorLoaded = anchorId !== null && rows.some((row) => row.id === anchorId);
  return {
    rows,
    annotation: anchorLoaded ? slotsToAnnotation(overlay.stages) : null,
    anchorId,
    placeholders: anchorLoaded ? placeholdersFromStages(overlay.stages, anchorId) : [],
    structureRev: structureRev ?? overlay.structureRev,
    ...(generationPending === undefined ? {} : { generationPending }),
  };
}
