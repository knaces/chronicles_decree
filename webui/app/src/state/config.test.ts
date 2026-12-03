import { beforeEach, describe, expect, it, vi } from "vitest";

const { profileMock } = vi.hoisted(() => ({
  profileMock: vi.fn(),
}));

vi.mock("./profile", () => ({
  loadProfile: profileMock,
  saveUserConfig: vi.fn(),
}));

import { loadCompressorConfig } from "./config";
import { defaultCompressorConfig } from "./compressor";

describe("loadCompressorConfig", () => {
  beforeEach(() => {
    profileMock.mockReset();
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
  });

  it("reads the seeded profile compressor values", async () => {
    profileMock.mockResolvedValue({
      config: {
        compressor: {
          enabled: true,
          profile: "light",
          rate: 0.7,
          keepTurns: 4,
          chunkSize: 512,
          model: "seed/model",
        },
      },
    });
    const cfg = await loadCompressorConfig();
    expect(cfg.profile).toBe("light");
    expect(cfg.rate).toBe(0.8);
    expect(cfg.keepTurns).toBe(4);
    expect(cfg.chunkSize).toBe(512);
    expect(cfg.model).toBe("seed/model");
  });

  it("treats a legacy stored rate with no profile as Custom", async () => {
    profileMock.mockResolvedValue({ config: { compressor: { rate: 0.9 } } });
    const cfg = await loadCompressorConfig();
    expect(cfg.profile).toBe("custom");
    expect(cfg.rate).toBe(0.9);
    expect(cfg.enabled).toBe(true);
  });

  it("uses the Custom rate only for the Custom profile", async () => {
    profileMock.mockResolvedValue({
      config: { compressor: { profile: "strong", rate: 0.9 } },
    });
    const cfg = await loadCompressorConfig();
    expect(cfg.profile).toBe("strong");
    expect(cfg.rate).toBe(0.5);
  });

  it("keeps Off zeroed while leaving the worker switch stored", async () => {
    profileMock.mockResolvedValue({
      config: { compressor: { enabled: true, profile: "off", rate: 0.9 } },
    });
    const cfg = await loadCompressorConfig();
    expect(cfg.profile).toBe("off");
    expect(cfg.rate).toBe(0);
    expect(cfg.enabled).toBe(true);
  });

  it("falls back to code defaults for a pre-seed profile", async () => {
    profileMock.mockResolvedValue({ config: {} });
    const cfg = await loadCompressorConfig();
    expect(cfg).toEqual(defaultCompressorConfig);
  });
});
