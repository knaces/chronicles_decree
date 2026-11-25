// Phase 0 regression: the debug tab writes camelCase, older/server
// payloads may use snake_case. Loading must accept both directions and
// keep the defaults for missing keys.
import { describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({ saveUserConfig: vi.fn(async () => ({})) }));
vi.mock("./profile", () => ({
  loadProfile: vi.fn(async () => ({ name: "User", note: "", config: {} })),
  saveUserConfig: hoisted.saveUserConfig,
  configObject: (profile: { config?: Record<string, unknown> }, key: string) =>
    profile.config?.[key] ?? {},
}));

import { normalizeDebugConfig, updateDebugConfig } from "./debug";

describe("normalizeDebugConfig", () => {
  it("accepts the camelCase round-trip written by the UI", () => {
    expect(
      normalizeDebugConfig({ showPayloadBeforeSend: true, storePayload: true, connectionChecks: false }),
    ).toEqual({ showPayloadBeforeSend: true, storePayload: true, connectionChecks: false });
  });

  it("accepts snake_case payloads from stored config", () => {
    expect(
      normalizeDebugConfig({
        show_payload_before_send: true,
        store_payload: true,
        connection_checks: false,
      }),
    ).toEqual({ showPayloadBeforeSend: true, storePayload: true, connectionChecks: false });
  });

  it("defaults payload preview/storage off and connection checks on", () => {
    expect(normalizeDebugConfig(undefined)).toEqual({
      showPayloadBeforeSend: false,
      storePayload: false,
      connectionChecks: true,
    });
    expect(normalizeDebugConfig("nope")).toEqual({
      showPayloadBeforeSend: false,
      storePayload: false,
      connectionChecks: true,
    });
  });
});

describe("debug write shape", () => {
  it("writes snake_case wire keys", async () => {
    hoisted.saveUserConfig.mockClear();
    await updateDebugConfig({ storePayload: true });
    expect(hoisted.saveUserConfig).toHaveBeenCalledWith({
      debug: {
        show_payload_before_send: false,
        store_payload: true,
        connection_checks: true,
      },
    });
  });
});