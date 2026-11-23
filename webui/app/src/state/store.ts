// Reactive store shared by components. A tiny listener set is enough —
// Lit components re-render from properties, no framework needed.
import { api } from "../api/client";
import { displayName } from "../api/naming";
import type {
  Character,
  ChatInfo,
  ChatTurn,
  ConnectionHealth,
  ContextPayload,
  GenerationState,
  ImageView,
  JobView,
  PartyJob,
  PartyMember,
  PartySettings,
  QueueItem,
  DraftGroup,
  DraftState,
} from "../api/types";
import {
  type CompressorConfig,
  type CompressorFallback,
  type CompressorStatus,
  defaultCompressorConfig,
} from "./compressor";
import {
  defaultHistoryConfig,
  loadHistoryConfig,
  type HistoryConfig,
} from "./history";

type Listener = () => void;

function draftsToMap(list: DraftState[]): Record<string, DraftState> {
  return Object.fromEntries(list.map((d) => [d.draft_key, d]));
}

/** Merges turn windows by id, preserving display order. */
export function mergeTurns(existing: ChatTurn[], incoming: ChatTurn[]): ChatTurn[] {
  const byId = new Map<number, ChatTurn>();
  for (const turn of existing) byId.set(turn.id, turn);
  for (const turn of incoming) byId.set(turn.id, turn);
  return [...byId.values()].sort((a, b) => a.position - b.position || a.id - b.id);
}

/** Merges image windows by id, preserving display order. */
export function mergeImages(existing: ImageView[], incoming: ImageView[]): ImageView[] {
  const byId = new Map<number, ImageView>();
  for (const image of existing) byId.set(image.id, image);
  for (const image of incoming) byId.set(image.id, image);
  return [...byId.values()].sort((a, b) => a.position - b.position || a.id - b.id);
}

/**
 * Committed turns to keep visible while a swipe regenerates their group.
 * Falls back to the clicked turn when the group id is missing or the pull
 * window no longer holds the siblings.
 */
export function swipeOriginalsForGroup(
  turns: ChatTurn[],
  groupId: string,
  fallback?: ChatTurn,
): ChatTurn[] {
  if (groupId) {
    const siblings = turns.filter((turn) => (turn.meta?.group_id ?? "") === groupId);
    if (siblings.length > 0) return siblings;
  }
  return fallback ? [fallback] : [];
}

export class Store {
  activeChatId: number | null = null;
  chatInfo: ChatInfo | null = null;
  turns: ChatTurn[] = [];
  images: ImageView[] = [];
  /** True when older turns exist outside the fixed main pull. */
  turnsHasMore = false;
  /** True when older images exist outside the fixed main pull. */
  imagesHasMore = false;
  /** Older turn the main history is currently focused on (jump-to-turn). */
  focusedTurnId: number | null = null;
  historyConfig: HistoryConfig = { ...defaultHistoryConfig };
  /** Active transient draft groups and their messages. */
  groups: DraftGroup[] = [];
  drafts: Record<string, DraftState> = {};
  /**
   * Committed turns captured before a swipe reopens their group, keyed by
   * group id. They render as a read-only "original" until the variant lands.
   */
  swipeOriginals: Record<string, ChatTurn[]> = {};
  generation: GenerationState = { streaming: false, buffer: "", reasoning: "", error: "" };
  /** Active server-side jobs for the current chat (queue rows). */
  activeJobs: JobView[] = [];
  /** Last pulled context window (blocks + budget metadata). */
  context: ContextPayload | null = null;
  queue: QueueItem[] = [];
  status = "idle";
  compressorStatus: CompressorStatus = "off";
  compressorBacklog = 0;
  compressorError = "";
  compressorProgress = 0;
  compressorProgressFile = "";
  compressorConfig: CompressorConfig = { ...defaultCompressorConfig };
  /** Session-only model fallback (D-057); null when the configured model loaded. */
  compressorFallback: CompressorFallback | null = null;

  // Connection/network health (master window monitor).
  serverHealth: "unknown" | "ok" | "down" = "unknown";
  networkOnline: boolean = typeof navigator === "undefined" ? true : navigator.onLine;
  apiHealth: ConnectionHealth | null = null;
  apiHealthChecking = false;
  apiHealthAt = 0;
  lastKeepalive = 0;
  connectionChecks = true;
  /** Set to return text to the prompt bar (e.g. payload preview cancel). */
  promptDraft: string | null = null;

  // Party state.
  characters: Character[] = [];
  partyRoster: PartyMember[] = [];
  partySettings: PartySettings | null = null;
  partyJobs: Record<number, PartyJob> = {};
  partyOrder: number[] = [];
  activePartyMember = 0;

  private listeners = new Set<Listener>();
  /** Guards against out-of-order chat loads (fast switching). */
  private loadSeq = 0;
  // Per-domain request ordering: a slower older refresh must not overwrite a
  // newer snapshot (the activeChatId check alone cannot order same-chat loads).
  private turnsSeq = 0;
  private imagesSeq = 0;
  private draftsSeq = 0;
  private partySeq = 0;
  private contextSeq = 0;
  private historyLoaded = false;
  /** Debounce for context pulls (diagnostic; never hot-looped). */
  private contextTimer?: ReturnType<typeof setTimeout>;
  /** Guards `refreshJobs` against overlapping polls. */
  private jobsLoading = false;

  /**
   * Revision signal: the callback carries no value; read the fields on emit.
   * Unlike value stores (profile/layout/ui/queue/quick replies) it does not
   * fire on subscribe — callers run their first sync explicitly.
   */
  subscribe(cb: Listener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  emit(): void {
    for (const cb of this.listeners) cb();
  }

  private async ensureHistoryConfig(): Promise<void> {
    if (this.historyLoaded) return;
    this.historyConfig = await loadHistoryConfig();
    this.historyLoaded = true;
  }

  setHistoryConfig(cfg: HistoryConfig): void {
    this.historyConfig = cfg;
    this.historyLoaded = true;
    this.emit();
  }

  /** Effective pull settings: chat overrides profile defaults. */
  effectiveHistoryConfig(): HistoryConfig {
    return this.chatInfo?.history ?? this.historyConfig;
  }

  /**
   * Loads one chat and reports whether this call still owns the view. A
   * superseded load (a newer load started) returns false so the navigator does
   * not write lastChat/attach for a chat the user already left.
   */
  async load(chatId: number): Promise<boolean> {
    await this.ensureHistoryConfig();
    const seq = ++this.loadSeq;
    // Invalidate in-flight refreshes for the previous view.
    this.turnsSeq++;
    this.imagesSeq++;
    this.draftsSeq++;
    this.partySeq++;
    this.contextSeq++;
    this.activeChatId = chatId;
    this.context = null;
    const info = await api.chats.get(chatId);
    if (seq !== this.loadSeq) return false;
    const cfg = info.history ?? this.historyConfig;
    const [turns, groups, party, images] = await Promise.all([
      api.chats.turns(chatId, { limit: cfg.main_turns }),
      api.chats.groups(chatId),
      api.chats.party(chatId),
      api.chats.images(chatId, { limit: cfg.main_images }),
    ]);
    if (seq !== this.loadSeq) return false; // superseded by a newer load
    this.turns = turns.turns;
    this.turnsHasMore = turns.has_more;
    this.images = images.images;
    this.imagesHasMore = images.has_more;
    this.focusedTurnId = null;
    this.groups = groups.groups;
    this.drafts = draftsToMap(groups.groups.flatMap((g) => g.drafts));
    this.swipeOriginals = {};
    this.partyRoster = party.party;
    this.partySettings = info.party ?? null;
    this.chatInfo = info;
    this.generation = { streaming: false, buffer: "", reasoning: "", error: "" };
    this.activeJobs = [];
    this.resetPartyJobs();
    if (this.characters.length === 0) {
      try {
        const characters = (await api.characters.list()).characters;
        if (seq !== this.loadSeq) return false;
        this.characters = characters;
      } catch {
        // character library unavailable; roster still renders ids
      }
    }
    this.emit();
    void this.refreshContext();
    void this.refreshJobs();
    return true;
  }

  /** Replaces the cached session metadata (scenario/connection/toggles). */
  setChatInfo(info: ChatInfo): void {
    this.chatInfo = info;
    this.partySettings = info.party ?? this.partySettings;
    this.emit();
    // Settings changes can alter the static prefix; refresh lazily.
    this.scheduleContextRefresh(100);
  }

  setServerHealth(value: "unknown" | "ok" | "down"): void {
    if (this.serverHealth === value) return;
    this.serverHealth = value;
    this.emit();
  }

  setNetworkOnline(value: boolean): void {
    if (this.networkOnline === value) return;
    this.networkOnline = value;
    this.emit();
  }

  setApiHealthState(checking: boolean, health?: ConnectionHealth | null): void {
    this.apiHealthChecking = checking;
    if (health !== undefined) {
      this.apiHealth = health;
      this.apiHealthAt = health ? Date.now() : 0;
    }
    this.emit();
  }

  setLastKeepalive(ts: number): void {
    this.lastKeepalive = ts;
    this.emit();
  }

  setConnectionChecks(enabled: boolean): void {
    if (this.connectionChecks === enabled) return;
    this.connectionChecks = enabled;
    this.emit();
  }

  restorePrompt(text: string): void {
    this.promptDraft = text;
    this.emit();
  }

  clearPromptDraft(): void {
    if (this.promptDraft === null) return;
    this.promptDraft = null;
    this.emit();
  }

  /**
   * Inserts the submitted user prompt locally so it appears immediately while
   * the reply job starts. The next `refreshTurns` replaces it with the
   * server-persisted row.
   */
  addOptimisticTurn(text: string): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    const last = this.turns[this.turns.length - 1];
    const turn: ChatTurn = {
      id: -Date.now(),
      ts: Math.floor(Date.now() / 1000),
      role: "user",
      member: 0,
      text: trimmed,
      compressed: false,
      position: (last?.position ?? 0) + 1000,
      origin: "",
    };
    this.turns = [...this.turns, turn];
    this.emit();
  }

  async refreshTurns(): Promise<void> {
    const chatId = this.activeChatId;
    if (chatId === null) return;
    if (this.focusedTurnId !== null) {
      try {
        await this.focusTurn(this.focusedTurnId);
        this.scheduleContextRefresh();
        return;
      } catch {
        this.focusedTurnId = null;
      }
    }
    const seq = ++this.turnsSeq;
    const res = await api.chats.turns(chatId, { limit: this.effectiveHistoryConfig().main_turns });
    if (seq !== this.turnsSeq || this.activeChatId !== chatId) return;
    this.turns = res.turns;
    this.turnsHasMore = res.has_more;
    this.emit();
    this.scheduleContextRefresh();
  }

  /** Pulls one older window and merges it before the loaded main window. */
  async pullOlder(): Promise<boolean> {
    const chatId = this.activeChatId;
    if (chatId === null || this.turns.length === 0 || !this.turnsHasMore) return false;
    const before = this.turns[0].position;
    const seq = ++this.turnsSeq;
    const res = await api.chats.turns(chatId, {
      before,
      limit: this.effectiveHistoryConfig().older_turns,
    });
    if (seq !== this.turnsSeq || this.activeChatId !== chatId) return false;
    this.turns = mergeTurns(this.turns, res.turns);
    this.turnsHasMore = res.has_more;
    this.emit();
    return res.turns.length > 0;
  }

  /** Loads the window ending at one older turn for jump-to-turn. */
  async focusTurn(turnId: number): Promise<void> {
    const chatId = this.activeChatId;
    if (chatId === null) return;
    const seq = ++this.turnsSeq;
    const res = await api.chats.turns(chatId, {
      focus: turnId,
      limit: this.effectiveHistoryConfig().main_turns,
    });
    if (seq !== this.turnsSeq || this.activeChatId !== chatId) return;
    this.turns = res.turns;
    this.turnsHasMore = res.has_more;
    this.focusedTurnId = turnId;
    this.emit();
  }

  /** Restores the newest fixed pull after a jump. */
  async returnToLatest(): Promise<void> {
    if (this.focusedTurnId === null) return;
    this.focusedTurnId = null;
    const chatId = this.activeChatId;
    if (chatId === null) return;
    const res = await api.chats.turns(chatId, { limit: this.effectiveHistoryConfig().main_turns });
    if (this.activeChatId !== chatId) return;
    this.turns = res.turns;
    this.turnsHasMore = res.has_more;
    this.emit();
  }

  /**
   * Pulls the stitched context window for the meter/inspector. This is a
   * normal Scroll pull, so it can rebuild exactly like the next reply
   * would. Skipped while a reply streams (that pull owns the engine).
   */
  async refreshContext(): Promise<void> {
    const chatId = this.activeChatId;
    if (chatId === null || this.generation.streaming) return;
    // Per-request ordering: a slow pull must not overwrite a newer budget
    // payload (the activeChatId check alone only orders chat switches).
    const seq = ++this.contextSeq;
    try {
      const payload = await api.chats.context(chatId);
      if (seq !== this.contextSeq || this.activeChatId !== chatId) return;
      if (this.generation.streaming) return;
      this.context = payload;
      this.emit();
    } catch {
      // Context is diagnostic; a failed pull never surfaces as an error.
    }
  }

  /** Debounced context refresh (turn mutations and generation completion). */
  scheduleContextRefresh(delay = 250): void {
    if (this.contextTimer) clearTimeout(this.contextTimer);
    this.contextTimer = setTimeout(() => {
      this.contextTimer = undefined;
      void this.refreshContext();
    }, delay);
  }

  async refreshImages(): Promise<void> {
    const chatId = this.activeChatId;
    if (chatId === null) return;
    const seq = ++this.imagesSeq;
    const res = await api.chats.images(chatId, { limit: this.effectiveHistoryConfig().main_images });
    if (seq !== this.imagesSeq || this.activeChatId !== chatId) return;
    this.images = res.images;
    this.imagesHasMore = res.has_more;
    this.emit();
  }

  /** Pulls older image metadata and merges it by id. */
  async pullOlderImages(): Promise<boolean> {
    const chatId = this.activeChatId;
    if (chatId === null || this.images.length === 0 || !this.imagesHasMore) return false;
    const before = this.images[0].position;
    const res = await api.chats.images(chatId, {
      before,
      limit: this.effectiveHistoryConfig().older_images,
    });
    if (this.activeChatId !== chatId) return false;
    this.images = mergeImages(this.images, res.images);
    this.imagesHasMore = res.has_more;
    this.emit();
    return res.images.length > 0;
  }

  /** Bulk resync of transient groups and drafts. */
  async refreshDrafts(): Promise<void> {
    const chatId = this.activeChatId;
    if (chatId === null) return;
    const seq = ++this.draftsSeq;
    const res = await api.chats.groups(chatId);
    if (seq !== this.draftsSeq || this.activeChatId !== chatId) return;
    this.groups = res.groups;
    this.drafts = draftsToMap(res.groups.flatMap((g) => g.drafts));
    // A committed/deleted group drops its captured original.
    this.pruneSwipeOriginals(new Set(res.groups.map((group) => group.group_id)));
    this.emit();
  }

  /** Keeps the committed original visible while its group is swiped. */
  captureSwipeOriginal(groupId: string, turns: ChatTurn[]): void {
    if (!groupId || turns.length === 0) return;
    this.swipeOriginals = {
      ...this.swipeOriginals,
      [groupId]: turns.map((turn) => ({ ...turn })),
    };
    this.emit();
  }

  /** Drops every captured original (the swipe finished or failed). */
  clearSwipeOriginals(): void {
    if (Object.keys(this.swipeOriginals).length === 0) return;
    this.swipeOriginals = {};
    this.emit();
  }

  /** Drops captures whose group is no longer open. Callers emit. */
  pruneSwipeOriginals(groupIds: Set<string>): void {
    const kept = Object.entries(this.swipeOriginals).filter(([groupId]) =>
      groupIds.has(groupId),
    );
    if (kept.length === Object.keys(this.swipeOriginals).length) return;
    this.swipeOriginals = Object.fromEntries(kept);
  }

  /** Replace one draft in the cache after select/edit. */
  setDraft(state: DraftState): void {
    this.drafts = { ...this.drafts, [state.draft_key]: state };
    this.groups = this.groups.map((g) =>
      g.group_id === state.group_id
        ? { ...g, drafts: g.drafts.map((d) => (d.draft_key === state.draft_key ? state : d)) }
        : g,
    );
    this.emit();
  }

  async refreshParty(): Promise<void> {
    const chatId = this.activeChatId;
    if (chatId === null) return;
    const seq = ++this.partySeq;
    const res = await api.chats.party(chatId);
    if (seq !== this.partySeq || this.activeChatId !== chatId) return;
    this.partyRoster = res.party;
    this.emit();
  }

  /** Refreshes the active server-job list without stacking requests. */
  async refreshJobs(): Promise<void> {
    const chatId = this.activeChatId;
    if (chatId === null || this.jobsLoading) return;
    this.jobsLoading = true;
    try {
      const res = await api.chats.jobs(chatId, "active");
      if (this.activeChatId !== chatId) return;
      this.activeJobs = res.jobs;
      this.emit();
    } catch {
      // Keep the last known list; the next poll retries.
    } finally {
      this.jobsLoading = false;
    }
  }

  async refreshCharacters(): Promise<void> {
    try {
      this.characters = (await api.characters.list()).characters;
      this.emit();
    } catch {
      // leave the old list
    }
  }

  async refreshChatSettings(): Promise<void> {
    const chatId = this.activeChatId;
    if (chatId === null) return;
    const info = await api.chats.get(chatId);
    if (this.activeChatId !== chatId) return;
    this.chatInfo = info;
    this.partySettings = info.party ?? null;
    this.emit();
  }

  setPartySettings(settings: PartySettings | null): void {
    this.partySettings = settings;
    this.emit();
  }

  setActivePartyMember(member: number): void {
    this.activePartyMember = member;
    this.emit();
  }

  /** Name for a member id (0 = the user slot, edited or not). */
  memberName(member: number | null | undefined): string {
    if (member === null || member === undefined) return "Universe";
    if (member === 0) {
      const row = this.partyRoster.find((m) => m.id === 0);
      if (row && row.persona > 0) {
        const ch = this.characters.find((c) => c.id === row.persona);
        if (ch) return displayName(ch.name);
      }
      return "You";
    }
    const row = this.partyRoster.find((m) => m.id === member);
    if (!row) return `member ${member}`;
    const ch = this.characters.find((c) => c.id === row.persona);
    return ch ? displayName(ch.name) : `member ${member}`;
  }

  setPartyJob(job: PartyJob): void {
    // Row 0 is the user, never an NPC reaction. A grouped party start has no
    // member id; the UI must not label that stream with the user persona.
    if (!job || job.member <= 0) return;
    this.partyJobs = { ...this.partyJobs, [job.member]: job };
    if (!this.partyOrder.includes(job.member)) {
      this.partyOrder = [...this.partyOrder, job.member];
    }
    this.emit();
  }

  resetPartyJobs(): void {
    this.partyJobs = {};
    this.partyOrder = [];
    this.emit();
  }

  setGeneration(patch: Partial<GenerationState>): void {
    this.generation = { ...this.generation, ...patch };
    this.emit();
  }

  setQueue(queue: QueueItem[]): void {
    this.queue = queue;
    this.emit();
  }

  setCompressor(status: CompressorStatus, backlog: number): void {
    this.compressorStatus = status;
    this.compressorBacklog = backlog;
    if (status !== "unavailable" && status !== "error") this.compressorError = "";
    if (status !== "loading") {
      this.compressorProgress = 0;
      this.compressorProgressFile = "";
    }
    this.emit();
  }

  setCompressorProgress(progress: number, file?: string): void {
    this.compressorProgress = Math.max(0, Math.min(1, progress));
    if (file !== undefined) this.compressorProgressFile = file;
    this.emit();
  }

  setCompressorError(message: string): void {
    this.compressorError = message;
    this.emit();
  }

  setCompressorConfig(cfg: CompressorConfig): void {
    this.compressorConfig = cfg;
    this.emit();
  }

  setCompressorFallback(fallback: CompressorFallback | null): void {
    this.compressorFallback = fallback;
    this.emit();
  }

  /** Clears the active chat view (after deleting the last chat). */
  clearChat(): void {
    this.loadSeq++; // invalidate any in-flight load
    if (this.contextTimer) {
      clearTimeout(this.contextTimer);
      this.contextTimer = undefined;
    }
    this.activeChatId = null;
    this.chatInfo = null;
    this.context = null;
    this.turns = [];
    this.images = [];
    this.turnsHasMore = false;
    this.imagesHasMore = false;
    this.focusedTurnId = null;
    this.groups = [];
    this.drafts = {};
    this.swipeOriginals = {};
    this.generation = { streaming: false, buffer: "", reasoning: "", error: "" };
    this.activeJobs = [];
    this.partyRoster = [];
    this.partySettings = null;
    this.apiHealth = null;
    this.apiHealthChecking = false;
    this.apiHealthAt = 0;
    this.lastKeepalive = 0;
    this.resetPartyJobs();
    this.emit();
  }
}

export const store = new Store();
