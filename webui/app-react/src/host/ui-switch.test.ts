import { afterEach, describe, expect, it, vi } from "vitest";
import { switchUi } from "./ui-switch";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("switchUi", () => {
  it("navigates to the target root when no location or chat exists", async () => {
    const assign = vi.fn();
    await expect(switchUi("classic", { assign })).resolves.toBe(true);
    expect(assign).toHaveBeenCalledWith("/classic/");
  });

  it("rejects an invalid ui id without navigating", async () => {
    const assign = vi.fn();
    await expect(switchUi("Bad!", { assign })).resolves.toBe(false);
    expect(assign).not.toHaveBeenCalled();
  });

  it("preserves non-UI params, the hash, and the existing chat while dropping UI params", async () => {
    const assign = vi.fn();
    await expect(
      switchUi("theme-b", {
        assign,
        search: "?keep=yes&window=chat-history&tab=regex&turn=3&landing=1&chat=5",
        hash: "#notes",
      }),
    ).resolves.toBe(true);
    expect(assign).toHaveBeenCalledWith("/theme-b/?keep=yes&chat=5#notes");
  });

  it("uses the supplied chat id over the query chat and keeps the order deterministic", async () => {
    const assign = vi.fn();
    await expect(
      switchUi("theme-b", {
        assign,
        search: "?chat=5&keep=yes&window=foo",
        hash: "#notes",
        chatId: 7,
      }),
    ).resolves.toBe(true);
    expect(assign).toHaveBeenCalledWith("/theme-b/?keep=yes&chat=7#notes");
  });

  it("adds the supplied chat id when the location has no chat", async () => {
    const assign = vi.fn();
    await expect(
      switchUi("classic", { assign, search: "", hash: "", chatId: "42" }),
    ).resolves.toBe(true);
    expect(assign).toHaveBeenCalledWith("/classic/?chat=42");
  });

  it("reads the current location when no test seam is supplied", async () => {
    vi.stubGlobal("location", { search: "?chat=3&window=party", hash: "#h" });
    const assign = vi.fn();
    await expect(switchUi("classic", { assign })).resolves.toBe(true);
    expect(assign).toHaveBeenCalledWith("/classic/?chat=3#h");
  });

  it("never navigates when the guard returns false or throws", async () => {
    const refused = vi.fn();
    await expect(
      switchUi("classic", { assign: refused, guard: async () => false }),
    ).resolves.toBe(false);
    expect(refused).not.toHaveBeenCalled();

    const thrown = vi.fn();
    await expect(
      switchUi("classic", {
        assign: thrown,
        guard: async () => {
          throw new Error("guard failed");
        },
      }),
    ).resolves.toBe(false);
    expect(thrown).not.toHaveBeenCalled();
  });

  it("navigates once the guard allows the switch", async () => {
    const assign = vi.fn();
    await expect(
      switchUi("classic", { assign, guard: async () => true, search: "", hash: "" }),
    ).resolves.toBe(true);
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith("/classic/");
  });
});
