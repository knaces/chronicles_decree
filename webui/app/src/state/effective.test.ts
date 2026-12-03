import { beforeEach, describe, expect, it, vi } from "vitest";

const { effectiveMock } = vi.hoisted(() => ({ effectiveMock: vi.fn() }));

vi.mock("../api/client", () => ({
  api: { profile: { effective: effectiveMock } },
}));

import type { EffectiveConfig } from "../api/types";
import {
  cachedEffectiveConfig,
  invalidateEffectiveConfig,
  loadEffectiveConfig,
} from "./effective";

function config(keepRate: number): EffectiveConfig {
  return {
    image: {},
    history: {},
    party: {},
    scroll: {},
    compression: { profile: "balanced", keep_rate: keepRate },
    seeds: [],
  } as unknown as EffectiveConfig;
}

describe("loadEffectiveConfig", () => {
  beforeEach(() => {
    effectiveMock.mockReset();
    invalidateEffectiveConfig();
  });

  it("fetches once and serves the cache", async () => {
    effectiveMock.mockResolvedValue(config(0.65));
    const first = await loadEffectiveConfig();
    const second = await loadEffectiveConfig();
    expect(first).toBe(second);
    expect(effectiveMock).toHaveBeenCalledTimes(1);
    expect(cachedEffectiveConfig()).toBe(first);
  });

  it("shares one in-flight request", async () => {
    effectiveMock.mockResolvedValue(config(0.65));
    const [a, b] = await Promise.all([loadEffectiveConfig(), loadEffectiveConfig()]);
    expect(a).toBe(b);
    expect(effectiveMock).toHaveBeenCalledTimes(1);
  });

  it("refetches after invalidation and on force", async () => {
    effectiveMock.mockResolvedValue(config(0.65));
    await loadEffectiveConfig();
    invalidateEffectiveConfig();
    expect(cachedEffectiveConfig()).toBeNull();
    await loadEffectiveConfig();
    await loadEffectiveConfig(true);
    expect(effectiveMock).toHaveBeenCalledTimes(3);
  });
});
