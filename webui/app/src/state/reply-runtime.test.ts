import { beforeEach, describe, expect, it, vi } from "vitest";
import { ReplyRuntime, createReplyHandlers } from "./reply-runtime";
import { api } from "../api/client";
import { store } from "./store";
import type { JobView } from "../api/types";

function job(overrides: Partial<JobView> = {}): JobView {
  return {
    id: "job-1",
    chat_id: 1,
    kind: "reply",
    state: "queued",
    queue_position: 2,
    ...overrides,
  } as JobView;
}

describe("reply runtime handlers", () => {
  beforeEach(() => {
    store.activeChatId = 1;
    store.generation = { streaming: false, buffer: "", error: "" };
    store.partyJobs = {};
    store.partyOrder = [];
    store.drafts = {};
    store.groups = [];
    vi.restoreAllMocks();
    vi.spyOn(store, "refreshTurns").mockResolvedValue();
    vi.spyOn(store, "refreshDrafts").mockResolvedValue();
    vi.spyOn(store, "refreshParty").mockResolvedValue();
    vi.spyOn(store, "refreshImages").mockResolvedValue();
  });

  it("tracks a queued job and snapshots main/party buffers", () => {
    const attached: Array<string | null> = [];
    const handlers = createReplyHandlers(1, { onAttached: (id) => attached.push(id) });

    handlers.onQueued?.(job());
    expect(attached).toEqual(["job-1"]);
    expect(store.generation).toMatchObject({
      streaming: true,
      jobId: "job-1",
      state: "queued",
      queuePosition: 2,
    });

    handlers.onSnapshot?.(job({ state: "running" }), { "0": "Hello", "2": "Side" });
    expect(store.generation.streaming).toBe(true);
    expect(store.generation.buffer).toBe("Hello");
    expect(store.partyJobs[2]?.text).toBe("Side");
    expect(store.partyJobs[2]?.state).toBe("generating");
  });

  it("appends deltas and records errors", () => {
    const handlers = createReplyHandlers(1);
    handlers.onDelta?.("a", 0);
    handlers.onDelta?.("b", 0);
    expect(store.generation.buffer).toBe("ab");

    handlers.onError?.("boom");
    expect(store.generation).toMatchObject({ streaming: false, state: "error", error: "boom" });
  });

  it("retracts only the targeted stream", () => {
    const handlers = createReplyHandlers(1);
    handlers.onDelta?.("hello <sta", 0);
    handlers.onRetract?.(4, 0);
    expect(store.generation.buffer).toBe("hello ");

    handlers.onPartyStart?.(2);
    handlers.onPartyDelta?.("abcdef", 2);
    handlers.onPartyRetract?.(2, 2);
    expect(store.partyJobs[2]?.text).toBe("abcd");
    expect(store.generation.buffer).toBe("hello ");
  });

  it("refreshes and pokes the compressor when a reply completes", async () => {
    const poke = vi.fn();
    const handlers = createReplyHandlers(1, { pokeCompressor: poke });

    await handlers.onDone?.("done", undefined, 0);
    expect(store.generation).toMatchObject({ streaming: false, buffer: "done" });
    expect(store.refreshTurns).toHaveBeenCalled();
    expect(store.refreshDrafts).toHaveBeenCalled();
    expect(poke).toHaveBeenCalled();
  });

  it("tracks party lifecycle and clears the attached job on terminal events", async () => {
    const attached: Array<string | null> = [];
    const poke = vi.fn();
    const handlers = createReplyHandlers(1, { onAttached: (id) => attached.push(id), pokeCompressor: poke });

    handlers.onPartyStart?.(3);
    handlers.onPartyDelta?.("hi ", 3);
    handlers.onPartyDelta?.("there", 3);
    expect(store.partyJobs[3]?.text).toBe("hi there");

    await handlers.onPartyDone?.("hi there", undefined, 3);
    expect(store.partyJobs[3]?.state).toBe("done");
    expect(store.refreshParty).toHaveBeenCalled();

    handlers.onCancelled?.(job());
    expect(attached).toEqual([null]);
    expect(store.generation.state).toBe("cancelled");

    handlers.onJobDone?.(job({ state: "done" }));
    expect(attached).toEqual([null, null]);
    expect(poke).toHaveBeenCalled();
  });

  it("resolves /roll into the queued prompt text", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    // The queue pump starts a reply after the roll; keep it offline/fast.
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const runtime = new ReplyRuntime();
    const queued: string[] = [];
    runtime.subscribeQueue((items) => {
      for (const item of items) if (!queued.includes(item.text)) queued.push(item.text);
    });

    runtime.enqueue("/roll 2d6+1 charge");
    expect(queued[0]).toBe("2d6+1 = 3 (1 + 1 + 1)\ncharge");

    // Bare /roll is a d20; the resolved text is what the queue carries.
    runtime.enqueue("/roll");
    expect(queued.at(-1)).toBe("d20 = 1");

    // submit() applies the same rewrite (the pre-send confirm path).
    void runtime.submit("/roll 2d20");
    expect(queued.at(-1)).toBe("2d20 = 2 (1 + 1)");
    vi.unstubAllGlobals();
  });

  it("parses direct and two-step image commands", async () => {
    const start = vi.spyOn(api.chats, "startImage").mockResolvedValue({
      image: { id: 1, status: "queued" },
      job: job({ kind: "image" }),
    } as never);
    const runtime = new ReplyRuntime();

    await runtime.submit("/image raw a red fox");
    expect(start).toHaveBeenLastCalledWith(1, { mode: "raw", prompt: "a red fox" });

    await runtime.submit("/image text a blue heron");
    expect(start).toHaveBeenLastCalledWith(1, { mode: "raw", prompt: "a blue heron" });

    // A plain `/image <prompt>` is the direct text→image path (it must not be
    // committed as a chat message or routed through the text model).
    await runtime.submit("/image Star Trek Diana Troi");
    expect(start).toHaveBeenLastCalledWith(1, {
      mode: "raw",
      prompt: "Star Trek Diana Troi",
    });

    // `/img` is the two-step path; bare uses the default free focus.
    await runtime.submit("/img");
    expect(start).toHaveBeenLastCalledWith(1, {
      focus: "free",
      focus_text: undefined,
    });

    await runtime.submit("/img env");
    expect(start).toHaveBeenLastCalledWith(1, {
      focus: "env",
      focus_text: undefined,
    });

    await runtime.submit("/img a quiet harbor at night");
    expect(start).toHaveBeenLastCalledWith(1, {
      focus: undefined,
      focus_text: "a quiet harbor at night",
    });
    expect(store.refreshImages).toHaveBeenCalled();
  });
});
