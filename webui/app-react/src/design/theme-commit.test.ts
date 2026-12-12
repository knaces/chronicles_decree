import { describe, expect, it, vi } from "vitest";
import { CUSTOM_CSS_POLICY_CAP } from "./custom-css";
import { normalizeUiConfig } from "./ui-config";
import type { ThemeEnvelope } from "./ui-config";
import { saveThemeEnvelope, themeEnvelopeBytes, trimCssToBytes } from "./theme-commit";
import type { RowStatus, RowStore } from "../host/ui-state-row";

const encoder = new TextEncoder();

function bytes(value: string): number {
  return encoder.encode(value).length;
}

function envelopeWith(css: string): ThemeEnvelope {
  return {
    activeId: "default",
    themes: [
      { id: "default", name: "Default", config: normalizeUiConfig({ customCss: css }) },
    ],
  };
}

// Local RowStore double: records every `set` and flips status on the Nth flush.
// The production store and the shared fixtures stay untouched.
function fakeCommitStore(
  statusForFlush: (flushIndex: number) => { status: RowStatus; pending: boolean } = () => ({
    status: "idle",
    pending: false,
  }),
) {
  const state = {
    value: undefined as unknown,
    revision: 0,
    schemaVersion: 1,
    pending: false,
    status: "idle" as RowStatus,
  };
  let flushes = 0;
  const set = vi.fn((next: unknown) => {
    state.value = next;
    state.status = "dirty";
    state.pending = true;
  });
  const flush = vi.fn(async () => {
    flushes += 1;
    const next = statusForFlush(flushes);
    state.status = next.status;
    state.pending = next.pending;
  });
  const store = {
    address: { namespace: "theme", key: "active", scope: "ui" },
    getState: () => ({ ...state }),
    subscribe: () => () => {},
    rehydrate: () => {},
    applyRemote: () => {},
    set,
    patch: vi.fn(),
    flush,
    destroy: () => {},
  } as unknown as RowStore;
  return { store, set, flush };
}

function writtenEnvelope(set: ReturnType<typeof vi.fn>, index: number): ThemeEnvelope {
  return set.mock.calls[index][0] as ThemeEnvelope;
}

describe("themeEnvelopeBytes", () => {
  it("counts UTF-8 bytes, not code units", () => {
    const envelope = envelopeWith(".é{}");
    expect(themeEnvelopeBytes(envelope)).toBe(
      encoder.encode(JSON.stringify(envelope)).length,
    );
  });
});

describe("trimCssToBytes", () => {
  it("returns empty for a zero or negative budget", () => {
    expect(trimCssToBytes(".a{color:red;}", 0)).toBe("");
    expect(trimCssToBytes(".a{color:red;}", -5)).toBe("");
  });

  it("keeps the whole input when it fits exactly", () => {
    const css = ".a{color:red;}";
    expect(trimCssToBytes(css, bytes(css))).toBe(css);
  });

  it("cuts at the last closing brace that fits, never mid-rule", () => {
    const css = ".a{color:red;}.b{color:blue;}";
    const firstRule = ".a{color:red;}";
    expect(trimCssToBytes(css, bytes(firstRule))).toBe(firstRule);
    expect(trimCssToBytes(css, bytes(firstRule) + 3)).toBe(firstRule);
  });

  it("hard-slices when no rule fits", () => {
    const trimmed = trimCssToBytes(".a{color:red;}", 5);
    expect(trimmed).toBe(".a{co");
    expect(bytes(trimmed)).toBeLessThanOrEqual(5);
  });

  it("measures multibyte input and never exceeds the budget", () => {
    expect(trimCssToBytes("éééé", 5)).toBe("éé");
    const css = ".é{color:red;}.b{color:blue;}";
    for (let max = 0; max <= bytes(css); max += 1) {
      expect(bytes(trimCssToBytes(css, max))).toBeLessThanOrEqual(max);
    }
  });
});

describe("saveThemeEnvelope", () => {
  it("writes once and reports success within the cap", async () => {
    const { store, set, flush } = fakeCommitStore();
    const result = await saveThemeEnvelope({ store, envelope: envelopeWith("") });
    expect(result).toEqual({ ok: true });
    expect(set).toHaveBeenCalledTimes(1);
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("trims an oversized stylesheet before the first write", async () => {
    const css = ".x{color:red;}\n".repeat(4000);
    expect(bytes(css)).toBeGreaterThan(CUSTOM_CSS_POLICY_CAP);

    const { store, set } = fakeCommitStore();
    const result = await saveThemeEnvelope({ store, envelope: envelopeWith(css) });
    expect(result).toEqual({ ok: true });
    expect(set).toHaveBeenCalledTimes(1);

    const writtenCss = writtenEnvelope(set, 0).themes[0].config.customCss;
    expect(bytes(writtenCss)).toBeLessThanOrEqual(CUSTOM_CSS_POLICY_CAP);
    expect(writtenCss.endsWith("}")).toBe(true);
  });

  it("halves the stylesheet after an oversize signal and succeeds on retry", async () => {
    const css = ".a{color:red;}.b{color:blue;}";
    const { store, set, flush } = fakeCommitStore((index) =>
      index === 1 ? { status: "stale", pending: false } : { status: "idle", pending: false },
    );
    const result = await saveThemeEnvelope({ store, envelope: envelopeWith(css) });

    expect(result).toEqual({ ok: true });
    expect(set).toHaveBeenCalledTimes(2);
    expect(flush).toHaveBeenCalledTimes(2);
    const retryCss = writtenEnvelope(set, 1).themes[0].config.customCss;
    expect(retryCss).toBe(trimCssToBytes(css, Math.floor(bytes(css) / 2)));
  });

  it("gives up after exactly two writes when the retry is also oversize", async () => {
    const { store, set, flush } = fakeCommitStore(() => ({
      status: "stale",
      pending: false,
    }));
    const result = await saveThemeEnvelope({
      store,
      envelope: envelopeWith(".a{color:red;}"),
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("too-large");
    expect(set).toHaveBeenCalledTimes(2);
    expect(flush).toHaveBeenCalledTimes(2);
    expect(result.envelope).toEqual(writtenEnvelope(set, 1));
  });

  it("does not trim or retry while the write stays pending", async () => {
    const css = ".a{color:red;}";
    const { store, set, flush } = fakeCommitStore(() => ({
      status: "stale",
      pending: true,
    }));
    const result = await saveThemeEnvelope({ store, envelope: envelopeWith(css) });

    expect(result.ok).toBe(false);
    expect(set).toHaveBeenCalledTimes(1);
    expect(flush).toHaveBeenCalledTimes(1);
    expect(writtenEnvelope(set, 0).themes[0].config.customCss).toBe(css);
  });
});
