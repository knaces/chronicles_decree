// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../state/profile", () => ({
  loadProfile: async () => ({ name: "User", note: "", config: {} }),
  patchProfile: async () => ({ name: "User", note: "", config: {} }),
}));
vi.mock("../../state/effective", () => ({
  loadEffectiveConfig: async () => ({
    party: {
      party_generation: {},
      universe_generation: { user: {}, party: { pacing: {} } },
    },
  }),
}));
vi.mock("../../state/seeds", () => ({
  loadSeeds: async () => [],
  reimportSeeds: async () => ({ report: { updated: [], unchanged: [], skipped: [] }, seeds: [] }),
  seedLabel: (id: string) => id,
  seedStatusText: (seed: { status: string }) => seed.status,
  seedSummary: () => ({ total: 0, edited: 0, outdated: 0 }),
}));
vi.mock("../../state/defaults", () => ({ loadDefaults: async () => ({}) }));
vi.mock("../../state/connections", () => ({
  connections: { load: async () => [] },
  connectionsFor: () => [],
}));

import "./settings-profile";
import type { SettingsProfile } from "./settings-profile";
import type { Defaults } from "../../api/types";

// The shipped base is enough to document the effective values.
const base = {
  user: {
    scroll: {
      turn_grouping: "full_round",
      party_turn_grouping: "party_rows",
      cache: {
        ttl_secs: 86400,
        death_secs: 604800,
        prompt_cache_key: "auto",
        previous_response_id: "auto",
      },
    },
  },
} as unknown as Defaults;

function summary(el: SettingsProfile): [string, string][] {
  return (el as unknown as { scrollSummary(): [string, string][] }).scrollSummary();
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("settings profile groups", () => {
  it("groups identity, chat defaults, prompts, party/connections, scroll, and account", async () => {
    const el = document.createElement("settings-profile") as SettingsProfile;
    document.body.appendChild(el);
    await el.updateComplete;
    const text = el.shadowRoot!.textContent ?? "";
    for (const legend of [
      "Identity",
      "New chats: cast and promptbook",
      "Prompt grouping (paired delimiters)",
      "Party and connection defaults",
      "Scroll and cache",
      "Account and sessions",
    ]) {
      expect(text).toContain(legend);
    }
    // The scroll summary is documentation: editing happens on its own tab.
    expect(text).toContain("Settings → Scroll");
  });

  it("documents shipped scroll values and lets a profile override win", () => {
    const el = document.createElement("settings-profile") as SettingsProfile;
    el._base = base;
    const fallback = Object.fromEntries(summary(el));
    expect(fallback["Turn grouping"]).toBe("full_round");
    expect(fallback["Idle TTL (s)"]).toBe("86400");

    el._scroll = {
      turn_grouping: "party_rows",
      cache: { ttl_secs: 3600 },
    };
    const stored = Object.fromEntries(summary(el));
    expect(stored["Turn grouping"]).toBe("party_rows");
    expect(stored["Idle TTL (s)"]).toBe("3600");
    // Unset keys still inherit the shipped value.
    expect(stored["Death TTL (s)"]).toBe("604800");
  });

  it("treats blank and zero as inherit instead of overriding with empty", () => {
    const el = document.createElement("settings-profile") as SettingsProfile;
    el._base = base;
    el._scroll = { turn_grouping: "", cache: { ttl_secs: 0 } };
    const values = Object.fromEntries(summary(el));
    expect(values["Turn grouping"]).toBe("full_round");
    expect(values["Idle TTL (s)"]).toBe("86400");
  });
});
