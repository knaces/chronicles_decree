// Runtime-only theme preview (A-6/A-17): set/get/subscribe/clear with no
// persistence and no second theme entry.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createThemeEnvelope } from "./ui-config";
import {
  clearThemePreview,
  getThemePreview,
  setThemePreview,
  subscribeThemePreview,
} from "./theme-preview";

beforeEach(() => {
  clearThemePreview();
});

afterEach(() => {
  clearThemePreview();
});

describe("theme preview", () => {
  it("starts empty and clears back to the committed row", () => {
    expect(getThemePreview()).toBeNull();
    const envelope = createThemeEnvelope();
    setThemePreview(envelope);
    expect(getThemePreview()).toBe(envelope);
    clearThemePreview();
    expect(getThemePreview()).toBeNull();
  });

  it("notifies subscribers once per real change and stops after unsubscribe", () => {
    const listener = vi.fn();
    const dispose = subscribeThemePreview(listener);
    const envelope = createThemeEnvelope();

    setThemePreview(envelope);
    setThemePreview(envelope); // same reference: no second notification
    clearThemePreview();

    expect(listener).toHaveBeenCalledTimes(2);
    dispose();
    setThemePreview(envelope);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
