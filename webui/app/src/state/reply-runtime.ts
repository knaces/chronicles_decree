// Owns the generation queue plus the live/reattached reply streams.
//
// Both the initial POST and a later attach to a running job share one set
// of stream handlers, so party/main reply behavior cannot drift between
// the two paths.
import { GenerationQueue } from "./queue";
import { attachJob, streamReply, streamParty, type ReplyHandlers } from "../api/sse";
import { store } from "./store";
import { chatSync, chatSyncClient } from "./chat-sync";
import { sync } from "./sync";
import { api } from "../api/client";
import { ApiError } from "../api/client";
import { planPrompt, type PromptPlan } from "./commands";
import { notifyConnectionNeeded } from "./connections";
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

  /** Queues a chat prompt or starts a detached command, surfacing failures. */
  enqueue(text: string): void {
    const plan = planPrompt(text);
    if (plan.kind === "chat") {
      this.queue.enqueue(plan.text);
      return;
    }
    if (plan.kind === "search") return; // the shell owns the search panel
    this.execute(plan).catch((err) => this.reportSubmitError(err, plan));
  }

  /** Runs one parsed submission (chat, image, party, or db). */
  async submit(text: string): Promise<void> {
    const plan = planPrompt(text);
    if (plan.kind === "chat") {
      this.queue.enqueue(plan.text);
      return;
    }
    if (plan.kind === "search") return;
    await this.execute(plan);
  }

  /** Executes a plan without re-parsing the composer text. */
  async execute(plan: PromptPlan): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) return;
    switch (plan.kind) {
      case "image": {
        const command = plan.command;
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
      case "party":
        await this.startParty();
        return;
      case "db":
        try {
          const result = await api.chats.dbCommand(chatId, plan.command);
          if (result.action === "get") {
            toast(`turn ${result.turn_id}: ${result.value || "(empty)"}`, "info", 6000);
          } else {
            toast(`updated turn ${result.turn_id}`, "success");
          }
        } catch (err) {
          toast(errorMessage(err), "error", 6000);
        }
        return;
      case "chat":
        this.queue.enqueue(plan.text);
        return;
      case "search":
        return;
    }
  }

  private reportSubmitError(err: unknown, plan: PromptPlan): void {
    if (err instanceof ApiError && err.code === "not_configured") {
      notifyConnectionNeeded(err.code, plan.kind === "image" ? "image" : "chat");
      return;
    }
    toast(errorMessage(err), "error");
  }

  /** Out-of-turn party reactions (no new user prompt or main reply). A
   * member id generates that member alone, bypassing triggers. */
  async startParty(member = 0): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) return;
    // A streaming reply owns the buffer and the job state; starting party work
    // mid-stream would wipe it and let the second job finish the first.
    if (store.generation.streaming) return;
    beginGeneration();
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
      const syncOwned = job.kind === "reply" || job.kind === "continue";
      await attachJob(chatId, job, this.handlers(chatId, syncOwned));
    } catch {
      // Job gone or stream unavailable: the chat view already reflects turns.
    }
  }

  private async runReply(text: string): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) throw new Error("No active chat");
    beginGeneration();
    // Show the prompt immediately; the server persists it before `start`.
    store.addOptimisticTurn(text);
    try {
      await streamReply(chatId, "reply", text, this.handlers(chatId, true));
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

  private handlers(chatId: number, syncOwned = false): ReplyHandlers {
    return createReplyHandlers(chatId, {
      syncOwned,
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
export function beginGeneration(): void {
  store.resetPartyJobs();
  store.setGeneration({ streaming: true, buffer: "", reasoning: "", error: "" });
}

export interface ReplyHandlerOptions {
  /** Tracks the currently attached job id (null when it terminates). */
  onAttached?: (jobId: string | null) => void;
  /** Called after a reply or job completes. */
  pokeCompressor?: () => void;
  /** The chat-wide sync stream renders this job's candidate text. */
  syncOwned?: boolean;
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
  // The chat-wide sync stream renders candidate text in the current-turn
  // panel. Keep the job stream for status/replay, but do not copy its tokens
  // into the top-level store (that would rebuild every history subscriber).
  const syncOwns = () =>
    options.syncOwned === true && chatSync.active && chatSync.chatId === chatId;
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
      const synced = syncOwns();
      store.setGeneration({
        streaming: job.state === "queued" || job.state === "running",
        buffer: synced ? "" : buffers[0] ?? "",
        reasoning: synced ? "" : reasoning?.[0] ?? "",
        jobId: job.id,
        state: job.state === "queued" ? "queued" : "running",
      });
      if (synced) return;
      for (const [member, text] of Object.entries(buffers)) {
        const id = Number(member);
        if (id > 0) {
          store.setPartyJob({
            member: id,
            name: store.memberName(id),
            state: "generating",
            text,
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
      store.setGeneration({ state: "running" });
      // The sync stream replaces the optimistic prompt with the committed
      // row; only the fallback needs a REST refresh.
      if (!syncOwns()) void store.refreshTurns();
    },
    onReasoning: (chunk, member) => {
      if (!active() || member !== 0 || syncOwns()) return;
      store.setGeneration({ reasoning: (store.generation.reasoning ?? "") + chunk });
    },
    onDelta: (chunk) => {
      if (!active() || syncOwns()) return;
      store.setGeneration({ buffer: store.generation.buffer + chunk });
    },
    onRetract: (chars) => {
      if (!active() || syncOwns()) return;
      store.setGeneration({ buffer: trimStreamRunes(store.generation.buffer, chars) });
    },
    onDone: async (finalText, _swipe, member) => {
      if (!active()) return;
      const synced = syncOwns();
      store.setGeneration({ streaming: false, buffer: synced ? "" : finalText });
      // The new variant landed; the carousel owns the original from here.
      // The sync stream commits the row; the REST refresh is the fallback.
      if (!synced) {
        await store.refreshTurns();
      }
      sync.post({ type: "TURN_UPDATE", chatId, payload: { text: finalText, member } });
      pokeCompressor();
    },
    onPartyStart: (member) => {
      if (!active() || syncOwns()) return;
      store.setPartyJob({
        member,
        name: store.memberName(member),
        state: "generating",
        text: "",
        reasoning: "",
      });
    },
    onPartyReasoning: (chunk, member) => {
      if (!active() || syncOwns()) return;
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
      if (!active() || syncOwns()) return;
      const current = store.partyJobs[member];
      store.setPartyJob({
        member,
        name: current?.name ?? store.memberName(member),
        state: "generating",
        text: (current?.text ?? "") + chunk,
      });
    },
    onPartyRetract: (chars, member) => {
      if (!active() || syncOwns()) return;
      const current = store.partyJobs[member];
      if (!current) return;
      store.setPartyJob({ ...current, text: trimStreamRunes(current.text ?? "", chars) });
    },
    onPartyDone: async (finalText, _swipe, member) => {
      if (!active()) return;
      const synced = syncOwns();
      if (!synced) {
        store.setPartyJob({
          member,
          name: store.memberName(member),
          state: "done",
          text: finalText,
        });
        await store.refreshTurns();
      }
      await store.refreshParty();
      sync.post({ type: "TURN_UPDATE", chatId, payload: { text: finalText, member } });
    },
    onPartyError: (message, member) => {
      if (!active()) return;
      if (syncOwns()) return;
      store.setPartyJob({
        member,
        name: store.memberName(member),
        state: "error",
        text: store.partyJobs[member]?.text ?? "",
        error: message,
      });
      // The server drops a failed placeholder; mirror that.
    },
    onError: (message, code) => {
      notifyConnectionNeeded(code);
      if (!active()) return;
      store.setGeneration({ streaming: false, state: "error", error: message });
      void store.refreshJobs();
      // The sync stream owns history; only the fallback reconciles by REST.
      if (syncOwns()) void chatSyncClient.check();
      else void store.refreshTurns();
    },
    onCancelled: () => {
      onAttached(null);
      if (!active()) return;
      store.setGeneration({ streaming: false, state: "cancelled" });
      void store.refreshJobs();
      if (syncOwns()) {
        void chatSyncClient.check();
        return;
      }
      void store.refreshTurns();
    },
    onJobDone: () => {
      onAttached(null);
      const synced = syncOwns();
      store.setGeneration({ streaming: false, state: "done" });
      void store.refreshJobs();
      pokeCompressor();
      if (synced) {
        void store.refreshImages();
        return;
      }
      void (async () => {
        await store.refreshTurns();
        await store.refreshParty();
        await store.refreshImages();
      })();
    },
  };
}
