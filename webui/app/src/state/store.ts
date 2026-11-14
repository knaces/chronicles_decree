// Reactive store shared by components. A tiny listener set is enough —
// Lit components re-render from properties, no framework needed.
import { api } from "../api/client";
import type {
  Character,
  ChatInfo,
  ChatTurn,
  ConnectionHealth,
  GenerationState,
  ImageView,
  PartyJob,
  PartyMember,
  PartySettings,
  QueueItem,
  SwipeState,
} from "../api/types";
import {
  type CompressorConfig,
  type CompressorStatus,
  defaultCompressorConfig,
} from "./compressor";

type Listener = () => void;

const emptySwipe = (member = 0): SwipeState => ({
  variants: [],
  index: 0,
  total: 0,
  dirty: false,
  member,
});

/** Indexes the server's per-member swipe list, always providing member 0. */
export function swipesToMap(list: SwipeState[]): Record<number, SwipeState> {
  const out: Record<number, SwipeState> = {};
  for (const state of list) {
    out[state.member ?? 0] = state;
  }
  if (!out[0]) out[0] = emptySwipe(0);
  return out;
}

export class Store {
  activeChatId: number | null = null;
  chatInfo: ChatInfo | null = null;
  turns: ChatTurn[] = [];
  images: ImageView[] = [];
  /** Member 0 swipe state (main/universe reply) — kept as a convenience alias. */
  swipe: SwipeState = emptySwipe();
  /** Per-member swipe states: 0 = main/universe, >0 = party member. */
  swipes: Record<number, SwipeState> = {};
  generation: GenerationState = { streaming: false, buffer: "", error: "" };
  queue: QueueItem[] = [];
  status = "idle";
  lastEventId = 0;
  compressorStatus: CompressorStatus = "off";
  compressorBacklog = 0;
  compressorConfig: CompressorConfig = { ...defaultCompressorConfig };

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

  subscribe(cb: Listener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  emit(): void {
    for (const cb of this.listeners) cb();
  }

  async load(chatId: number): Promise<void> {
    const seq = ++this.loadSeq;
    this.activeChatId = chatId;
    const [turns, swipes, party, info] = await Promise.all([
      api.chats.turns(chatId),
      api.chats.swipes(chatId),
      api.chats.party(chatId),
      api.chats.get(chatId),
    ]);
    if (seq !== this.loadSeq) return; // superseded by a newer load
    this.turns = turns.turns;
    this.images = (await api.chats.images(chatId)).images;
    if (seq !== this.loadSeq) return;
    this.swipes = swipesToMap(swipes.swipes);
    this.swipe = this.swipes[0] ?? emptySwipe();
    this.partyRoster = party.party;
    this.partySettings = info.party ?? null;
    this.chatInfo = info;
    this.generation = { streaming: false, buffer: "", error: "" };
    this.resetPartyJobs();
    if (this.characters.length === 0) {
      try {
        const characters = (await api.characters.list()).characters;
        if (seq !== this.loadSeq) return;
        this.characters = characters;
      } catch {
        // character library unavailable; roster still renders ids
      }
    }
    this.emit();
  }

  /** Replaces the cached session metadata (scenario/connection/toggles). */
  setChatInfo(info: ChatInfo): void {
    this.chatInfo = info;
    this.partySettings = info.party ?? this.partySettings;
    this.emit();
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

  async refreshTurns(): Promise<void> {
    const chatId = this.activeChatId;
    if (chatId === null) return;
    const res = await api.chats.turns(chatId);
    if (this.activeChatId !== chatId) return;
    this.turns = res.turns;
    this.emit();
  }

  async refreshImages(): Promise<void> {
    const chatId = this.activeChatId;
    if (chatId === null) return;
    const res = await api.chats.images(chatId);
    if (this.activeChatId !== chatId) return;
    this.images = res.images;
    this.emit();
  }

  async refreshSwipe(member = 0): Promise<void> {
    const chatId = this.activeChatId;
    if (chatId === null) return;
    const state = await api.chats.swipe(chatId, member);
    if (this.activeChatId !== chatId) return;
    this.swipes = { ...this.swipes, [member]: state };
    if (member === 0) this.swipe = state;
    this.emit();
  }

  /** Bulk resync of every member's durable variant array. */
  async refreshSwipes(): Promise<void> {
    const chatId = this.activeChatId;
    if (chatId === null) return;
    const res = await api.chats.swipes(chatId);
    if (this.activeChatId !== chatId) return;
    this.swipes = swipesToMap(res.swipes);
    this.swipe = this.swipes[0] ?? emptySwipe();
    this.emit();
  }

  async refreshParty(): Promise<void> {
    const chatId = this.activeChatId;
    if (chatId === null) return;
    const res = await api.chats.party(chatId);
    if (this.activeChatId !== chatId) return;
    this.partyRoster = res.party;
    this.emit();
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
        if (ch) return ch.name;
      }
      return "You";
    }
    const row = this.partyRoster.find((m) => m.id === member);
    if (!row) return `member ${member}`;
    const ch = this.characters.find((c) => c.id === row.persona);
    return ch?.name ?? `member ${member}`;
  }

  setPartyJob(job: PartyJob): void {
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
    this.emit();
  }

  setCompressorConfig(cfg: CompressorConfig): void {
    this.compressorConfig = cfg;
    this.emit();
  }

  /** Clears the active chat view (after deleting the last chat). */
  clearChat(): void {
    this.loadSeq++; // invalidate any in-flight load
    this.activeChatId = null;
    this.chatInfo = null;
    this.turns = [];
    this.images = [];
    this.swipe = emptySwipe();
    this.swipes = {};
    this.generation = { streaming: false, buffer: "", error: "" };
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
