// @vitest-environment happy-dom
// The seeded table's chat-settings row (ui-remaining-surfaces.md 13 P5.5 contract
// rows 9/17): the row loads the real six-tab body, never the shared placeholder,
// and keeps its draft registration for the P4A dirty guard.

import { describe, expect, it } from "vitest";
import { surfaceFor } from "./registry";
import ChatSettingsBody from "./chat-settings/chat-settings-body";
import Placeholder from "./bodies/placeholder";
import "./index";

describe("seeded chat-settings row", () => {
  it("loads the real chat-settings body, not the placeholder", async () => {
    const def = surfaceFor("chat-settings");
    if (!def) throw new Error("the chat-settings row is not registered");
    expect(def.usesDraft).toBe(true);

    const loaded = await def.load();
    expect(loaded.default).toBe(ChatSettingsBody);
    expect(loaded.default).not.toBe(Placeholder);
  });
});
