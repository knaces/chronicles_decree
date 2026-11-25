import { beforeEach, describe, expect, it, vi } from "vitest";

const { profileMock, effectiveMock, defaultsMock } = vi.hoisted(() => ({
  profileMock: vi.fn(),
  effectiveMock: vi.fn(),
  defaultsMock: vi.fn(),
}));

vi.mock("./profile", () => ({
  loadProfile: profileMock,
  saveUserConfig: vi.fn(),
}));
vi.mock("../api/client", () => ({
  api: {
    defaults: { get: defaultsMock },
    profile: { effective: effectiveMock },
  },
}));

import { invalidateEffectiveConfig } from "./effective";
import { loadCompressorConfig } from "./config";

describe("loadCompressorConfig", () => {
  beforeEach(() => {
    profileMock.mockReset();
    effectiveMock.mockReset();
    defaultsMock.mockReset();
    defaultsMock.mockResolvedValue({ app: {} });
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    invalidateEffectiveConfig();
  });

  it("takes the keep rate from the server's effective compression topic", async () => {
    profileMock.mockResolvedValue({ config: { compressor: { rate: 0.9 } } });
    effectiveMock.mockResolvedValue({ compression: { level: "middle", keep_rate: 0.65 } });
    const cfg = await loadCompressorConfig();
    expect(cfg.rate).toBe(0.65);
    expect(cfg.enabled).toBe(true);
  });

  it("disables the worker when the level resolves to a zero keep rate", async () => {
    profileMock.mockResolvedValue({ config: {} });
    effectiveMock.mockResolvedValue({ compression: { level: "off", keep_rate: 0 } });
    const cfg = await loadCompressorConfig();
    expect(cfg.enabled).toBe(false);
  });

  it("keeps the stored rate when no level is present", async () => {
    profileMock.mockResolvedValue({ config: { compressor: { rate: 0.9 } } });
    effectiveMock.mockResolvedValue({ compression: { level: "", keep_rate: 0 } });
    const cfg = await loadCompressorConfig();
    expect(cfg.rate).toBe(0.9);
    expect(cfg.enabled).toBe(true);
  });
});
