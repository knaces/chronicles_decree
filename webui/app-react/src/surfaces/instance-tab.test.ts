// The instance tab store (ui-remaining-surfaces.md 13 P5.5 D-5a-1): one string per
// instance key, in memory only. The tab is session state, so nothing here talks to
// a row, a request, or `localStorage`; the tests cover the fallback, the change
// notification, and the unsubscribe/clear paths the body and the popout seed rely
// on.

import { afterEach, describe, expect, it, vi } from "vitest";
import { clearTab, peekTab, setTab, subscribeTab, tabFor } from "./instance-tab";

const KEY = "chat-settings@chat:12";
const OTHER = "chat-settings@chat:13";

afterEach(() => {
  clearTab(KEY);
  clearTab(OTHER);
});

describe("instance tab store", () => {
  it("answers the caller's fallback until a tab is recorded", () => {
    expect(peekTab(KEY)).toBeUndefined();
    expect(tabFor(KEY, "general")).toBe("general");

    setTab(KEY, "regex");
    expect(peekTab(KEY)).toBe("regex");
    expect(tabFor(KEY, "general")).toBe("regex");
  });

  it("keeps every instance independent", () => {
    setTab(KEY, "images");
    setTab(OTHER, "history");
    expect(tabFor(KEY, "general")).toBe("images");
    expect(tabFor(OTHER, "general")).toBe("history");

    clearTab(KEY);
    expect(tabFor(KEY, "general")).toBe("general");
    expect(tabFor(OTHER, "general")).toBe("history");
  });

  it("notifies one key's subscribers, and only when the value changes", () => {
    const first = vi.fn();
    const other = vi.fn();
    const stopFirst = subscribeTab(KEY, first);
    const stopOther = subscribeTab(OTHER, other);

    setTab(KEY, "regex");
    expect(first).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();

    // Same value: the open/focus path must not churn a re-render.
    setTab(KEY, "regex");
    expect(first).toHaveBeenCalledTimes(1);

    setTab(KEY, "party");
    expect(first).toHaveBeenCalledTimes(2);

    stopFirst();
    stopOther();
    setTab(KEY, "history");
    expect(first).toHaveBeenCalledTimes(2);
    expect(other).not.toHaveBeenCalled();
  });

  it("notifies on clear and forgets the key", () => {
    setTab(KEY, "compression");
    const listener = vi.fn();
    const stop = subscribeTab(KEY, listener);
    clearTab(KEY);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(peekTab(KEY)).toBeUndefined();

    // A second clear is a no-op.
    clearTab(KEY);
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
  });

  it("drops a listener that unsubscribes twice without touching the key", () => {
    setTab(KEY, "general");
    const listener = vi.fn();
    const stop = subscribeTab(KEY, listener);
    stop();
    stop();
    setTab(KEY, "regex");
    expect(listener).not.toHaveBeenCalled();
    expect(peekTab(KEY)).toBe("regex");
  });
});
