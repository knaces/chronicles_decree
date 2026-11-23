import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./viewport", () => ({ isNarrowLayout: vi.fn(() => false) }));

import { rails } from "./rails";
import { isNarrowLayout } from "./viewport";

describe("rail state", () => {
  beforeEach(() => {
    rails.reset();
    vi.mocked(isNarrowLayout).mockReturnValue(false);
  });

  it("allows one drawer at a time on a narrow layout", () => {
    vi.mocked(isNarrowLayout).mockReturnValue(true);
    rails.toggleActivity();
    expect(rails.snapshot).toEqual({ partyOpen: false, activityOpen: true, mediaCollapsed: false });
    rails.toggleParty();
    expect(rails.snapshot).toEqual({ partyOpen: true, activityOpen: false, mediaCollapsed: false });
  });

  it("keeps both rails independent on a wide layout", () => {
    rails.toggleActivity();
    rails.toggleParty();
    expect(rails.snapshot.partyOpen).toBe(false);
    expect(rails.snapshot.activityOpen).toBe(true);
  });

  it("restores the docked rail after a child window", () => {
    rails.beforePartyWindow();
    expect(rails.snapshot.partyOpen).toBe(false);
    rails.afterPartyWindow();
    expect(rails.snapshot.partyOpen).toBe(true);

    rails.beforeMediaWindow();
    expect(rails.snapshot.mediaCollapsed).toBe(true);
    rails.afterMediaWindow();
    expect(rails.snapshot.mediaCollapsed).toBe(false);
  });

  it("closes both drawers together", () => {
    rails.toggleParty();
    rails.toggleActivity();
    rails.close();
    expect(rails.snapshot.partyOpen).toBe(false);
    expect(rails.snapshot.activityOpen).toBe(false);
  });
});
