import { beforeEach, describe, expect, it, vi } from "vitest";
import { createReplyHandlers } from "./reply-runtime";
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
    store.swipes = {};
    vi.restoreAllMocks();
    vi.spyOn(store, "refreshTurns").mockResolvedValue();
    vi.spyOn(store, "refreshSwipes").mockResolvedValue();
    vi.spyOn(store, "refreshSwipe").mockResolvedValue();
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

  it("refreshes and pokes the compressor when a reply completes", async () => {
    const poke = vi.fn();
    const handlers = createReplyHandlers(1, { pokeCompressor: poke });

    await handlers.onDone?.("done", undefined, 0);
    expect(store.generation).toMatchObject({ streaming: false, buffer: "done" });
    expect(store.refreshTurns).toHaveBeenCalled();
    expect(store.refreshSwipe).toHaveBeenCalledWith(0);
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
});
