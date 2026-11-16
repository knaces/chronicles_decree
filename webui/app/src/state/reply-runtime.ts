// Owns the generation queue plus the live/reattached reply streams.
//
// Both the initial POST and a later attach to a running job share one set
// of stream handlers, so party/main reply behavior cannot drift between
// the two paths.
import { GenerationQueue } from "./queue";
import { attachJob, streamReply, type ReplyHandlers } from "../api/sse";
import { store } from "./store";
import { sync } from "./sync";
import { commitIfDirty } from "./drafts";
import { api } from "../api/client";
import type { QueueItem } from "../api/types";

const IMAGE_FOCUS = ["freefocus", "environment", "user", "npc", "target"];

export interface ReplyRuntimeOptions {
  /** Poked after a reply completes so the compressor can pick up turns. */
  onCompressorPoke?: () => void;
}

export class ReplyRuntime {
  private readonly queue: GenerationQueue;
  private readonly pokeCompressor: () => void;
  private attachedJobId: string | null = null;

  constructor(options: ReplyRuntimeOptions = {}) {
    this.pokeCompressor = options.onCompressorPoke ?? (() => {});
    this.queue = new GenerationQueue((text) => this.runReply(text));
  }

  subscribeQueue(cb: (items: QueueItem[]) => void): () => void {
    return this.queue.subscribe(cb);
  }

  enqueue(text: string): void {
    this.queue.enqueue(text);
  }

  /** Queues a prompt, or starts an image job for `/image ...`. */
  async submit(text: string): Promise<void> {
    const chatId = store.activeChatId;
    const trimmed = text.trim();
    if (!chatId || !trimmed) return;
    if (trimmed.startsWith("/image")) {
      const rest = trimmed.slice("/image".length).trim();
      const [first, ...tail] = rest.split(/\s+/);
      const focus = IMAGE_FOCUS.includes(first) ? first : "";
      const focusText = focus ? tail.join(" ") : rest;
      await api.chats.startImage(chatId, {
        focus: focus || undefined,
        focus_text: focusText || undefined,
      });
      await store.refreshImages();
      return;
    }
    this.queue.enqueue(text);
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
    await commitIfDirty(chatId);
    store.resetPartyJobs();
    store.setGeneration({ streaming: true, buffer: "", reasoning: "", error: "" });
    sync.post({ type: "GENERATION_START", chatId });
    try {
      await streamReply(chatId, "reply", text, this.handlers(chatId));
    } catch (err) {
      // onError usually ran; guarantee the UI never sticks in streaming.
      const message = err instanceof Error ? err.message : String(err);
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
      pokeCompressor: this.pokeCompressor,
    });
  }
}

export interface ReplyHandlerOptions {
  /** Tracks the currently attached job id (null when it terminates). */
  onAttached?: (jobId: string | null) => void;
  /** Called after a reply or job completes. */
  pokeCompressor?: () => void;
}

/** Builds the stream handlers shared by live replies and reattached jobs. */
export function createReplyHandlers(chatId: number, options: ReplyHandlerOptions = {}): ReplyHandlers {
  const onAttached = options.onAttached ?? (() => {});
  const pokeCompressor = options.pokeCompressor ?? (() => {});
  return {
    onQueued: (job) => {
      onAttached(job.id);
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
      store.setGeneration({
        streaming: job.state === "queued" || job.state === "running",
        buffer: buffers[0] ?? "",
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
            text,
            reasoning: reasoning?.[member] ?? "",
          });
        }
      }
    },
    onThrottled: (info) => {
      store.setGeneration({
        retryAfter: info.retryAfter,
        networkIssue: info.networkIssue,
        error: info.networkIssue
          ? `network issue: retrying ${info.attempt}/${info.maxAttempts}`
          : `throttled: retrying in ${info.retryAfter}s`,
      });
    },
    onStart: () => {
      // The user turn is persisted before the start event; show it
      // immediately while the assistant text streams in.
      store.setGeneration({ state: "running" });
      void store.refreshTurns();
    },
    onReasoning: (chunk, member) => {
      if (member !== 0) return;
      store.setGeneration({ reasoning: (store.generation.reasoning ?? "") + chunk });
    },
    onDelta: (chunk) => {
      store.setGeneration({ buffer: store.generation.buffer + chunk });
      sync.post({ type: "GENERATION_DELTA", chatId, payload: chunk });
    },
    onDone: async (finalText, _swipe, member) => {
      store.setGeneration({ streaming: false, buffer: finalText });
      await Promise.all([store.refreshTurns(), store.refreshDrafts()]);
      sync.post({ type: "TURN_UPDATE", chatId, payload: { text: finalText, member } });
      pokeCompressor();
    },
    onPartyStart: (member) => {
      store.setPartyJob({
        member,
        name: store.memberName(member),
        state: "generating",
        text: "",
        reasoning: "",
      });
    },
    onPartyReasoning: (chunk, member) => {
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
      const current = store.partyJobs[member];
      store.setPartyJob({
        member,
        name: current?.name ?? store.memberName(member),
        state: "generating",
        text: (current?.text ?? "") + chunk,
      });
    },
    onPartyDone: async (finalText, _swipe, member) => {
      store.setPartyJob({
        member,
        name: store.memberName(member),
        state: "done",
        text: finalText,
      });
      await Promise.all([
        store.refreshTurns(),
        store.refreshDrafts(),
        store.refreshParty(),
      ]);
      sync.post({ type: "TURN_UPDATE", chatId, payload: { text: finalText, member } });
    },
    onPartyError: (message, member) => {
      store.setPartyJob({
        member,
        name: store.memberName(member),
        state: "error",
        text: store.partyJobs[member]?.text ?? "",
        error: message,
      });
    },
    onError: (message) => {
      store.setGeneration({ streaming: false, state: "error", error: message });
      sync.post({ type: "GENERATION_ERROR", chatId, payload: message });
    },
    onCancelled: () => {
      onAttached(null);
      store.setGeneration({ streaming: false, state: "cancelled" });
    },
    onJobDone: () => {
      onAttached(null);
      store.setGeneration({ streaming: false, state: "done" });
      void Promise.all([
        store.refreshTurns(),
        store.refreshDrafts(),
        store.refreshParty(),
        store.refreshImages(),
      ]);
      pokeCompressor();
    },
  };
}
