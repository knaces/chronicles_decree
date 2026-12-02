// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.hoisted(() => ({
  scroll: { preview: vi.fn(async () => null) },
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

beforeEach(() => {
  apiMock.scroll.preview.mockReset();
  apiMock.scroll.preview.mockResolvedValue(null);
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
  it("reads the stored scroll value, not the shipped file", async () => {
    const el = await mount({
      turn_grouping: "party_rows",
      budget: { recent_rounds: 8 },
    });
    expect(el._scroll.turn_grouping).toBe("party_rows");
    expect(el._scroll.budget.recent_rounds).toBe(8);
  });

  it("resets the budget through the scroll seed unit", async () => {
    const el = await mount({ budget: { recent_rounds: 8 } });
    const reset = [...el.shadowRoot!.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "reset budget",
    ) as HTMLButtonElement;
    reset.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(apiMock.profile.reimportSeeds).toHaveBeenCalledWith(
      ["scroll"],
      "accept",
      { scroll: ["budget"] },
    );
    expect(profileMock.loadProfile).toHaveBeenCalledTimes(2);
  });

  it("saves the full scroll object and clears removed shares", async () => {
    const el = await mount({ budget: { shares: { verbatim: 0.5 } } });
    const scroller = el as unknown as {
      setShare(key: string, percent: number | null): void;
      save(): Promise<void>;
      _scroll: EffectiveScroll;
    };
    scroller.setShare("verbatim", null);
    await scroller.save();
    expect(profileMock.patchProfile).toHaveBeenCalledTimes(1);
    const patch = profileMock.patchProfile.mock.calls[0][0] as {
      config: { scroll: { budget: { shares: Record<string, number> } } };
      clear: string[];
    };
    expect(patch.config.scroll.budget.shares.verbatim).toBeUndefined();
    expect(patch.clear).toEqual(["budget.shares.verbatim"]);
  });
});
