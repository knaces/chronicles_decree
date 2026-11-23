// Owns the generation queue plus the live/reattached reply streams.
//
// Both the initial POST and a later attach to a running job share one set
// of stream handlers, so party/main reply behavior cannot drift between
// the two paths.
import { GenerationQueue } from "./queue";
import { attachJob, streamReply, streamParty, type ReplyHandlers } from "../api/sse";
import { store } from "./store";
import { sync } from "./sync";
import { commitIfDirty } from "./drafts";
import { api } from "../api/client";
import { ApiError } from "../api/client";
import { parseDBCommand, parseImageCommand, parsePartyCommand, resolveRollCommand } from "./commands";
import { notifyConnectionNeeded, type ConnectionNeed } from "./connections";
import { pokeCompressor as pokeCompressorHook } from "./generation";
import type { QueueItem } from "../api/types";
import { errorMessage } from "../api/errors";
import { toast } from "./toast";

export class ReplyRuntime {
  private readonly queue: GenerationQueue;
  private attachedJobId: string | null = null;

  constructor() {
    this.queue = new GenerationQueue((text) => this.runReply(text));
  }

  subscribeQueue(cb: (items: QueueItem[]) => void): () => void {
    return this.queue.subscribe(cb);
  }

  enqueue(text: string): void {
    // Dice resolve here so the queued prompt (and its de-dupe key) is the
    // final text; a roll is never re-rolled later.
    const rolled = resolveRollCommand(text);
    if (rolled !== text) {
      this.queue.enqueue(rolled);
      return;
    }
    // Belt-and-braces: no send path may commit an image command as a chat
    // message (for example the pre-send payload preview's confirm path).
    if (parseImageCommand(text)) {
      this.submitDetached(text, "image");
      return;
    }
    if (parsePartyCommand(text)) {
      this.startPartyDetached();
      return;
    }
    // /db is a metadata command, never a chat prompt.
    if (parseDBCommand(text)) {
      this.submitDetached(text);
      return;
    }
    this.queue.enqueue(text);
  }

  /** Fire-and-forget submit that still surfaces failures (B-46). */
  private submitDetached(text: string, need: ConnectionNeed = "chat"): void {
    this.submit(text).catch((err) => {
      if (err instanceof ApiError && err.code === "not_configured") {
        notifyConnectionNeeded(err.code, need);
        return;
      }
      toast(errorMessage(err), "error");
    });
  }

  /** Fire-and-forget party generation with the same failure surface. */
  private startPartyDetached(member = 0): void {
    this.startParty(member).catch((err) => {
      if (err instanceof ApiError && err.code === "not_configured") {
        notifyConnectionNeeded(err.code);
        return;
      }
      toast(errorMessage(err), "error");
    });
  }

  /** Queues a prompt, or starts an image job for `/image ...`. */
  async submit(text: string): Promise<void> {
    const chatId = store.activeChatId;
    const trimmed = text.trim();
    if (!chatId || !trimmed) return;
    const rolled = resolveRollCommand(trimmed);
    if (rolled !== trimmed) {
      this.queue.enqueue(rolled);
      return;
    }
    const command = parseImageCommand(trimmed);
    if (command) {
      if (command.mode === "raw") {
        await api.chats.startImage(chatId, { mode: "raw", prompt: command.prompt });
      } else {
        await api.chats.startImage(chatId, {
          focus: command.focus,
          focus_text: command.focusText,
        });
      }
      await store.refreshImages();
      return;
    }
    if (parsePartyCommand(trimmed)) {
      await this.startParty();
      return;
    }
    const db = parseDBCommand(trimmed);
    if (db) {
      try {
        const result = await api.chats.dbCommand(chatId, db.command);
        if (result.action === "get") {
          toast(`turn ${result.turn_id}: ${result.value || "(empty)"}`, "info", 6000);
        } else {
          toast(`updated turn ${result.turn_id}`, "success");
        }
      } catch (err) {
        toast(errorMessage(err), "error", 6000);
      }
      return;
    }
    this.queue.enqueue(text);
  }

  /** Out-of-turn party reactions (no new user prompt or main reply). A
   * member id generates that member alone, bypassing triggers. */
  async startParty(member = 0): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) return;
    beginGeneration(chatId);
    try {
      await streamParty(chatId, this.handlers(chatId), undefined, member);
    } catch (err) {
      const message = errorMessage(err);
      if (err instanceof ApiError) notifyConnectionNeeded(err.code);
      if (store.generation.streaming) {
        store.setGeneration({ streaming: false, error: store.generation.error || message });
      }
    } finally {
      if (store.generation.streaming) store.setGeneration({ streaming: false });
    }
  }

  isBusy(): boolean {
    return (
      store.generation.streaming ||
      this.queue.snapshot().some((q) => q.state === "running" || q.state === "pending")
    );
  }

  /** Reattaches to an in-flight job after a reload or another window. */
  async attach(chatId: number): Promise<void> {
    try {
      const { jobs } = await api.chats.jobs(chatId, "active");
      const job = jobs.find((j) => j.state === "running" || j.state === "queued");
      if (!job || this.attachedJobId === job.id) return;
      this.attachedJobId = job.id;
      store.setGeneration({
        streaming: true,
        buffer: "",
        reasoning: "",
        error: "",
        jobId: job.id,
        state: job.state === "queued" ? "queued" : "running",
        queuePosition: job.queue_position,
      });
      await attachJob(chatId, job, this.handlers(chatId));
    } catch {
      // Job gone or stream unavailable: the chat view already reflects turns.
    }
  }

  private async runReply(text: string): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) throw new Error("No active chat");
    try {
      await commitIfDirty(chatId);
    } catch (err) {
      // A failed finalize must not swallow the queued prompt.
      store.restorePrompt(text);
      throw err;
    }
    beginGeneration(chatId);
    // Show the prompt immediately; the server persists it before `start`.
    store.addOptimisticTurn(text);
    try {
      await streamReply(chatId, "reply", text, this.handlers(chatId));
    } catch (err) {
      // onError usually ran; guarantee the UI never sticks in streaming.
      const message = errorMessage(err);
      if (err instanceof ApiError) notifyConnectionNeeded(err.code);
      if (store.generation.streaming) {
        store.setGeneration({ streaming: false, error: store.generation.error || message });
      }
    } finally {
      if (store.generation.streaming) store.setGeneration({ streaming: false });
    }
  }

  private handlers(chatId: number): ReplyHandlers {
    return createReplyHandlers(chatId, {
      onAttached: (jobId) => {
        this.attachedJobId = jobId;
      },
    });
  }
}

/**
 * Resets the generation state for a new stream. Shared by the reply queue and
 * the regeneration/continue path so both start identically.
 */
export function beginGeneration(chatId: number): void {
  store.resetPartyJobs();
  store.setGeneration({ streaming: true, buffer: "", reasoning: "", error: "" });
  sync.post({ type: "GENERATION_START", chatId });
}

export interface ReplyHandlerOptions {
  /** Tracks the currently attached job id (null when it terminates). */
  onAttached?: (jobId: string | null) => void;
  /** Called after a reply or job completes. */
  pokeCompressor?: () => void;
}

function stripPreplan(text: string): string {
  let out = text.replace(/<preplan>[\s\S]*?<\/preplan>/gi, "");
  const open = out.search(/<preplan>/i);
  if (open >= 0) out = out.slice(0, open);
  return out.replace(/<\/preplan>/gi, "");
}

/** Removes the last N runes from one stream buffer (retract event). */
function trimStreamRunes(text: string, chars: number): string {
  if (chars <= 0) return text;
  const runes = Array.from(text);
  if (chars >= runes.length) return "";
  return runes.slice(0, runes.length - chars).join("");
}

/** Builds the stream handlers shared by live replies and reattached jobs. */
export function createReplyHandlers(chatId: number, options: ReplyHandlerOptions = {}): ReplyHandlers {
  const onAttached = options.onAttached ?? (() => {});
  const pokeCompressor = options.pokeCompressor ?? pokeCompressorHook;
  // A stream can outlive the chat switch; never paint its events into the
  // chat the user is now looking at.
  const active = () => store.activeChatId === chatId;
  return {
    onQueued: (job) => {
      if (!active()) return;
      onAttached(job.id);
      void store.refreshJobs();
      store.setGeneration({
        streaming: true,
        buffer: "",
        reasoning: "",
        error: "",
        jobId: job.id,
        state: job.state === "queued" ? "queued" : "running",
        queuePosition: job.queue_position,
      });
    },
    onSnapshot: (job, buffers, reasoning) => {
      if (!active()) return;
      store.setGeneration({
        streaming: job.state === "queued" || job.state === "running",
        buffer: stripPreplan(buffers[0] ?? ""),
        reasoning: reasoning?.[0] ?? "",
        jobId: job.id,
        state: job.state === "queued" ? "queued" : "running",
      });
      for (const [member, text] of Object.entries(buffers)) {
        const id = Number(member);
        if (id > 0) {
          store.setPartyJob({
            member: id,
            name: store.memberName(id),
            state: "generating",
            text: stripPreplan(text),
            reasoning: reasoning?.[member] ?? "",
          });
        }
      }
    },
    onThrottled: (info) => {
      if (!active()) return;
      store.setGeneration({
        retryAfter: info.retryAfter,
        networkIssue: info.networkIssue,
        error: info.networkIssue
          ? `network issue: retrying ${info.attempt}/${info.maxAttempts}`
          : `throttled: retrying in ${info.retryAfter}s`,
      });
    },
    onStart: () => {
      if (!active()) return;
      // The user turn is persisted before the start event; refresh so the
      // optimistic local post is replaced by the real row.
      store.setGeneration({ state: "running" });
      void store.refreshTurns();
    },
    onReasoning: (chunk, member) => {
      if (!active() || member !== 0) return;
      store.setGeneration({ reasoning: (store.generation.reasoning ?? "") + chunk });
    },
    onDelta: (chunk) => {
      if (!active()) return;
      store.setGeneration({ buffer: stripPreplan(store.generation.buffer + chunk) });
      sync.post({ type: "GENERATION_DELTA", chatId, payload: chunk });
    },
    onRetract: (chars) => {
      if (!active()) return;
      store.setGeneration({ buffer: trimStreamRunes(store.generation.buffer, chars) });
    },
    onDone: async (finalText, _swipe, member) => {
      if (!active()) return;
      store.setGeneration({ streaming: false, buffer: finalText });
      // The new variant landed; the carousel owns the original from here.
      store.clearSwipeOriginals();
      // Turns first: the committed row must exist before drafts disappear.
      await store.refreshTurns();
      await store.refreshDrafts();
      sync.post({ type: "TURN_UPDATE", chatId, payload: { text: finalText, member } });
      pokeCompressor();
    },
    onPartyStart: (member) => {
      if (!active()) return;
      store.setPartyJob({
        member,
        name: store.memberName(member),
        state: "generating",
        text: "",
        reasoning: "",
      });
      // Placeholders are written before the first call starts; pull them once
      // so reserved party/universe rows appear in order during streaming.
      if (!Object.values(store.drafts).some((d) => d.pending)) {
        void store.refreshDrafts();
      }
    },
    onPartyReasoning: (chunk, member) => {
      if (!active()) return;
      const current = store.partyJobs[member];
      store.setPartyJob({
        member,
        name: current?.name ?? store.memberName(member),
        state: "generating",
        text: current?.text ?? "",
        reasoning: (current?.reasoning ?? "") + chunk,
      });
    },
    onPartyDelta: (chunk, member) => {
      if (!active()) return;
      const current = store.partyJobs[member];
      store.setPartyJob({
        member,
        name: current?.name ?? store.memberName(member),
        state: "generating",
        text: stripPreplan((current?.text ?? "") + chunk),
      });
    },
    onPartyRetract: (chars, member) => {
      if (!active()) return;
      const current = store.partyJobs[member];
      if (!current) return;
      store.setPartyJob({ ...current, text: trimStreamRunes(current.text ?? "", chars) });
    },
    onPartyDone: async (finalText, _swipe, member) => {
      if (!active()) return;
      store.setPartyJob({
        member,
        name: store.memberName(member),
        state: "done",
        text: finalText,
      });
      await store.refreshTurns();
      await store.refreshDrafts();
      await store.refreshParty();
      sync.post({ type: "TURN_UPDATE", chatId, payload: { text: finalText, member } });
    },
    onPartyError: (message, member) => {
      if (!active()) return;
      store.setPartyJob({
        member,
        name: store.memberName(member),
        state: "error",
        text: store.partyJobs[member]?.text ?? "",
        error: message,
      });
      // The server drops a failed placeholder; mirror that.
      void store.refreshDrafts();
    },
    onError: (message, code) => {
      notifyConnectionNeeded(code);
      if (!active()) return;
      store.setGeneration({ streaming: false, state: "error", error: message });
      store.clearSwipeOriginals();
      sync.post({ type: "GENERATION_ERROR", chatId, payload: message });
      void store.refreshJobs();
      // Reconcile the optimistic user post with the server: a pre-stream
      // rejection never persisted it, a later failure did.
      void store.refreshTurns();
    },
    onCancelled: () => {
      onAttached(null);
      if (!active()) return;
      store.setGeneration({ streaming: false, state: "cancelled" });
      store.clearSwipeOriginals();
      void store.refreshJobs();
      void store.refreshTurns();
      void store.refreshDrafts();
    },
    onJobDone: () => {
      onAttached(null);
      store.setGeneration({ streaming: false, state: "done" });
      store.clearSwipeOriginals();
      void store.refreshJobs();
      pokeCompressor();
      // Turns before drafts: never clear the draft mirror before its
      // committed replacement is in the store.
      void (async () => {
        await store.refreshTurns();
        await store.refreshDrafts();
        await store.refreshParty();
        await store.refreshImages();
      })();
    },
  };
}
