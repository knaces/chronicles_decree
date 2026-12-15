// The window menu for one key (ui-remaining-surfaces.md P5.5 contract row 5,
// D-5a-10). E-06 is enforced here and in `openSurface`: a dirty draft cannot pop
// out, so the entry stays visible, disabled, and named. Every other entry keeps
// the def's `transfers` as its only gate.

import { afterEach, describe, expect, it } from "vitest";
import { clearTabGuards, registerDirtyPredicate } from "../shell/tabs/dirty-guard";
import { surfaceHarness } from "../test/surfaces";
import "../surfaces/index";
import { POPOUT_DIRTY_REASON, windowActions } from "./window-actions";

const SETTINGS_KEY = "chat-settings@chat:12";
const PARTY_KEY = "party@chat:12";

const harness = surfaceHarness();

afterEach(() => {
  clearTabGuards(SETTINGS_KEY);
  clearTabGuards(PARTY_KEY);
});

function ids(key: string): string[] {
  return windowActions(harness.manager, key).map((action) => action.id);
}

function popout(key: string) {
  return windowActions(harness.manager, key).find((action) => action.id === "window.popout");
}

describe("windowActions", () => {
  it("offers Pop out for a clean key", () => {
    expect(ids(SETTINGS_KEY)).toEqual(["window.popout", "window.close"]);
    const action = popout(SETTINGS_KEY);
    expect(action?.disabled).toBe(false);
    expect(action?.disabledReason).toBeUndefined();
  });

  it("disables Pop out with a reason once the draft is dirty", () => {
    const release = registerDirtyPredicate(SETTINGS_KEY, () => true);
    try {
      const action = popout(SETTINGS_KEY);
      expect(action?.disabled).toBe(true);
      expect(action?.disabledReason).toBe(POPOUT_DIRTY_REASON);
    } finally {
      release();
    }
    // The predicate is gone: the entry is usable again with one registration.
    expect(popout(SETTINGS_KEY)?.disabled).toBe(false);
  });

  it("leaves every other entry unchanged for a dirty key", () => {
    const release = registerDirtyPredicate(PARTY_KEY, () => true);
    try {
      const actions = windowActions(harness.manager, PARTY_KEY);
      expect(actions.map((action) => action.id)).toEqual([
        "window.dockLeft",
        "window.popout",
        "window.close",
      ]);
      const dock = actions.find((action) => action.id === "window.dockLeft");
      const close = actions.find((action) => action.id === "window.close");
      expect(dock?.disabled).toBeFalsy();
      expect(close?.disabled).toBeFalsy();
      expect(close?.danger).toBe(true);
    } finally {
      release();
    }
  });

  it("keeps Close for a key whose def declares no transfer", () => {
    expect(ids("guided")).toEqual(["window.close"]);
    expect(popout("guided")).toBeUndefined();
  });
});
