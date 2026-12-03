import { describe, expect, it } from "vitest";
import {
  connectionScrollDefaults,
  connectionScrollPayload,
  effectiveConnectionScroll,
  sharePercent,
  summaryPercent,
} from "./connection-scroll";
import type { ConnectionScrollSettings } from "../api/types";

const shipped: ConnectionScrollSettings = {
  budget: {
    mode: "simple",
    preset: "balanced",
    rebuild_turns: 0,
    current_turn_tokens: 0,
    current_turn_percent: 5,
    recent_rounds: 4,
    ramp_min: 8192,
    ramp_max: 65536,
  },
  cache: {
    ttl_secs: 86400,
    death_secs: 604800,
    previous_response_id: "auto",
    prompt_cache_key: "auto",
  },
};

describe("connection scroll state", () => {
  it("prefills from the shipped connection block", () => {
    const value = connectionScrollDefaults(shipped);
    expect(value.budget.mode).toBe("simple");
    expect(value.budget.recent_rounds).toBe(4);
    expect(value.cache.ttl_secs).toBe(86400);
  });

  it("overlays stored leaves on the shipped block", () => {
    const value = effectiveConnectionScroll(
      {
        budget: { mode: "advanced", preset: "traditional", recent_rounds: 9 },
        cache: { ttl_secs: 60, prompt_cache_key: "off" },
      },
      shipped,
    );
    expect(value.budget.mode).toBe("advanced");
    expect(value.budget.preset).toBe("traditional");
    expect(value.budget.recent_rounds).toBe(9);
    expect(value.budget.ramp_min).toBe(8192);
    expect(value.cache.ttl_secs).toBe(60);
    expect(value.cache.death_secs).toBe(604800);
    expect(value.cache.prompt_cache_key).toBe("off");
    expect(value.cache.previous_response_id).toBe("auto");
  });

  it("normalizes out-of-range shares and numbers", () => {
    const value = effectiveConnectionScroll(
      {
        budget: {
          rebuild_turns: 999,
          shares: { verbatim: 1.5, reserved: -0.2, compression: 0.2 },
        },
        cache: { death_secs: -3 },
      },
      shipped,
    );
    expect(value.budget.rebuild_turns).toBe(256);
    expect(value.budget.shares).toEqual({ verbatim: 1, reserved: 0, compression: 0.2 });
    expect(value.cache.death_secs).toBe(0);
  });

  it("builds the stored payload from the effective draft", () => {
    const value = effectiveConnectionScroll(
      { budget: { mode: "advanced", shares: { summary: 0 } } },
      shipped,
    );
    const payload = connectionScrollPayload(value);
    expect(payload.budget?.mode).toBe("advanced");
    expect(payload.budget?.shares).toEqual({ summary: 0 });
    expect(payload.cache?.ttl_secs).toBe(86400);
  });

  it("renders share and summary percentages", () => {
    expect(sharePercent(0.55)).toBe("55");
    expect(sharePercent(undefined)).toBe("");
    expect(summaryPercent({ shares: { reserved: 0.15, verbatim: 0.55, compression: 0.2 } })).toBe(10);
    expect(summaryPercent({ shares: { reserved: 0.8, verbatim: 0.5 } })).toBe(0);
  });
});
