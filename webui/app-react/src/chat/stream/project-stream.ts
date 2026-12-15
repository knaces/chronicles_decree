// Stream projection (ui-chat-stream.md 2, 2.1). Pure and total: it reads the
// Query rows plus the current-turn annotation and never decides membership.
// Projection is memoized on `structureRev` (2.2); text mutates in place on the
// retained row references, so a text-only change must not recompute.

import type {
  ChatTurn,
  Placeholder,
  ProjectionInput,
  Stage,
  StageAnnotation,
  StreamModel,
  StreamProgress,
  StreamStatus,
  TailAnnotation,
  TailRow,
  TurnItem,
} from "./types";

/** Loaded sealed turns above which the stream virtualizes (6.3). */
export const SEALED_VIRTUALIZE_THRESHOLD = 60;
/** Pin test: `scrollHeight - scrollTop - clientHeight` at or below this (6.2). */
export const STREAM_PIN_THRESHOLD = 48;
/** Reserved height shared by a placeholder and the row shell that replaces it. */
export const PLACEHOLDER_RESERVED_HEIGHT = 72;

const EMPTY_PLACEHOLDERS: readonly Placeholder[] = [];

type RawItem = Omit<TurnItem, "ordinal" | "annotation">;

function isGreeting(row: ChatTurn): boolean {
  return row.meta?.owner_kind === "greeting";
}

/** A boundary opens a turn: a user row or a greeting opener (M-11, M-19). */
function isBoundary(row: ChatTurn): boolean {
  return row.role === "user" || isGreeting(row);
}

// Greeting rows also carry `meta.system` (server chat/greeting.go:55) but are
// turn openers; every other system row is not a message (4.3).
function isSystemRow(row: ChatTurn): boolean {
  return row.meta?.system === true && !isGreeting(row);
}

function dedupeRows(rows: readonly ChatTurn[]): ChatTurn[] {
  const byId = new Map<number, ChatTurn>();
  for (const row of rows) {
    // Negative ids are optimistic pre-write rows; TR-11 removes them entirely.
    if (row.id < 0) continue;
    const existing = byId.get(row.id);
    // Prefer the committed copy (`ts > 0`); an older copy never wins.
    if (!existing || (row.ts > 0 && existing.ts <= 0)) byId.set(row.id, row);
  }
  return [...byId.values()].sort(
    (a, b) => a.position - b.position || a.id - b.id,
  );
}

/** `main` -> primary, `party:<n>` -> party, `universe:<n>` -> followup. */
function stageFromSlot(slot: string | undefined): Stage | null {
  if (slot === "main") return "primary";
  if (slot?.startsWith("party")) return "party";
  if (slot?.startsWith("universe")) return "followup";
  return null;
}

function buildTail(rows: readonly ChatTurn[]): TailRow[] {
  return rows.map((row, index) => {
    // Missing/unrecognized slot: do not rotate stages by index. Fall back to
    // `primary` for the first tail row and `followup` for the rest.
    const stage = stageFromSlot(row.meta?.slot) ?? (index === 0 ? "primary" : "followup");
    return { row, stage, provisional: row.ts === 0 };
  });
}

function buildItems(messages: readonly ChatTurn[]): {
  items: RawItem[];
  orphanTail: ChatTurn[];
} {
  const turns: RawItem[] = [];
  const orphanTail: ChatTurn[] = [];
  let pending: { kind: "turn" | "greeting"; opener: ChatTurn; rows: ChatTurn[] } | null = null;

  const flush = (): void => {
    if (!pending) return;
    turns.push({
      kind: pending.kind,
      key: `turn:${pending.opener.id}`,
      opener: pending.opener,
      tail: buildTail(pending.rows),
    });
    pending = null;
  };

  for (const row of messages) {
    if (isBoundary(row)) {
      flush();
      pending = {
        kind: isGreeting(row) ? "greeting" : "turn",
        opener: row,
        rows: [],
      };
    } else if (pending) {
      pending.rows.push(row);
    } else {
      orphanTail.push(row);
    }
  }
  flush();

  // Rows before the first boundary collapse into one leading orphan item.
  if (orphanTail.length > 0) {
    turns.unshift({
      kind: "orphan",
      key: "orphan",
      opener: null,
      tail: buildTail(orphanTail),
    });
  }

  return { items: turns, orphanTail };
}

function sortPlaceholders(placeholders: readonly Placeholder[]): Placeholder[] {
  return [...placeholders].sort(
    (a, b) =>
      a.reservedPosition - b.reservedPosition ||
      a.afterRowId - b.afterRowId ||
      (a.stage < b.stage ? -1 : a.stage > b.stage ? 1 : 0) ||
      (a.member ?? -1) - (b.member ?? -1),
  );
}

function selectedText(stage: StageAnnotation): string {
  if (stage.candidates.length === 0) return "";
  const index =
    stage.index >= 0 && stage.index < stage.candidates.length ? stage.index : 0;
  return stage.candidates[index] ?? "";
}

function hasStageText(
  annotation: TailAnnotation,
  liveTail: readonly TailRow[],
): boolean {
  return (
    // A stage that has streamed text carries the mark from its first non-empty
    // delta, so `status` never reads `StageTextStore` (2.1 rule 7, 2.2).
    annotation.stages.some((stage) => stage.streaming === true) ||
    annotation.stages.some((stage) => stage.candidates.some((text) => text !== "")) ||
    liveTail.some((tail) => !tail.provisional && tail.row.text !== "")
  );
}

function computeProgress(
  annotation: TailAnnotation | null,
  liveTail: readonly TailRow[],
): StreamProgress {
  if (!annotation) return { steps: 0, done: 0 };

  const stages: Stage[] = [];
  for (const stage of annotation.stages) {
    if (stages.includes(stage.stage)) continue;
    const stageAnnotations = annotation.stages.filter(
      (candidate) => candidate.stage === stage.stage,
    );
    const hasCandidate = stageAnnotations.some((candidate) =>
      candidate.candidates.some((text) => text !== ""),
    );
    // A stage whose text is still only in `StageTextStore` is a real step: the
    // `streaming` mark names it without the progress reading the text.
    const hasDelta = stageAnnotations.some((candidate) => candidate.streaming === true);
    const hasCommittedRow = liveTail.some(
      (tail) => tail.stage === stage.stage && !tail.provisional,
    );
    if (hasCandidate || hasDelta || hasCommittedRow) stages.push(stage.stage);
  }

  let done = 0;
  for (const stage of stages) {
    const committedRows = liveTail.filter(
      (tail) => tail.stage === stage && !tail.provisional,
    );
    if (committedRows.length === 0) continue;
    const annotations = annotation.stages.filter(
      (candidate) => candidate.stage === stage,
    );
    const selectedCommitted = annotations.every((candidate) => {
      const text = selectedText(candidate);
      return text !== "" && committedRows.some((tail) => tail.row.text === text);
    });
    if (selectedCommitted) done += 1;
  }

  return { steps: stages.length, done: Math.min(done, stages.length) };
}

function computeStatus(args: {
  items: readonly TurnItem[];
  messages: readonly ChatTurn[];
  annotation: TailAnnotation | null;
  placeholders: readonly Placeholder[];
  liveTail: readonly TailRow[];
  generationPending?: boolean;
}): StreamStatus {
  const { items, messages, annotation, placeholders, liveTail } = args;
  // (a) no renderable rows
  if (messages.length === 0) return "idle";
  // (b) the opening scenario greeting alone
  if (
    items.length === 1 &&
    items[0].kind === "greeting" &&
    annotation === null &&
    placeholders.length === 0
  ) {
    return "greeting";
  }
  // (c) reservations, or an active generation with no text yet
  if (placeholders.length > 0) return "pending";
  if (annotation?.pending) {
    // (d) active generation with text, else still (c)
    return hasStageText(annotation, liveTail) ? "streaming" : "pending";
  }
  // (e) an annotation that is no longer pending
  if (annotation) return "completed";
  // (f) the stream ends on a boundary with nothing reserved: a queued/running
  // text job means the reply has not landed yet, not that the tail is broken.
  if (isBoundary(messages[messages.length - 1])) {
    return args.generationPending === true ? "pending" : "broken";
  }
  // (g) everything else is a complete (possibly short) tail
  return "completed";
}

/**
 * DEV-only invariant check. Production is a no-op, so consumers can rely on
 * `projectStream` never throwing. `anchorId` is optional: when omitted, the
 * annotation-ownership check is skipped so the helper can assert any model.
 */
export function assertProjection(
  model: StreamModel,
  anchorId?: number | null,
): void {
  if (!import.meta.env.DEV) return;

  const fail = (message: string): never => {
    throw new Error(`stream projection invariant: ${message}`);
  };

  const ids = new Set<number>();
  const register = (id: number): void => {
    if (ids.has(id)) fail(`duplicate row id ${id}`);
    ids.add(id);
  };

  let annotated = 0;
  for (const item of model.items) {
    if (item.opener) {
      if (item.opener.role !== "user" && !isGreeting(item.opener)) {
        fail(`opener ${item.opener.id} is neither a user row nor a greeting`);
      }
      register(item.opener.id);
    }
    for (const tail of item.tail) {
      if (tail.row.role === "user") fail(`user row ${tail.row.id} inside a tail`);
      register(tail.row.id);
    }
    if (item.annotation !== null) {
      annotated += 1;
      if (
        anchorId !== undefined &&
        (anchorId === null ||
          (item.opener?.id !== anchorId &&
            !item.tail.some((tail) => tail.row.id === anchorId)))
      ) {
        fail("annotation on a turn that does not own the anchor");
      }
    }
  }

  if (annotated > 1) fail("more than one annotated turn");

  const orphan = model.items.find((item) => item.kind === "orphan");
  if (model.orphanTail.length > 0 && !orphan) fail("orphanTail without an orphan item");
  if (orphan && orphan.tail.length !== model.orphanTail.length) {
    fail("orphanTail does not mirror the orphan item");
  }

  for (const placeholder of model.placeholders) {
    if (!ids.has(placeholder.afterRowId)) {
      fail(`placeholder after unknown row ${placeholder.afterRowId}`);
    }
  }
}

/**
 * Opener row id -> `TurnItem.ordinal` for one row set, built from the same
 * `dedupeRows` -> `isSystemRow` -> `buildItems` path `projectStream` uses, so a
 * label never re-derives an order. The orphan item opens no turn and therefore
 * contributes no entry: it has no opener id to name.
 */
export function turnOrdinals(rows: readonly ChatTurn[]): Map<number, number> {
  const messages = dedupeRows(rows).filter((row) => !isSystemRow(row));
  const { items } = buildItems(messages);
  const ordinals = new Map<number, number>();
  items.forEach((item, index) => {
    if (item.opener !== null) ordinals.set(item.opener.id, index);
  });
  return ordinals;
}

export function projectStream(input: ProjectionInput): StreamModel {
  const rows = dedupeRows(input.rows);
  const messages = rows.filter((row) => !isSystemRow(row));
  const placeholders = sortPlaceholders(input.placeholders ?? []);
  const { items, orphanTail } = buildItems(messages);

  // The anchor is the scope's last committed row: the opener for a prompt, the
  // tail row itself for a continuation (`chat/reply.go` beginMainTurn), so the
  // owning turn is the one whose opener or tail holds it.
  const annotatedIndex =
    input.annotation !== null && input.anchorId !== null
      ? items.findIndex(
          (item) =>
            item.opener?.id === input.anchorId ||
            item.tail.some((row) => row.row.id === input.anchorId),
        )
      : -1;

  const finalItems: TurnItem[] = items.map((item, index) => ({
    ...item,
    ordinal: index,
    annotation: index === annotatedIndex ? input.annotation : null,
  }));

  const live = annotatedIndex >= 0 ? finalItems[annotatedIndex] : null;
  const liveAnnotation = live?.annotation ?? null;
  const liveTail = live?.tail ?? [];
  // No attached annotation means every turn is sealed (section 3).
  const sealedCount = live ? annotatedIndex : finalItems.length;

  const status = computeStatus({
    items: finalItems,
    messages,
    annotation: liveAnnotation,
    placeholders,
    liveTail,
    generationPending: input.generationPending,
  });

  const model: StreamModel = {
    items: finalItems,
    placeholders,
    orphanTail,
    status,
    sealedCount,
    progress: computeProgress(liveAnnotation, liveTail),
  };

  assertProjection(model, input.anchorId);
  return model;
}

/**
 * Memoizes the projection across calls. The projection is reused when the
 * structure revision and every input reference are unchanged; mutating
 * `row.text` in place therefore stays visible through the retained rows.
 */
export function createProjectionCache(): (input: ProjectionInput) => StreamModel {
  let cached:
    | {
        rows: readonly ChatTurn[];
        annotation: TailAnnotation | null;
        anchorId: number | null;
        placeholders: readonly Placeholder[];
        structureRev: number;
        generationPending: boolean;
        model: StreamModel;
      }
    | null = null;

  return (input) => {
    const placeholders = input.placeholders ?? EMPTY_PLACEHOLDERS;
    const generationPending = input.generationPending === true;
    if (
      cached &&
      cached.structureRev === input.structureRev &&
      cached.rows === input.rows &&
      cached.annotation === input.annotation &&
      cached.anchorId === input.anchorId &&
      cached.placeholders === placeholders &&
      cached.generationPending === generationPending
    ) {
      return cached.model;
    }
    const model = projectStream(input);
    cached = {
      rows: input.rows,
      annotation: input.annotation,
      anchorId: input.anchorId,
      placeholders,
      structureRev: input.structureRev,
      generationPending,
      model,
    };
    return model;
  };
}
