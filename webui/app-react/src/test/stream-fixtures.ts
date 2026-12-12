// Test-only fixture adapter for the stream projection (ui-chat-stream.md 2,
// 2.2, 9 Phase A1). It stands in for the real overlay until B1 swaps it; no
// production module may import this file.

import type {
  ChatTurn,
  Placeholder,
  StageAnnotation,
  StreamModel,
  TailAnnotation,
  TailRow,
} from "../chat/stream/types";
import { createProjectionCache } from "../chat/stream/project-stream";

const POSITION_STEP = 1000;

/** Builds one valid row; `ts > 0` means committed, `ts = 0` means provisional. */
export function makeTurn(partial: Partial<ChatTurn> & { id: number }): ChatTurn {
  return {
    ts: 1,
    role: "assistant",
    member: null,
    text: "",
    position: partial.id * POSITION_STEP,
    ...partial,
  };
}

/** Alternating user/assistant rows, so each pair forms one turn. */
export function makeRows(count: number): ChatTurn[] {
  return Array.from({ length: count }, (_, index) =>
    makeTurn({
      id: index + 1,
      role: index % 2 === 0 ? "user" : "assistant",
      text: `row ${index + 1}`,
    }),
  );
}

export interface SealedTurns {
  rows: ChatTurn[];
  annotation: TailAnnotation;
  anchorId: number;
}

/**
 * `n` sealed turns (one user/assistant pair each) plus one live user turn with
 * a provisional primary row. The live turn is the annotated one, so exactly `n`
 * turns are sealed.
 */
export function sealedTurns(n: number): SealedTurns {
  const rows: ChatTurn[] = [];
  let id = 1;
  for (let i = 0; i < n; i += 1) {
    rows.push(
      makeTurn({
        id: id++,
        role: "user",
        text: `user ${i + 1}`,
        meta: { owner_kind: "user" },
      }),
    );
    rows.push(
      makeTurn({
        id: id++,
        role: "assistant",
        text: `reply ${i + 1}`,
        meta: { slot: "main" },
      }),
    );
  }
  const anchorId = id++;
  rows.push(
    makeTurn({
      id: anchorId,
      role: "user",
      text: "live prompt",
      meta: { owner_kind: "user" },
    }),
  );
  rows.push(
    makeTurn({
      id: id++,
      role: "assistant",
      ts: 0,
      text: "",
      meta: { slot: "main" },
    }),
  );
  const annotation: TailAnnotation = {
    stages: [
      { stage: "primary", member: null, candidates: [""], index: 0, pending: true },
    ],
    pending: true,
    phase: "reply",
  };
  return { rows, annotation, anchorId };
}

/** The row matrix only: `n` sealed turns plus the live turn. */
export function makeTurnMatrix(n: number): ChatTurn[] {
  return sealedTurns(n).rows;
}

export interface FixtureModelOptions {
  annotation?: TailAnnotation | null;
  anchorId?: number | null;
  placeholders?: Placeholder[];
}

export interface FixtureModel {
  snapshot(): StreamModel;
  bumpStructure(): void;
  appendText(stageKey: string, delta: string): void;
  retractText(stageKey: string, chars: number): void;
  setPlaceholders(placeholders: Placeholder[]): void;
  structureRev(): number;
}

function matchingTail(
  tail: readonly TailRow[],
  stageKey: string,
): TailRow | undefined {
  return tail.find(
    (row) => stageKey === row.stage || stageKey === row.row.meta?.slot,
  );
}

function matchingStage(
  annotation: TailAnnotation,
  stageKey: string,
): StageAnnotation | undefined {
  return annotation.stages.find((stage) => stageKey === stage.stage);
}

function truncate(text: string, chars: number): string {
  return chars <= 0 ? text : text.slice(0, Math.max(0, text.length - chars));
}

/**
 * Mutable fixture model with the two revisions of section 2.2: text changes
 * mutate a retained row in place, structure changes bump `structureRev`.
 */
export function createFixtureModel(
  rows: ChatTurn[],
  options: FixtureModelOptions = {},
): FixtureModel {
  const annotation = options.annotation ?? null;
  const anchorId = options.anchorId ?? null;
  let placeholders = options.placeholders ?? [];
  let rev = 0;
  const cache = createProjectionCache();

  const snapshot = (): StreamModel =>
    cache({ rows, annotation, anchorId, placeholders, structureRev: rev });

  const liveItem = (model: StreamModel) =>
    model.items.find((item) => item.annotation !== null) ?? null;

  const editText = (stageKey: string, edit: (text: string) => string): void => {
    const live = liveItem(snapshot());
    const target = live ? matchingTail(live.tail, stageKey) : undefined;
    if (target) {
      target.row.text = edit(target.row.text);
      return;
    }
    const stage = live?.annotation
      ? matchingStage(live.annotation, stageKey)
      : undefined;
    if (!stage || stage.candidates.length === 0) return;
    const index =
      stage.index >= 0 && stage.index < stage.candidates.length ? stage.index : 0;
    stage.candidates[index] = edit(stage.candidates[index] ?? "");
  };

  return {
    snapshot,
    bumpStructure(): void {
      rev += 1;
    },
    appendText(stageKey: string, delta: string): void {
      editText(stageKey, (text) => text + delta);
    },
    retractText(stageKey: string, chars: number): void {
      editText(stageKey, (text) => truncate(text, chars));
    },
    setPlaceholders(next: Placeholder[]): void {
      placeholders = next;
      // A placeholder change is structural (2.2).
      rev += 1;
    },
    structureRev(): number {
      return rev;
    },
  };
}
