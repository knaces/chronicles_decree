// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const seedMock = vi.hoisted(() => ({
  loadSeeds: vi.fn(),
  reimportSeeds: vi.fn(),
  resetSeedFields: vi.fn(),
  seedFieldStatus: vi.fn(
    (
      seeds: Array<{
        id: string;
        edited_fields?: string[];
        diff?: Array<{ field: string; shipped?: unknown }>;
      }>,
      unit: string,
      field: string,
    ) => {
      const list = Array.isArray(seeds) ? seeds : [];
      const seed = list.find((item) => item.id === unit);
      return {
        edited: seed?.edited_fields?.includes(field) ?? false,
        shipped: seed?.diff?.find((item) => item.field === field)?.shipped,
      };
    },
  ),
}));

vi.mock("../../state/profile", () => ({
  loadProfile: async () => ({
    name: "User",
    note: "",
    config: { instruct_grouping: { instruct_system_header: "<profile>" } },
  }),
  patchProfile: async () => ({ name: "User", note: "", config: {} }),
}));
vi.mock("../../state/effective", () => ({
  loadEffectiveConfig: async () => ({
    party: {
      party_generation: {},
      universe_generation: {
        user: {},
        party: { pacing: { select: ["none", "slow"], index: 0 } },
      },
    },
    scroll: {
      turn_grouping: "party_rows",
      party_turn_grouping: "party_rows",
      lore: { percent: 40, transient_percent: 55 },
    },
  }),
}));
vi.mock("../../state/seeds", () => ({
  loadSeeds: seedMock.loadSeeds,
  reimportSeeds: seedMock.reimportSeeds,
  resetSeedFields: seedMock.resetSeedFields,
  seedFieldStatus: seedMock.seedFieldStatus,
  seedLabel: (id: string) => id,
  seedStatusText: (seed: { status: string }) => seed.status,
  seedSummary: () => ({ total: 0, edited: 0, outdated: 0 }),
}));
vi.mock("../../state/connections", () => ({
  connections: { load: async () => [] },
  connectionsFor: () => [],
  connectionOptions: () => [],
}));
vi.mock("../../api/client", () => ({
  api: {
    characters: { list: async () => ({ characters: [] }) },
    promptbook: { list: async () => ({ entries: [] }) },
  },
}));

import "./settings-profile";
import type { SettingsProfile } from "./settings-profile";

function summary(el: SettingsProfile): [string, string][] {
  return (el as unknown as { scrollSummary(): [string, string][] }).scrollSummary();
}

async function mount(): Promise<SettingsProfile> {
  const el = document.createElement("settings-profile") as SettingsProfile;
  document.body.appendChild(el);
  await el.updateComplete;
  await new Promise((resolve) => setTimeout(resolve, 0));
  await el.updateComplete;
  return el;
}

beforeEach(() => {
  seedMock.loadSeeds.mockResolvedValue([]);
  seedMock.resetSeedFields.mockResolvedValue({
    report: { updated: [], unchanged: [], skipped: [] },
    seeds: [],
  });
});

afterEach(() => {
  document.body.innerHTML = "";
  seedMock.loadSeeds.mockReset();
  seedMock.reimportSeeds.mockReset();
  seedMock.resetSeedFields.mockReset();
  seedMock.seedFieldStatus.mockClear();
});

describe("settings profile groups", () => {
  it("groups identity, chat defaults, prompts, party/connections, scroll, and account", async () => {
    const el = await mount();
    const text = el.shadowRoot!.textContent ?? "";
    for (const legend of [
      "Identity",
      "New chats: cast and promptbook",
      "Prompt grouping (paired delimiters)",
      "Party defaults",
      "Scroll",
      "Account and sessions",
    ]) {
      expect(text).toContain(legend);
    }
    // The scroll summary is documentation: editing happens on its own tab.
    expect(text).toContain("Settings → Scroll");
  });

  it("reads the stored grouping and never falls back to a shipped delimiter", async () => {
    const el = await mount();
    const input = el.shadowRoot!.querySelector(
      'input[placeholder="(no delimiter)"]',
    ) as HTMLInputElement;
    expect(input.value).toBe("<profile>");
    // The other seven fields are missing from the stored map and stay empty.
    const inputs = [...el.shadowRoot!.querySelectorAll('input[placeholder="(no delimiter)"]')] as HTMLInputElement[];
    expect(inputs.filter((item) => item.value === "").length).toBe(7);
  });

  it("resets one grouping delimiter through its seed leaf", async () => {
    seedMock.loadSeeds.mockResolvedValue([
      {
        id: "instruct_grouping",
        status: "edited",
        source: "defines#user.instruct_grouping",
        source_version: "v1",
        outdated: false,
        edited_fields: ["instruct_system_header"],
        diff: [{ field: "instruct_system_header", shipped: "<shipped>" }],
      },
    ]);
    let resolveReset: (value: unknown) => void = () => {};
    seedMock.resetSeedFields.mockReturnValue(
      new Promise((resolve) => {
        resolveReset = resolve;
      }),
    );
    const el = await mount();
    const reset = el.shadowRoot!.querySelector("button.reset") as HTMLButtonElement;
    expect(reset).toBeTruthy();
    reset.click();
    await Promise.resolve();
    expect(seedMock.resetSeedFields).toHaveBeenCalledWith("instruct_grouping", [
      "instruct_system_header",
    ]);
    resolveReset({
      report: { updated: ["instruct_grouping"], unchanged: [], skipped: [] },
      seeds: [],
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await el.updateComplete;
    const input = el.shadowRoot!.querySelector(
      'input[placeholder="(no delimiter)"]',
    ) as HTMLInputElement;
    expect(input.value).toBe("<shipped>");
  });

  it("reads the resolved scroll summary instead of shipped defaults", () => {
    const el = document.createElement("settings-profile") as SettingsProfile;
    el._scroll = {
      turn_grouping: "party_rows",
      lore: { percent: 40 },
    };
    const values = Object.fromEntries(summary(el));
    expect(values["Turn grouping"]).toBe("party_rows");
    expect(values["Lore percent of MCW"]).toBe("40");
    // Cache TTLs are connection-owned and no longer summarized here.
    expect(values["Idle TTL (s)"]).toBeUndefined();
    // An unset stored leaf stays unset; there is no shipped-file fallback.
    expect(values["Append share (%)"]).toBe("—");
  });

  it("points budget and cache at the connection editor", async () => {
    const el = await mount();
    const text = el.shadowRoot!.textContent ?? "";
    expect(text).toContain("Connections → Scroll");
    let detail = "";
    el.addEventListener("open-generation-pane", (event) => {
      detail = (event as CustomEvent<string>).detail;
    });
    const link = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>("button.link")].find(
      (button) => button.textContent?.includes("Connections → Scroll"),
    );
    expect(link).toBeTruthy();
    link!.click();
    expect(detail).toBe("connections");
  });

  it("renders pacing options from the resolved party value", async () => {
    const el = await mount();
    const options = (el as unknown as { pacingOptions(): string[] }).pacingOptions();
    expect(options).toEqual(["none", "slow"]);
  });

  it("leaves connection defaults to Generation and hides the profile pickers", async () => {
    const el = await mount();
    const text = el.shadowRoot!.textContent ?? "";
    expect(text).toContain("Settings → Generation → Defaults");
    const form = el.shadowRoot!.querySelector("party-settings-form") as HTMLElement;
    const labels = [...form.shadowRoot!.querySelectorAll("label")]
      .map((label) => (label.firstChild?.textContent ?? "").trim())
      .filter(Boolean);
    expect(labels).not.toContain("connection");

    let detail = "";
    el.addEventListener("open-generation-pane", (event) => {
      detail = (event as CustomEvent<string>).detail;
    });
    const link = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>("button.link")]
      .find((button) => button.textContent?.includes("Generation → Defaults"));
    expect(link).toBeTruthy();
    link!.click();
    expect(detail).toBe("defaults");
  });

  it("hands the party editor a callback bound to this profile screen", async () => {
    const el = await mount();
    const form = el.shadowRoot!.querySelector("party-settings-form") as unknown as {
      isFieldEdited: (unit: string, field: string) => boolean;
    };
    seedMock.seedFieldStatus.mockClear();
    form.isFieldEdited("party_generation", "single");
    const seeds = (el as unknown as { _seeds: unknown[] })._seeds;
    expect(seedMock.seedFieldStatus).toHaveBeenCalledWith(
      seeds,
      "party_generation",
      "single",
    );
  });
});
