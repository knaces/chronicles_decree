// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.hoisted(() => ({
  profile: {
    reimportSeeds: vi.fn(),
  },
  defaults: { get: vi.fn(async () => ({ user: { scroll: {} }, sources: {} })) },
}));

const profileMock = vi.hoisted(() => ({
  loadProfile: vi.fn(),
  patchProfile: vi.fn(),
}));

vi.mock("../../api/client", () => ({ api: apiMock }));
vi.mock("../../state/profile", () => profileMock);
vi.mock("../../state/toast", () => ({ toast: vi.fn() }));

import "./settings-scroll";
import type { SettingsScroll } from "./settings-scroll";
import type { EffectiveScroll } from "../../state/scroll";

async function mount(scroll: Record<string, unknown>): Promise<SettingsScroll> {
  profileMock.loadProfile.mockResolvedValue({ name: "User", note: "", config: { scroll } });
  const el = document.createElement("settings-scroll") as SettingsScroll;
  document.body.appendChild(el);
  await el.updateComplete;
  await new Promise((resolve) => setTimeout(resolve, 0));
  await el.updateComplete;
  return el;
}

function labels(el: SettingsScroll): string[] {
  return [...el.shadowRoot!.querySelectorAll("label")].map((label) =>
    label.textContent?.trim() ?? "",
  );
}

beforeEach(() => {
  document.body.innerHTML = "";
  apiMock.profile.reimportSeeds.mockReset();
  apiMock.profile.reimportSeeds.mockResolvedValue({
    report: { updated: ["scroll"], unchanged: [], skipped: [] },
    seeds: [],
    update: { catalog_version: "v1", outdated: [], prompt: false },
  });
  profileMock.loadProfile.mockReset();
  profileMock.patchProfile.mockReset();
  profileMock.patchProfile.mockResolvedValue({ name: "User", note: "", config: {} });
});

describe("settings scroll", () => {
  it("reads the stored lore and grouping value", async () => {
    const el = await mount({
      turn_grouping: "party_rows",
      lore: { percent: 40, append_tokens: 500 },
    });
    expect(el._scroll.turn_grouping).toBe("party_rows");
    expect(el._scroll.lore.percent).toBe(40);
    expect(el._scroll.lore.append_tokens).toBe(500);
  });

  it("renders no budget, cache, compression, or preview controls", async () => {
    const el = await mount({});
    const text = labels(el).join(" | ");
    for (const removed of [
      "Compression",
      "Mode",
      "Preset",
      "Rebuild turns",
      "Current turn",
      "Recent rounds",
      "Idle TTL",
      "Death TTL",
      "Prompt cache key",
      "Previous response id",
      "Sample max context window",
    ]) {
      expect(text).not.toContain(removed);
    }
    expect(el.shadowRoot!.querySelector("budget-bar")).toBeNull();
  });

  it("resets lore and grouping through the scroll seed unit", async () => {
    const el = await mount({ lore: { percent: 40 } });
    const reset = [...el.shadowRoot!.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "reset lore & grouping",
    ) as HTMLButtonElement;
    reset.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(apiMock.profile.reimportSeeds).toHaveBeenCalledWith(
      ["scroll"],
      "accept",
      { scroll: ["lore", "turn_grouping", "party_turn_grouping"] },
    );
    expect(profileMock.loadProfile).toHaveBeenCalledTimes(2);
  });

  it("saves only the profile grouping and lore domain", async () => {
    const el = await mount({ lore: { percent: 40 } });
    const scroller = el as unknown as {
      save(): Promise<void>;
      _scroll: EffectiveScroll;
    };
    scroller._scroll = {
      ...scroller._scroll,
      lore: { ...scroller._scroll.lore, transient_percent: 55 },
    };
    await scroller.save();
    expect(profileMock.patchProfile).toHaveBeenCalledTimes(1);
    const patch = profileMock.patchProfile.mock.calls[0][0] as {
      config: {
        scroll: {
          budget?: unknown;
          cache?: unknown;
          lore: { percent: number; transient_percent: number };
        };
      };
      clear?: string[];
    };
    expect(patch.config.scroll.lore.percent).toBe(40);
    expect(patch.config.scroll.lore.transient_percent).toBe(55);
    expect(patch.config.scroll.budget).toBeUndefined();
    expect(patch.config.scroll.cache).toBeUndefined();
    expect(patch.clear).toBeUndefined();
  });

  it("opens the connections pane for connection-owned budget and cache", async () => {
    const el = await mount({});
    let detail = "";
    el.addEventListener("open-generation-pane", (event) => {
      detail = (event as CustomEvent<string>).detail;
    });
    const open = [...el.shadowRoot!.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "open connections",
    ) as HTMLButtonElement;
    open.click();
    expect(detail).toBe("connections");
  });
});
