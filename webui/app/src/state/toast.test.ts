import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentToasts, dismissToast, toast } from "./toast";

describe("toast queue", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    for (const item of currentToasts()) dismissToast(item.id);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("adds toasts and auto-dismisses them", () => {
    toast("saved", "success", 1000);
    expect(currentToasts()).toHaveLength(1);
    expect(currentToasts()[0].kind).toBe("success");
    vi.advanceTimersByTime(1100);
    expect(currentToasts()).toHaveLength(0);
  });

  it("caps the queue at four entries", () => {
    for (let i = 0; i < 6; i++) toast(`message ${i}`, "info", 10_000);
    expect(currentToasts()).toHaveLength(4);
    expect(currentToasts()[0].message).toBe("message 2");
  });

  it("dismisses manually", () => {
    const id = toast("close me", "error", 10_000);
    dismissToast(id);
    expect(currentToasts()).toHaveLength(0);
  });
});
