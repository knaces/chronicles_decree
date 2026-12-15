import { describe, expect, it, vi } from "vitest";
import { stopAndSend, waitForReplyStop } from "./stop-and-send";
import type { DispatchOutcome } from "./stop-and-send";
import type { ReplyPhase } from "../state/reply-job";

describe("waitForReplyStop", () => {
  it("resolves immediately when the chat is already idle", async () => {
    let subscribed = false;
    const stopped = await waitForReplyStop(1, {
      readPhase: () => "idle",
      subscribe: () => {
        subscribed = true;
        return () => {};
      },
    });
    expect(stopped).toBe(true);
    expect(subscribed).toBe(false);
  });

  it("waits for the terminal phase change", async () => {
    let phase: ReplyPhase = "running";
    let listener: (() => void) | undefined;
    const promise = waitForReplyStop(1, {
      readPhase: () => phase,
      subscribe: (next) => {
        listener = next;
        return () => {
          listener = undefined;
        };
      },
    });
    phase = "cancelled";
    listener?.();
    expect(await promise).toBe(true);
    expect(listener).toBeUndefined();
  });

  it("resolves false at the timeout cap", async () => {
    let timeout: (() => void) | undefined;
    const promise = waitForReplyStop(1, {
      readPhase: () => "queued",
      subscribe: () => () => {},
      setTimer: (handler) => {
        timeout = handler;
        return "timer";
      },
      clearTimer: () => {},
      timeoutMs: 5_000,
    });
    timeout?.();
    expect(await promise).toBe(false);
  });
});

function recorder(): {
  order: string[];
  dispatch: () => Promise<DispatchOutcome>;
  set: (outcome: DispatchOutcome) => void;
} {
  const order: string[] = [];
  let outcome: DispatchOutcome = { ok: true };
  return {
    order,
    dispatch: async () => {
      order.push("dispatch");
      return outcome;
    },
    set: (next) => {
      outcome = next;
    },
  };
}

describe("stopAndSend", () => {
  it("cancels, waits, then dispatches", async () => {
    const record = recorder();
    const result = await stopAndSend(1, {
      cancel: async () => {
        record.order.push("cancel");
      },
      wait: async () => {
        record.order.push("wait");
        return true;
      },
      dispatch: record.dispatch,
    });
    expect(record.order).toEqual(["cancel", "wait", "dispatch"]);
    expect(result).toEqual({ ok: true, stopped: true });
  });

  it("runs afterCancel after a successful cancel and before waiting", async () => {
    const record = recorder();
    const result = await stopAndSend(1, {
      cancel: async () => {
        record.order.push("cancel");
      },
      afterCancel: () => {
        record.order.push("afterCancel");
      },
      wait: async () => {
        record.order.push("wait");
        return true;
      },
      dispatch: record.dispatch,
    });
    expect(record.order).toEqual(["cancel", "afterCancel", "wait", "dispatch"]);
    expect(result).toEqual({ ok: true, stopped: true });
  });

  it("does not run afterCancel when cancellation rejects", async () => {
    const afterCancel = vi.fn();
    const result = await stopAndSend(1, {
      cancel: async () => {
        throw new Error("offline");
      },
      afterCancel,
      wait: async () => true,
      dispatch: async () => ({ ok: true }),
    });
    expect(result.ok).toBe(false);
    expect(afterCancel).not.toHaveBeenCalled();
  });

  it("surfaces a 409 after the wait as still-stopping", async () => {
    const record = recorder();
    record.set({ ok: false, reason: "busy", error: "generation in progress" });
    const result = await stopAndSend(1, {
      cancel: async () => {},
      wait: async () => true,
      dispatch: record.dispatch,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("still-stopping");
    expect(result.error).toBe("generation in progress");
  });

  it("dispatches anyway when the wait times out", async () => {
    const record = recorder();
    const result = await stopAndSend(1, {
      cancel: async () => {},
      wait: async () => false,
      dispatch: record.dispatch,
    });
    expect(result).toEqual({ ok: true, stopped: false });
    expect(record.order).toEqual(["dispatch"]);
  });

  it("stops before dispatch when cancellation rejects", async () => {
    const dispatch = vi.fn(async () => ({ ok: true }));
    const result = await stopAndSend(1, {
      cancel: async () => {
        throw new Error("offline");
      },
      wait: async () => true,
      dispatch,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("cancel-failed");
    expect(dispatch).not.toHaveBeenCalled();
  });
});
