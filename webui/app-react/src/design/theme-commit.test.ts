import { describe, expect, it } from "vitest";
import { normalizeUiConfig } from "./ui-config";
import type { ThemeEnvelope } from "./ui-config";
import { themeEnvelopeBytes, trimCssToBytes } from "./theme-commit";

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
