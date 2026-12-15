// Chat overlay: the current turn's annotation for one chat
// (ui-chat-stream.md 2, 7). Memory-only, one per chat, no persist, no fetch.
// Written by the sync stream (`use-chat-sync.ts`) and by the load triggers
// that seed it from `GET /chats/{id}/sync`; read by the stream projection.
//
// Two revisions (2.2): a structural change bumps `structureRev` exactly once;
// `stream_delta`/`stream_retract` touch only that stage's `StageTextStore`
// revision, so the stream root never re-renders for a token. The one exception
// is a stage's first non-empty delta (and the retraction that empties it): it
// sets or clears `streaming` with one bump, which is how `status` reports
// `streaming` without the root subscribing to text (2.1 rule 7). The boundary
// identity slot (`user`/`greeting`) is never a stage: the DB row is the
// render source (M-1).

import { createStore } from "zustand/vanilla";
import type { StoreApi } from "zustand/vanilla";
import { createStageTextStore } from "../stream/stage-text";
import type { StageTextStore } from "../stream/stage-text";
import type { Placeholder, Stage } from "../stream/types";
import type { ChatSyncSnapshot, SyncEventData, SyncSlot } from "../data/wire";

export type OverlayHealth = "unknown" | "live" | "gap" | "offline";

/** One live stage of the current turn, ordered as the server ordered it. */
export interface OverlayStage {
  /** Canonical `meta.slot` key: `main`, `party:<n>`, `universe:<n>`. */
  slotKey: string;
  stage: Stage;
  /** Party member id, null for the universe spine and grouped party. */
  member: number | null;
  candidates: string[];
  index: number;
  pending: boolean;
  /**
   * Text has arrived for this stage during the active attempt (2.1 rule 7).
   * Flips once, on the first non-empty delta, and clears on final/commit/reset.
   */
  streaming: boolean;
  /** Committed row id; 0 means the stage still occupies a placeholder. */
  committedId: number;
  reservedPosition: number;
}

/** A local boundary shown before its row exists (B1-B send path). */
export interface OptimisticBoundary {
  clientId: string;
  text: string;
  position: number;
}

export interface ChatOverlayState {
  anchorId: number | null;
  anchorPosition: number;
  epoch: number;
  seq: number;
  health: OverlayHealth;
  stages: OverlayStage[];
  placeholders: Placeholder[];
  optimistic: OptimisticBoundary | null;
  structureRev: number;
  /** Per-stage text; swapped only when the annotation is rebuilt. */
  stageText: StageTextStore;
}

export interface SnapshotResult {
  /** The snapshot belongs to a new server epoch; the caller invalidates. */
  epochChanged: boolean;
}

export interface ChatOverlayStore {
  getState(): ChatOverlayState;
  subscribe(listener: (state: ChatOverlayState) => void): () => void;
  applySnapshot(snapshot: ChatSyncSnapshot): SnapshotResult;
  applyEvent(name: string, payload: unknown, seq?: number): void;
  markGap(): void;
  markOffline(): void;
  resumeLive(): void;
  selectStage(slotKey: string, candidateIndex: number): void;
  setOptimistic(boundary: OptimisticBoundary | null): void;
  clearOptimistic(): void;
}

const BOUNDARY_KEYS = new Set(["user", "greeting"]);

/** `main:<n>`: a numbered primary family key the server may mint. */
const NUMBERED_MAIN = /^main:\d+$/;

/** The boundary slot is the row itself; it never becomes a stage. */
export function isBoundarySlotKey(slotKey: string): boolean {
  return BOUNDARY_KEYS.has(slotKey);
}

/**
 * `main`/`main:continue`/`main:<n>` -> primary, `party:<n>`/`party:group` ->
 * party, `universe:<n>` -> followup. The raw key stays on the stage: a
 * continuation commits under `main:continue` while its row keeps
 * `meta.slot=main`, so the slot select and the stage text both need the key
 * the server streamed under (`chat/continue.go`, `chat/reply.go`).
 */
export function stageFromSlotKey(slotKey: string): Stage | null {
  if (slotKey === "main" || slotKey === "main:continue" || NUMBERED_MAIN.test(slotKey)) {
    return "primary";
  }
  if (slotKey.startsWith("party:")) return "party";
  if (slotKey.startsWith("universe:")) return "followup";
  return null;
}

function stageMember(slotKey: string, member: number | undefined): number | null {
  if (!slotKey.startsWith("party:") || slotKey === "party:group") return null;
  return member !== undefined && member > 0 ? member : null;
}

function selectedText(candidates: readonly string[], index: number): string {
  if (candidates.length === 0) return "";
  const bounded = index >= 0 && index < candidates.length ? index : 0;
  return candidates[bounded] ?? "";
}

function boundedIndex(index: number, length: number): number {
  if (length === 0) return 0;
  if (index < 0) return 0;
  return index >= length ? length - 1 : index;
}

function stageFromSlot(slot: SyncSlot): OverlayStage | null {
  if (isBoundarySlotKey(slot.key)) return null;
  const stage = stageFromSlotKey(slot.key);
  if (!stage) return null;
  const candidates = slot.candidates ?? [];
  const index = boundedIndex(slot.index ?? 0, candidates.length);
  return {
    slotKey: slot.key,
    stage,
    member: stageMember(slot.key, slot.member),
    candidates: candidates.map((candidate) => candidate.text),
    index,
    pending: slot.pending === true,
    streaming: false,
    committedId: slot.committed ?? 0,
    reservedPosition: slot.position ?? 0,
  };
}

/** Every non-boundary slot of one turn, in server order, plus its text. */
function stagesFromSlots(slots: readonly SyncSlot[]): {
  stages: OverlayStage[];
  text: Record<string, string>;
  ids: Map<string, string[]>;
} {
  const stages: OverlayStage[] = [];
  const text: Record<string, string> = {};
  const ids = new Map<string, string[]>();
  for (const slot of slots) {
    const stage = stageFromSlot(slot);
    if (!stage) continue;
    stages.push(stage);
    text[stage.slotKey] = selectedText(stage.candidates, stage.index);
    ids.set(
      stage.slotKey,
      (slot.candidates ?? []).map((candidate) => candidate.id),
    );
  }
  return { stages, text, ids };
}

function createdStage(data: SyncEventData, pending: boolean): OverlayStage | null {
  const slotKey = data.slot;
  if (!slotKey) return null;
  const stage = stageFromSlotKey(slotKey);
  if (!stage) return null;
  const text = data.text ?? "";
  return {
    slotKey,
    stage,
    member: stageMember(slotKey, data.member),
    candidates: text === "" ? [] : [text],
    index: 0,
    pending,
    streaming: false,
    committedId: 0,
    reservedPosition: data.position ?? 0,
  };
}

/**
 * A stage with no committed row still occupies its reserved position. The
 * projection renders it as a live slot; the height is neutral either way.
 */
function placeholdersFor(stages: readonly OverlayStage[], anchorId: number | null): Placeholder[] {
  if (anchorId === null) return [];
  return stages
    .filter((stage) => stage.committedId === 0)
    .map((stage) => ({
      stage: stage.stage,
      member: stage.member,
      afterRowId: anchorId,
      reservedPosition: stage.reservedPosition,
    }));
}

export function createChatOverlay(): ChatOverlayStore {
  const store: StoreApi<ChatOverlayState> = createStore<ChatOverlayState>()(() => ({
    anchorId: null,
    anchorPosition: 0,
    epoch: 0,
    seq: 0,
    health: "unknown",
    stages: [],
    placeholders: [],
    optimistic: null,
    structureRev: 0,
    stageText: createStageTextStore(),
  }));

  // Candidate ids are not rendered (M-4 shows texts), but `slot_select` names
  // an id, so the id -> index mapping rides beside the state.
  let candidateIds = new Map<string, string[]>();

  const structural = (next: Partial<ChatOverlayState>): void => {
    store.setState((state) => ({ ...next, structureRev: state.structureRev + 1 }));
  };

  const advance = (seq: number | undefined): void => {
    if (typeof seq === "number") store.setState({ seq });
  };

  const patchStage = (slotKey: string, patch: Partial<OverlayStage>): void => {
    structural({
      stages: store
        .getState()
        .stages.map((stage) => (stage.slotKey === slotKey ? { ...stage, ...patch } : stage)),
    });
  };

  const findStage = (slotKey: string): OverlayStage | undefined =>
    store.getState().stages.find((stage) => stage.slotKey === slotKey);

  const applySnapshot = (snapshot: ChatSyncSnapshot): SnapshotResult => {
    const state = store.getState();
    const epochChanged = state.epoch !== 0 && snapshot.epoch !== state.epoch;
    const turn = snapshot.current_turn;
    const anchorId = turn?.anchor_id ? turn.anchor_id : null;
    const { stages, text, ids } = stagesFromSlots(turn?.slots ?? []);
    candidateIds = ids;
    store.setState({
      anchorId,
      anchorPosition: turn?.position ?? 0,
      epoch: snapshot.epoch,
      seq: snapshot.seq,
      health: "live",
      stages,
      placeholders: placeholdersFor(stages, anchorId),
      optimistic: null,
      structureRev: state.structureRev + 1,
      stageText: createStageTextStore(text),
    });
    return { epochChanged };
  };

  const applyReset = (data: SyncEventData, closed: boolean): void => {
    const state = store.getState();
    // `closed` is teardown: the anchor stays and the old scope's text is gone.
    // A reset publishes the scope it opened (anchor + slots), so it adopts both;
    // a continuation anchors on the tail row, which no boundary commit names.
    const anchorId = closed ? state.anchorId : data.anchor_id || state.anchorId;
    const { stages, text, ids } = closed
      ? { stages: [], text: {}, ids: new Map<string, string[]>() }
      : stagesFromSlots(data.slots ?? []);
    candidateIds = ids;
    structural({
      anchorId,
      anchorPosition:
        anchorId === state.anchorId ? state.anchorPosition : data.position ?? 0,
      stages,
      placeholders: placeholdersFor(stages, anchorId),
      optimistic: null,
      stageText: createStageTextStore(text),
    });
  };

  const commitStage = (data: SyncEventData): void => {
    const slotKey = data.slot;
    if (!slotKey) return;
    const state = store.getState();
    if (isBoundarySlotKey(slotKey)) {
      // The boundary row landed: it is the anchor, never a stage.
      structural({
        anchorId: data.committed_id ?? state.anchorId,
        anchorPosition: data.position ?? state.anchorPosition,
        optimistic: null,
      });
      return;
    }
    const existing = state.stages.find((stage) => stage.slotKey === slotKey);
    if (existing && existing.committedId === data.committed_id && !existing.pending) return;
    const stage = existing ?? createdStage(data, false);
    if (!stage) return;
    if (typeof data.text === "string") state.stageText.set(slotKey, data.text);
    const next = (current: OverlayStage): OverlayStage => {
      const text = data.text ?? selectedText(current.candidates, current.index);
      const candidates =
        current.candidates.length === 0
          ? [text]
          : current.candidates.map((value, at) => (at === current.index ? text : value));
      return {
        ...current,
        candidates,
        committedId: data.committed_id ?? current.committedId,
        reservedPosition: data.position ?? current.reservedPosition,
        pending: false,
        // The stage's text is a committed row now, so it is no longer a live
        // `streaming` mark (2.1 rule 7).
        streaming: false,
      };
    };
    const stages = existing
      ? state.stages.map((item) => (item.slotKey === slotKey ? next(item) : item))
      : [...state.stages, next(stage)];
    structural({
      stages,
      placeholders: placeholdersFor(stages, state.anchorId),
      optimistic: null,
    });
  };

  const applyEvent = (name: string, payload: unknown, seq?: number): void => {
    if (name === "sync_snapshot") {
      applySnapshot(payload as ChatSyncSnapshot);
      return;
    }
    const state = store.getState();
    if (typeof seq === "number" && seq <= state.seq) return;
    const data = (payload ?? {}) as SyncEventData;
    const slotKey = data.slot;

    switch (name) {
      case "current_turn_reset":
        applyReset(data, false);
        advance(seq);
        return;
      case "current_turn_closed":
        applyReset(data, true);
        advance(seq);
        return;
      case "slot_start": {
        if (!slotKey) return;
        const existing = findStage(slotKey);
        if (existing) {
          if (!existing.pending) patchStage(slotKey, { pending: true });
        } else {
          const stage = createdStage(data, true);
          if (stage) {
            structural({
              stages: [...state.stages, stage],
              placeholders: placeholdersFor([...state.stages, stage], state.anchorId),
            });
          }
        }
        advance(seq);
        return;
      }
      case "stream_delta": {
        if (!slotKey || typeof data.text !== "string") return;
        const stage = findStage(slotKey);
        if (!stage) return;
        // Text only: no structural bump (2.2). The one mark is this stage's
        // first non-empty delta, so `status` can report `streaming` without the
        // root subscribing to text. A stage whose candidate already carries
        // text is `streaming` through the candidate term, so it never bumps.
        const before = state.stageText.get(slotKey);
        state.stageText.append(slotKey, data.text);
        if (before === "" && !stage.streaming && state.stageText.get(slotKey) !== "") {
          patchStage(slotKey, { streaming: true });
        }
        advance(seq);
        return;
      }
      case "stream_retract": {
        if (!slotKey) return;
        const stage = findStage(slotKey);
        if (!stage) return;
        const chars = data.chars ?? 0;
        if (chars > 0) {
          const points = Array.from(state.stageText.get(slotKey));
          state.stageText.set(
            slotKey,
            points.slice(0, Math.max(0, points.length - chars)).join(""),
          );
        }
        // Only a retraction back to no text is structural: the stage is a
        // reservation again (2.1 rule 7).
        if (stage.streaming && state.stageText.get(slotKey) === "") {
          patchStage(slotKey, { streaming: false });
        }
        advance(seq);
        return;
      }
      case "slot_final": {
        if (!slotKey) return;
        const stage = findStage(slotKey);
        if (!stage) return;
        if (typeof data.text === "string") state.stageText.set(slotKey, data.text);
        const text = data.text ?? selectedText(stage.candidates, stage.index);
        const selected = stage.candidates[stage.index];
        if (
          stage.pending ||
          stage.streaming ||
          (stage.candidates.length > 0 && text !== selected)
        ) {
          const candidates =
            stage.candidates.length === 0
              ? [text]
              : stage.candidates.map((value, at) => (at === stage.index ? text : value));
          patchStage(slotKey, { pending: false, candidates, streaming: false });
        }
        advance(seq);
        return;
      }
      case "slot_error": {
        if (!slotKey) return;
        const stage = findStage(slotKey);
        if (stage?.pending) patchStage(slotKey, { pending: false });
        advance(seq);
        return;
      }
      case "turn_committed":
      case "slot_complete":
        commitStage(data);
        advance(seq);
        return;
      case "slot_candidate_add": {
        if (!slotKey) return;
        const existing = findStage(slotKey);
        const stage = existing ?? createdStage(data, true);
        if (!stage) return;
        const text = data.text ?? "";
        const ids = candidateIds.get(slotKey) ?? [];
        const at = existing && data.candidate_id ? ids.indexOf(data.candidate_id) : -1;
        let candidates: string[];
        let index: number;
        if (!existing) {
          candidates = [text];
          index = 0;
          ids.push(data.candidate_id ?? "");
        } else if (at >= 0) {
          candidates = [...stage.candidates];
          candidates[at] = text;
          index = at;
        } else {
          candidates = [...stage.candidates, text];
          index = candidates.length - 1;
          ids.push(data.candidate_id ?? "");
        }
        candidateIds.set(slotKey, ids);
        state.stageText.set(slotKey, text);
        const update = (item: OverlayStage): OverlayStage =>
          item.slotKey === slotKey ? { ...item, candidates, index } : item;
        structural({
          stages: existing ? state.stages.map(update) : [...state.stages, update(stage)],
        });
        advance(seq);
        return;
      }
      case "slot_remove": {
        if (!slotKey) return;
        const stage = findStage(slotKey);
        if (!stage) {
          advance(seq);
          return;
        }
        // The slot is gone: its stage, its streaming mark, its reservations,
        // and its candidate ids go with it. The anchor row is untouched (its
        // row still exists).
        candidateIds.delete(slotKey);
        const stages = state.stages.filter((item) => item.slotKey !== slotKey);
        structural({ stages, placeholders: placeholdersFor(stages, state.anchorId) });
        advance(seq);
        return;
      }
      case "slot_select": {
        if (!slotKey || !data.candidate_id) return;
        const stage = findStage(slotKey);
        const ids = candidateIds.get(slotKey);
        if (!stage || !ids) return;
        const at = ids.indexOf(data.candidate_id);
        if (at < 0) return;
        // Server selection: replaces a local optimistic index (rollback path).
        state.stageText.set(slotKey, selectedText(stage.candidates, at));
        if (stage.index !== at) patchStage(slotKey, { index: at });
        advance(seq);
        return;
      }
      default:
        // `history_patch`/`history_delete` own Query pages, not the overlay;
        // unknown events are ignored.
        advance(seq);
    }
  };

  return {
    getState: () => store.getState(),
    subscribe: (listener) => store.subscribe((next) => listener(next)),
    applySnapshot,
    applyEvent,
    markGap(): void {
      candidateIds = new Map();
      structural({
        health: "gap",
        stages: [],
        placeholders: [],
        optimistic: null,
        stageText: createStageTextStore(),
      });
    },
    markOffline(): void {
      store.setState({ health: "offline" });
    },
    resumeLive(): void {
      store.setState({ health: "live" });
    },
    selectStage(slotKey, candidateIndex): void {
      const stage = findStage(slotKey);
      if (!stage) return;
      const index = boundedIndex(candidateIndex, stage.candidates.length);
      if (index === stage.index) return;
      store.getState().stageText.set(slotKey, selectedText(stage.candidates, index));
      patchStage(slotKey, { index });
    },
    setOptimistic(boundary): void {
      structural({ optimistic: boundary });
    },
    clearOptimistic(): void {
      if (store.getState().optimistic === null) return;
      structural({ optimistic: null });
    },
  };
}
