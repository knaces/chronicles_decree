// Chat-wide sync client (Phase 2).
//
// The server sequence (`epoch`/`seq`) orders every current-turn mutation for
// one chat. This module keeps a normalized copy of that view:
// - history is keyed by chatlog id and ordered by position;
// - the current turn is an ordered slot list keyed by a stable slot key;
// - candidate text is updated in wire order and rendered at most once per
//   animation frame.
//
// A gap in either counter is never repaired locally: the caller drops the
// buffer and pulls `GET /chats/{id}/sync` instead.
import { api } from "../api/client";
import { streamChatSyncEvents } from "../api/sse";
import type {
  ChatSyncCheck,
  ChatSyncEvent,
  ChatSyncEventData,
  ChatSyncSnapshot,
  ChatTurn,
  SyncCandidate,
  SyncSlot,
} from "../api/types";
import { logLine } from "./log";

/** The client received an event it cannot apply without a snapshot. */
export class SyncGapError extends Error {
  constructor(
    readonly expected: number,
    readonly received: number,
  ) {
    super(`sync gap: expected ${expected}, received ${received}`);
  }
}

/** One candidate stream skipped (or repeated) a `stream_seq` value. */
export class StreamGapError extends Error {
  constructor(
    readonly candidateId: string,
    readonly expected: number,
    readonly received: number,
  ) {
    super(`stream gap for ${candidateId}: expected ${expected}, received ${received}`);
  }
}

/** A retraction did not match the text the client is holding. */
export class StreamMismatchError extends Error {
  constructor(
    readonly candidateId: string,
    readonly removed: string,
    readonly held: string,
  ) {
    super(`stream mismatch for ${candidateId}`);
  }
}

export interface ChatSyncChange {
  /** Committed history rows changed (snapshot, commit, patch, delete). */
  history: boolean;
  /** The current-turn slot list/anchor/committed ids changed. */
  layout: boolean;
  /** Slots whose candidate text or status changed. */
  slots: Set<string>;
}

type SyncListener = (change: ChatSyncChange) => void;
type SlotListener = () => void;

const EMPTY_CHANGE = (): ChatSyncChange => ({
  history: false,
  layout: false,
  slots: new Set(),
});

function mergeChange(into: ChatSyncChange, add: ChatSyncChange): ChatSyncChange {
  into.history ||= add.history;
  into.layout ||= add.layout;
  for (const key of add.slots) into.slots.add(key);
  return into;
}

function cloneCandidate(candidate: SyncCandidate): SyncCandidate {
  return { ...candidate };
}

function cloneSlot(slot: SyncSlot): SyncSlot {
  return {
    ...slot,
    target_ids: slot.target_ids ? [...slot.target_ids] : undefined,
    candidates: (slot.candidates ?? []).map(cloneCandidate),
  };
}

function selectedCandidate(slot: SyncSlot): SyncCandidate | undefined {
  if (slot.candidates.length === 0) return undefined;
  const index = slot.index >= 0 && slot.index < slot.candidates.length ? slot.index : 0;
  return slot.candidates[index];
}

function slotRole(slot: SyncSlot): ChatTurn["role"] {
  return slot.key === "user" ? "user" : "assistant";
}

function slotOwnerKind(slot: SyncSlot): string {
  if (slot.key === "greeting") return "greeting";
  if (slot.key.startsWith("party")) return "party";
  if (slot.key.startsWith("universe")) return "universe";
  return slot.key === "user" ? "user" : "universe";
}

/** Builds the history row for a committed slot (the snapshot refreshes it). */
function turnFromSlot(slot: SyncSlot): ChatTurn | null {
  if (slot.committed <= 0) return null;
  const candidate = selectedCandidate(slot);
  return {
    id: slot.committed,
    ts: 0,
    role: slotRole(slot),
    member: slot.member,
    text: candidate?.text ?? "",
    summary: candidate?.summary ?? null,
    compressed: false,
    position: slot.position,
    origin: "",
    meta: {
      slot: slot.key,
      owner_kind: slotOwnerKind(slot),
      owner_member: slot.member,
      target_kind: "user",
      reply_to_turn_id: slot.target_id,
      extra: candidate?.reasoning ? { reasoning: candidate.reasoning } : undefined,
    },
  };
}

/** Compares two history rows by display order. */
function compareTurns(a: ChatTurn, b: ChatTurn): number {
  return a.position - b.position || a.id - b.id;
}

export interface ChatSyncStoreOptions {
  /** Frame scheduler for coalesced notifications; tests pass a manual one. */
  scheduleFlush?: (flush: () => void) => void;
}

/**
 * Normalized chat sync dataset. History and the current turn stay separate:
 * a committed current-turn row lives in both maps (history storage + the
 * current slot), and `historyForDisplay` filters it out until the frontier
 * closes.
 */
export class ChatSyncStore {
  chatId: number | null = null;
  epoch = 0;
  seq = 0;
  historyRevision = 0;

  private readonly scheduleFlush: (flush: () => void) => void;
  private historyById = new Map<number, ChatTurn>();
  private historyOrder: number[] = [];
  private slotsByKey = new Map<string, SyncSlot>();
  private slotOrder: string[] = [];
  private streamSeqs = new Map<string, number>();

  private anchorId = 0;
  private parentId = 0;
  private position = 0;
  private locked = false;

  private listeners = new Set<SyncListener>();
  private slotListeners = new Map<string, Set<SlotListener>>();
  private layoutListeners = new Set<() => void>();
  private historyListeners = new Set<() => void>();

  private pending = EMPTY_CHANGE();
  private flushScheduled = false;

  constructor(options: ChatSyncStoreOptions = {}) {
    this.scheduleFlush =
      options.scheduleFlush ??
      ((flush) => {
        if (typeof requestAnimationFrame === "function") requestAnimationFrame(flush);
        else setTimeout(flush, 0);
      });
  }

  /** True once a snapshot for the active chat has been applied. */
  get active(): boolean {
    return this.chatId !== null && this.epoch > 0;
  }

  get anchor(): number {
    return this.anchorId;
  }

  get currentParentId(): number {
    return this.parentId;
  }

  get currentPosition(): number {
    return this.position;
  }

  get currentLocked(): boolean {
    return this.locked;
  }

  hasCurrentTurn(): boolean {
    // A greeting-only chat has no anchor row yet but still owns the panel.
    return this.slotOrder.length > 0;
  }

  /** Starts a new chat view; the next snapshot replaces the dataset. */
  begin(chatId: number): void {
    this.reset();
    this.chatId = chatId;
  }

  /** Drops the active view; components should fall back to the REST store. */
  reset(): void {
    this.chatId = null;
    this.epoch = 0;
    this.seq = 0;
    this.anchorId = 0;
    this.parentId = 0;
    this.position = 0;
    this.locked = false;
    this.historyById = new Map();
    this.historyOrder = [];
    this.slotsByKey = new Map();
    this.slotOrder = [];
    this.streamSeqs = new Map();
    this.pending = EMPTY_CHANGE();
    this.flushScheduled = false;
    this.historyRevision++;
    this.emit({
      history: true,
      layout: true,
      slots: new Set(),
    });
  }

  /** Replaces the whole dataset atomically from a REST/SSE snapshot. */
  applySnapshot(chatId: number, snapshot: ChatSyncSnapshot): void {
    this.chatId = chatId;
    this.epoch = snapshot.epoch;
    this.seq = snapshot.seq;
    this.historyById = new Map();
    this.historyOrder = [];
    for (const turn of [...(snapshot.history ?? [])].sort(compareTurns)) {
      this.historyById.set(turn.id, turn);
      this.historyOrder.push(turn.id);
    }
    this.slotOrder = [];
    this.slotsByKey = new Map();
    this.streamSeqs = new Map();
    this.pending = EMPTY_CHANGE();
    this.flushScheduled = false;
    this.replaceTurn(snapshot.current_turn);
    this.historyRevision++;
    this.emit({
      history: true,
      layout: true,
      slots: new Set(this.slotOrder),
    });
  }

  /**
   * Applies one chat-wide event. Duplicate sequence values are ignored; a
   * future value throws so the caller can pull a fresh snapshot.
   */
  applyEvent(event: ChatSyncEvent): void {
    if (event.name === "sync_snapshot") {
      const snapshot = event.data as unknown as ChatSyncSnapshot;
      if (this.chatId === null) throw new Error("chat sync: no active chat");
      this.applySnapshot(this.chatId, snapshot);
      return;
    }
    if (this.chatId === null) throw new Error("chat sync: no active chat");
    if (event.seq <= this.seq) return;
    if (event.seq !== this.seq + 1) {
      throw new SyncGapError(this.seq + 1, event.seq);
    }
    const change = this.apply(event.name, event.data);
    this.seq = event.seq;
    this.enqueue(change);
  }

  /** Flushes a scheduled notification now (tests and explicit resyncs). */
  flush(): void {
    if (!this.flushScheduled && this.pending.slots.size === 0 &&
      !this.pending.history && !this.pending.layout) {
      return;
    }
    this.flushScheduled = false;
    const change = this.pending;
    this.pending = EMPTY_CHANGE();
    this.emit(change);
  }

  subscribe(cb: SyncListener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  subscribeSlot(key: string, cb: SlotListener): () => void {
    let set = this.slotListeners.get(key);
    if (!set) {
      set = new Set();
      this.slotListeners.set(key, set);
    }
    set.add(cb);
    return () => {
      set?.delete(cb);
      if (set && set.size === 0) this.slotListeners.delete(key);
    };
  }

  subscribeLayout(cb: SlotListener): () => void {
    this.layoutListeners.add(cb);
    return () => this.layoutListeners.delete(cb);
  }

  subscribeHistory(cb: SlotListener): () => void {
    this.historyListeners.add(cb);
    return () => this.historyListeners.delete(cb);
  }

  /** Full committed history (may include the current turn's rows). */
  history(): ChatTurn[] {
    return this.historyOrder.map((id) => this.historyById.get(id)!).filter(Boolean);
  }

  /** History minus ids that belong to the current-turn panel. */
  historyForDisplay(): ChatTurn[] {
    const current = this.committedIds();
    return this.history().filter((turn) => !current.has(turn.id));
  }

  historyTurn(id: number): ChatTurn | undefined {
    return this.historyById.get(id);
  }

  /** Committed row ids currently rendered by the current-turn panel. */
  committedIds(): Set<number> {
    const ids = new Set<number>();
    if (this.anchorId > 0) ids.add(this.anchorId);
    for (const slot of this.slotsByKey.values()) {
      if (slot.committed > 0) ids.add(slot.committed);
    }
    return ids;
  }

  currentSlots(): SyncSlot[] {
    return this.slotOrder
      .map((key) => this.slotsByKey.get(key))
      .filter((slot): slot is SyncSlot => slot !== undefined);
  }

  slot(key: string): SyncSlot | undefined {
    return this.slotsByKey.get(key);
  }

  slotKeys(): string[] {
    return [...this.slotOrder];
  }

  candidate(slotKey: string): SyncCandidate | undefined {
    const slot = this.slotsByKey.get(slotKey);
    return slot ? selectedCandidate(slot) : undefined;
  }

  /** Applies one non-snapshot event and reports what changed. */
  private apply(name: string, data: ChatSyncEventData): ChatSyncChange {
    const change = EMPTY_CHANGE();
    switch (name) {
      case "current_turn_reset":
        change.history = this.replaceTurn({
          anchor_id: data.anchor_id ?? 0,
          parent_id: data.parent_id,
          position: data.position,
          locked: data.locked,
          slots: data.slots ?? [],
        });
        // The display boundary moved even when no row was synthesized.
        this.historyRevision++;
        change.history = true;
        change.layout = true;
        for (const key of this.slotOrder) change.slots.add(key);
        return change;
      case "current_turn_closed":
        // Committed rows already live in `historyById`; closing the frontier
        // stops filtering them out. The client pulls a snapshot to reconcile
        // delete/regenerate paths that removed those rows server-side.
        this.clearTurn();
        this.historyRevision++;
        change.history = true;
        change.layout = true;
        return change;
      case "slot_start":
        change.slots.add(this.startSlot(data));
        change.layout = true;
        return change;
      case "slot_candidate_add":
        change.slots.add(this.addCandidate(data));
        return change;
      case "slot_select":
        change.slots.add(this.selectCandidate(data));
        return change;
      case "stream_delta":
        change.slots.add(this.appendDelta(data));
        return change;
      case "stream_retract":
        change.slots.add(this.retract(data));
        return change;
      case "slot_final":
        change.slots.add(this.finalizeSlot(data));
        change.layout = true;
        return change;
      case "turn_committed":
      case "slot_complete":
        change.slots.add(this.commitSlot(data));
        change.history = true;
        change.layout = true;
        return change;
      case "slot_error":
        change.slots.add(this.errorSlot(data));
        change.layout = true;
        return change;
      case "history_patch":
        change.history = this.patchHistory(data);
        return change;
      case "history_delete":
        change.history = this.deleteHistory(data);
        return change;
      default:
        return change;
    }
  }

  private replaceTurn(turn: ChatSyncSnapshot["current_turn"]): boolean {
    this.anchorId = turn?.anchor_id ?? 0;
    this.parentId = turn?.parent_id ?? 0;
    this.position = turn?.position ?? 0;
    this.locked = turn?.locked ?? false;
    const slots = turn?.slots ?? [];
    let historyChanged = false;
    const seen = new Set<string>();
    this.slotOrder = [];
    this.slotsByKey = new Map();
    for (const raw of slots) {
      const slot = cloneSlot(raw);
      if (!slot.key || seen.has(slot.key)) continue;
      seen.add(slot.key);
      if (slot.index < 0 || slot.index >= slot.candidates.length) slot.index = 0;
      this.slotsByKey.set(slot.key, slot);
      this.slotOrder.push(slot.key);
      historyChanged = this.rememberSlot(slot) || historyChanged;
    }
    // A reset starts a new candidate stream; discard old per-candidate counters.
    this.streamSeqs = new Map();
    return historyChanged;
  }

  private clearTurn(): void {
    this.anchorId = 0;
    this.parentId = 0;
    this.position = 0;
    this.locked = false;
    this.slotOrder = [];
    this.slotsByKey = new Map();
    this.streamSeqs = new Map();
  }

  private startSlot(data: ChatSyncEventData): string {
    const key = data.slot ?? "";
    if (!key) return key;
    let slot = this.slotsByKey.get(key);
    if (!slot) {
      slot = {
        key,
        tmp_id: data.tmp_id,
        member: data.member ?? 0,
        target_id: data.target_id ?? 0,
        target_ids: [],
        candidates: [],
        index: 0,
        committed: 0,
        position: data.position ?? 0,
        pending: true,
      };
      this.slotsByKey.set(key, slot);
      this.slotOrder.push(key);
      if (this.anchorId === 0 && data.anchor_id) this.anchorId = data.anchor_id;
    }
    slot.pending = true;
    slot.error = undefined;
    if (data.tmp_id) slot.tmp_id = data.tmp_id;
    if (data.position) slot.position = data.position;
    return key;
  }

  private addCandidate(data: ChatSyncEventData): string {
    const slot = this.findSlot(data);
    if (!slot) return data.slot ?? "";
    const id = data.candidate_id ?? `${slot.key}:${slot.candidates.length}`;
    const existing = slot.candidates.find((candidate) => candidate.id === id);
    if (existing) {
      // Edits and greeting-draft text changes reuse the candidate id; replace
      // the text instead of appending a duplicate row.
      if (data.text !== undefined) existing.text = data.text;
      if (data.reasoning !== undefined) existing.reasoning = data.reasoning;
      if (data.summary !== undefined) existing.summary = data.summary;
    } else {
      slot.candidates.push({
        id,
        text: data.text ?? "",
        reasoning: data.reasoning,
        summary: data.summary,
      });
    }
    if (data.text !== undefined || data.candidate_id) {
      this.selectCandidate({ ...data, candidate_id: id });
    }
    return slot.key;
  }

  private selectCandidate(data: ChatSyncEventData): string {
    const slot = this.findSlot(data);
    if (!slot) return data.slot ?? "";
    const index = data.candidate_id
      ? slot.candidates.findIndex((candidate) => candidate.id === data.candidate_id)
      : -1;
    if (index >= 0) slot.index = index;
    return slot.key;
  }

  private appendDelta(data: ChatSyncEventData): string {
    const slot = this.findSlot(data);
    if (!slot) return data.slot ?? "";
    const candidate = this.candidateFor(slot, data);
    if (!candidate) return slot.key;
    if (this.acceptStreamSeq(candidate.id, data.stream_seq)) {
      candidate.text += data.text ?? "";
    }
    slot.pending = true;
    return slot.key;
  }

  private retract(data: ChatSyncEventData): string {
    const slot = this.findSlot(data);
    if (!slot) return data.slot ?? "";
    const candidate = this.candidateFor(slot, data);
    if (!candidate) return slot.key;
    const chars = data.chars ?? 0;
    if (chars <= 0) return slot.key;
    if (!this.acceptStreamSeq(candidate.id, data.stream_seq)) return slot.key;
    const runes = Array.from(candidate.text);
    const removed = runes.slice(Math.max(0, runes.length - chars)).join("");
    if (data.text && removed !== data.text) {
      throw new StreamMismatchError(candidate.id, data.text, removed);
    }
    candidate.text = runes.slice(0, Math.max(0, runes.length - chars)).join("");
    if (data.replacement) candidate.text += data.replacement;
    slot.pending = true;
    return slot.key;
  }

  private finalizeSlot(data: ChatSyncEventData): string {
    const slot = this.findSlot(data);
    if (!slot) return data.slot ?? "";
    const candidate = this.candidateFor(slot, data);
    if (!candidate) return slot.key;
    candidate.text = data.text ?? candidate.text;
    if (data.stream_seq !== undefined) this.streamSeqs.set(candidate.id, data.stream_seq);
    slot.pending = false;
    return slot.key;
  }

  private commitSlot(data: ChatSyncEventData): string {
    const slot = this.findSlot(data);
    if (!slot) return data.slot ?? "";
    const committed = data.committed_id ?? Number(data.turn_id ?? 0);
    if (committed > 0) slot.committed = committed;
    if (data.position) slot.position = data.position;
    if (data.text !== undefined) {
      const candidate = this.candidateFor(slot, data);
      if (candidate) candidate.text = data.text;
    }
    slot.pending = false;
    slot.tmp_id = data.tmp_id ?? slot.tmp_id;
    this.rememberSlot(slot);
    return slot.key;
  }

  private errorSlot(data: ChatSyncEventData): string {
    const slot = this.findSlot(data);
    if (!slot) return data.slot ?? "";
    slot.pending = false;
    slot.error = data.error ?? "generation failed";
    return slot.key;
  }

  private findSlot(data: ChatSyncEventData): SyncSlot | undefined {
    if (data.slot) return this.slotsByKey.get(data.slot);
    if (data.tmp_id) {
      for (const slot of this.slotsByKey.values()) {
        if (slot.tmp_id === data.tmp_id) return slot;
      }
    }
    if (data.turn_id) {
      for (const slot of this.slotsByKey.values()) {
        if (slot.tmp_id === data.turn_id) return slot;
      }
    }
    return undefined;
  }

  private candidateFor(slot: SyncSlot, data: ChatSyncEventData): SyncCandidate | undefined {
    if (data.candidate_id) {
      const found = slot.candidates.find((candidate) => candidate.id === data.candidate_id);
      if (found) return found;
    }
    let candidate = selectedCandidate(slot);
    if (!candidate) {
      candidate = { id: data.candidate_id ?? `${slot.key}:0`, text: "" };
      slot.candidates.push(candidate);
      slot.index = slot.candidates.length - 1;
    }
    return candidate;
  }

  /** Applies the per-candidate stream counter. Duplicates are ignored. */
  private acceptStreamSeq(candidateId: string, seq: number | undefined): boolean {
    if (seq === undefined || seq <= 0) return true;
    const last = this.streamSeqs.get(candidateId);
    if (last === undefined) {
      this.streamSeqs.set(candidateId, seq);
      return true;
    }
    if (seq <= last) return false;
    if (seq !== last + 1) throw new StreamGapError(candidateId, last + 1, seq);
    this.streamSeqs.set(candidateId, seq);
    return true;
  }

  private rememberSlot(slot: SyncSlot): boolean {
    const turn = turnFromSlot(slot);
    if (!turn) return false;
    const existing = this.historyById.get(turn.id);
    this.historyById.set(turn.id, turn);
    if (!existing) {
      this.historyOrder.push(turn.id);
      this.historyOrder.sort((a, b) => {
        const first = this.historyById.get(a)!;
        const second = this.historyById.get(b)!;
        return compareTurns(first, second);
      });
      this.historyRevision++;
      return true;
    }
    if (existing.text !== turn.text || existing.position !== turn.position) {
      this.historyRevision++;
      return true;
    }
    return false;
  }

  private patchHistory(data: ChatSyncEventData): boolean {
    const turn = data.turn;
    if (!turn || !turn.id) return false;
    const existing = this.historyById.get(turn.id);
    this.historyById.set(turn.id, turn);
    if (!existing) {
      this.historyOrder.push(turn.id);
    }
    // An edit can change position (reorder); keep the display order stable.
    if (!existing || existing.position !== turn.position) {
      this.historyOrder.sort((a, b) =>
        compareTurns(this.historyById.get(a)!, this.historyById.get(b)!),
      );
    }
    this.historyRevision++;
    return true;
  }

  private deleteHistory(data: ChatSyncEventData): boolean {
    const ids = data.ids ?? (data.id ? [data.id] : []);
    if (ids.length === 0) return false;
    let changed = false;
    for (const id of ids) {
      if (this.historyById.delete(id)) changed = true;
    }
    if (changed) {
      this.historyOrder = this.historyOrder.filter((id) => this.historyById.has(id));
      this.historyRevision++;
    }
    return changed;
  }

  private enqueue(change: ChatSyncChange): void {
    mergeChange(this.pending, change);
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    this.scheduleFlush(() => this.flush());
  }

  private emit(change: ChatSyncChange): void {
    for (const listener of [...this.listeners]) listener(change);
    if (change.layout) {
      for (const listener of [...this.layoutListeners]) listener();
    }
    if (change.history) {
      for (const listener of [...this.historyListeners]) listener();
    }
    for (const key of change.slots) {
      const set = this.slotListeners.get(key);
      if (!set) continue;
      for (const listener of [...set]) listener();
    }
  }
}

export const chatSync = new ChatSyncStore();

let capabilityPromise: Promise<boolean> | undefined;

/** One-shot capability probe; an old server keeps the job-stream fallback. */
export function chatSyncSupported(): Promise<boolean> {
  capabilityPromise ??= api
    .capabilities()
    .then((caps) => (caps["chat_sync"] ?? 0) >= 1)
    .catch(() => false);
  return capabilityPromise;
}

export interface ChatSyncClientOptions {
  /** Mirrors committed history into the REST store for non-panel consumers. */
  onHistory?: (turns: ChatTurn[]) => void;
}

/**
 * Owns the active chat's sync stream. A failed replay, an epoch change, or a
 * slow subscriber all recover through a fresh snapshot; token deltas are never
 * replayed.
 */
export class ChatSyncClient {
  private chatId: number | null = null;
  private controller: AbortController | null = null;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private attempt = 0;
  private refreshSeq = 0;
  private stopped = true;
  private backoff = 500;
  private historyVersion = -1;
  private onHistory?: (turns: ChatTurn[]) => void;

  constructor(private readonly sync: ChatSyncStore = chatSync) {}

  get activeChatId(): number | null {
    return this.chatId;
  }

  start(chatId: number, options: ChatSyncClientOptions = {}): void {
    this.stop();
    this.chatId = chatId;
    this.stopped = false;
    this.attempt++;
    this.refreshSeq++;
    this.backoff = 500;
    this.historyVersion = -1;
    this.onHistory = options.onHistory;
    this.sync.begin(chatId);
    const gen = ++this.generation;
    void this.bootstrap(gen);
  }

  stop(): void {
    this.stopped = true;
    this.generation++;
    this.attempt++;
    this.refreshSeq++;
    this.chatId = null;
    this.controller?.abort();
    this.controller = null;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.sync.reset();
  }

  /** Cheap health probe; a mismatch pulls a snapshot and reopens the stream. */
  async check(): Promise<void> {
    const chatId = this.chatId;
    if (chatId === null || this.stopped) return;
    const gen = this.generation;
    try {
      const check: ChatSyncCheck = await api.chats.syncCheck(
        chatId,
        this.sync.epoch,
        this.sync.seq,
      );
      if (gen !== this.generation || this.stopped) return;
      if (check.healthy && check.epoch === this.sync.epoch) return;
      await this.refresh(gen);
      if (gen !== this.generation || this.stopped) return;
      // The live stream may still be attached to the old cursor/epoch.
      this.controller?.abort();
      this.controller = null;
      void this.connect(gen);
    } catch {
      // The next reconnect retries.
    }
  }

  private async bootstrap(gen: number): Promise<void> {
    if (!(await chatSyncSupported())) {
      if (gen === this.generation) {
        this.stopped = true;
        logLine("info", "sync", "chat_sync unavailable; using the job stream");
      }
      return;
    }
    if (gen !== this.generation || this.stopped) return;
    try {
      await this.refresh(gen);
    } catch (err) {
      logLine("warn", "sync", `snapshot failed: ${String(err)}`, this.chatId ?? undefined);
    }
    if (gen !== this.generation || this.stopped) return;
    void this.connect(gen);
  }

  private async refresh(gen: number): Promise<void> {
    const chatId = this.chatId;
    if (chatId === null) return;
    const request = ++this.refreshSeq;
    const snapshot = await api.chats.sync(chatId);
    if (
      request !== this.refreshSeq ||
      gen !== this.generation ||
      this.stopped ||
      this.chatId !== chatId
    ) {
      return;
    }
    this.sync.applySnapshot(chatId, snapshot);
    this.mirror();
  }

  private mirror(): void {
    if (this.sync.historyRevision === this.historyVersion) return;
    this.historyVersion = this.sync.historyRevision;
    this.onHistory?.(this.sync.historyForDisplay());
  }

  private async connect(gen: number): Promise<void> {
    const chatId = this.chatId;
    if (chatId === null || this.stopped || gen !== this.generation) return;
    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    const attempt = ++this.attempt;
    let gap = false;
    try {
      await streamChatSyncEvents(
        chatId,
        this.sync.seq,
        this.sync.epoch,
        (event) => {
          if (attempt !== this.attempt || gen !== this.generation || this.stopped) return;
          this.sync.applyEvent(event);
          this.mirror();
          this.backoff = 500;
          if (event.name === "current_turn_closed") {
            // A close can be a new prompt (rows persist) or a delete/regenerate
            // (rows were removed). Re-read history instead of guessing.
            void this.repairAfterClose(gen);
          }
        },
        controller.signal,
      );
    } catch (err) {
      if (attempt !== this.attempt || gen !== this.generation || this.stopped) return;
      if (
        err instanceof SyncGapError ||
        err instanceof StreamGapError ||
        err instanceof StreamMismatchError
      ) {
        gap = true;
        logLine("warn", "sync", err.message, chatId);
        try {
          await this.refresh(gen);
        } catch {
          // Fall through to the normal backoff.
        }
      } else if (err instanceof Error && err.name === "AbortError") {
        return;
      } else {
        logLine("warn", "sync", `stream closed: ${String(err)}`, chatId);
      }
    }
    if (attempt !== this.attempt || gen !== this.generation || this.stopped) return;
    if (gap) {
      void this.connect(gen);
      return;
    }
    this.scheduleRetry(gen);
  }

  private async repairAfterClose(gen: number): Promise<void> {
    if (gen !== this.generation || this.stopped) return;
    try {
      await this.refresh(gen);
    } catch {
      return;
    }
    if (gen !== this.generation || this.stopped) return;
    // Reopen from the snapshot cursor so buffered live events cannot regress it.
    this.controller?.abort();
    this.controller = null;
    void this.connect(gen);
  }

  private scheduleRetry(gen: number): void {
    if (gen !== this.generation || this.stopped) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    const delay = this.backoff;
    this.backoff = Math.min(10_000, this.backoff * 2);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      if (gen === this.generation && !this.stopped) void this.connect(gen);
    }, delay);
  }
}

export const chatSyncClient = new ChatSyncClient(chatSync);
