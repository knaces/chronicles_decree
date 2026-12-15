import { describe, expect, it } from "vitest";
import type { MantineTheme } from "@mantine/core";
import { generateColors } from "@mantine/colors-generator";
import {
  accentShades,
  applyUiCssVars,
  buildCssVariablesResolver,
  buildMantineTheme,
  clearUiCssVars,
} from "./theme-adapter";
import { COLOR_SCHEMES, SHIPPED_PALETTES, SIZE_PRESETS, normalizeUiConfig } from "./ui-config";
import type { SizePreset } from "./ui-config";

const PRESETS: SizePreset[] = ["compact", "comfortable", "spacious"];

const FONT_EXTREMES = [
  { label: "small", fontBody: 11, fontChat: 11, lineHeight: 0 },
  { label: "large", fontBody: 22, fontChat: 28, lineHeight: 2.2 },
];

const HEX = /^#[0-9a-f]{6}$/;

interface FakeStyle {
  id: string;
  textContent: string;
  remove(): void;
}

function fakeDoc() {
  const nodes = new Map<string, FakeStyle>();
  const attributes = new Map<string, string>();
  const doc = {
    head: {
      appendChild(node: FakeStyle) {
        nodes.set(node.id, node);
      },
    },
    createElement(): FakeStyle {
      return {
        id: "",
        textContent: "",
        remove() {
          nodes.delete(this.id);
        },
      };
    },
    getElementById(id: string): FakeStyle | null {
      return nodes.get(id) ?? null;
    },
    documentElement: {
      setAttribute(name: string, value: string) {
        attributes.set(name, value);
      },
      removeAttribute(name: string) {
        attributes.delete(name);
      },
    },
  };
  return { doc: doc as unknown as Document, nodes, attributes };
}

function expectNoUndefined(value: unknown, path = "theme"): void {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => expectNoUndefined(entry, `${path}[${index}]`));
    return;
  }
  if (typeof value !== "object" || value === null) return;
  for (const [key, entry] of Object.entries(value)) {
    expect(entry, `${path}.${key} is undefined`).not.toBeUndefined();
    expectNoUndefined(entry, `${path}.${key}`);
  }
}

function remOf(value: number, factor: number): string {
  return `${String(Math.round(value * factor * 1000) / 1000)}rem`;
}

/** Rec. 709 luminance; enough to order an opaque hex ramp. */
function luma(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Indices `primaryShade` fills per scheme; one ramp serves both schemes. */
const PINNED = new Set([5, 6]);

/** Pinned indices are the accent; every other shade is the library ramp. */
function expectPinnedRamp(ramp: readonly string[], accent: string): void {
  const library = generateColors(accent);
  expect(ramp).toHaveLength(10);
  for (let index = 0; index < 10; index += 1) {
    expect(ramp[index], `shade ${index}`).toBe(PINNED.has(index) ? accent : library[index]);
  }
}

describe("accentShades", () => {
  it("pins the primary shades to the accent and takes the rest from the library", () => {
    const shades = accentShades("#7c9cff");
    expectPinnedRamp(shades, "#7c9cff");
    expect(shades[5]).toBe("#7c9cff");
    expect(shades[6]).toBe("#7c9cff");
    for (const shade of shades) expect(shade).toMatch(HEX);
  });

  it("runs lightest to darkest outside the pinned primary shades", () => {
    const ramp = accentShades(SHIPPED_PALETTES.dark.accent).map(luma);
    expect(ramp[0]).toBe(Math.max(...ramp));
    expect(ramp[9]).toBe(Math.min(...ramp));
    for (let index = 1; index < ramp.length; index += 1) {
      if (PINNED.has(index) || PINNED.has(index - 1)) continue;
      expect(ramp[index], `shade ${index}`).toBeLessThanOrEqual(ramp[index - 1]);
    }
  });

  it("accepts upper-case hex and falls back to the shipped default ramp", () => {
    expect(accentShades("#7C9CFF")).toEqual(accentShades("#7c9cff"));
    for (const input of ["", "rebeccapurple", "#abc", "#7c9cff00", "var(--ui-accent)"]) {
      expectPinnedRamp(accentShades(input), SHIPPED_PALETTES.dark.accent);
    }
  });
});

describe("buildMantineTheme matrix", () => {
  for (const scheme of COLOR_SCHEMES) {
    for (const preset of PRESETS) {
      for (const extreme of FONT_EXTREMES) {
        it(`projects ${scheme}/${preset}/${extreme.label}`, () => {
          const config = normalizeUiConfig({
            colorScheme: scheme,
            sizePreset: preset,
            fontBody: extreme.fontBody,
            fontChat: extreme.fontChat,
            lineHeight: extreme.lineHeight,
          });
          const palette = config.colors;
          const theme = buildMantineTheme(config);
          const brand = theme.colors?.brand as unknown as string[];

          expect(brand).toHaveLength(10);
          for (const shade of brand) expect(shade).toMatch(HEX);
          expectPinnedRamp(brand, palette.accent);

          expect(theme.primaryColor).toBe("brand");
          expect(theme.primaryShade).toEqual({ light: 6, dark: 5 });
          expect(theme.fontFamily).toBe('"Segoe UI", system-ui, sans-serif');

          const body = extreme.fontBody;
          expect(theme.fontSizes).toEqual({
            xs: `${body - 3}px`,
            sm: `${body - 2}px`,
            md: `${body}px`,
            lg: `${body + 1}px`,
            xl: `${body + 3}px`,
          });

          const factor = config.spacing * SIZE_PRESETS[preset].spacingFactor;
          expect(theme.spacing).toEqual({
            xs: remOf(0.5, factor),
            sm: remOf(0.75, factor),
            md: remOf(1, factor),
            lg: remOf(1.5, factor),
            xl: remOf(2, factor),
          });

          expect(theme.radius).toEqual({
            sm: `${Math.round(config.radius * 0.67)}px`,
            md: `${config.radius}px`,
            lg: `${Math.round(config.radius * 1.33)}px`,
          });
          expect(theme.defaultRadius).toBe("md");

          expect(theme.lineHeights).toEqual(
            extreme.lineHeight > 0 ? { md: String(extreme.lineHeight) } : {},
          );

          expect(theme.other?.surface0).toBe(palette.bg);
          expect(theme.other?.surface1).toBe(palette.panel);
          expect(theme.other?.surface2).toBe(palette.panelRaised);
          expect(theme.other?.danger).toBe(palette.danger);
          expect(theme.other?.success).toBe(palette.success);
          expect(theme.other?.dialogue).toBe(palette.dialogue);
          expect(theme.other?.action).toBe(
            palette.action === "" ? palette.muted : palette.action,
          );
          expect(theme.other?.accentSoft).toMatch(/^rgba\(\d+, \d+, \d+, 0\.12\)$/);

          expect(theme.components?.Button?.defaultProps?.size).toBe(
            SIZE_PRESETS[preset].size,
          );
          for (const name of ["Menu", "Tabs", "Tooltip", "Drawer", "Modal", "Table"]) {
            expect(theme.components?.[name]?.defaultProps?.size).toBe(SIZE_PRESETS[preset].size);
          }

          expectNoUndefined(theme);
        });
      }
    }
  }
});

describe("primary shade pin", () => {
  it("fills light and dark from the chosen accent", () => {
    for (const scheme of ["light", "dark"] as const) {
      const config = normalizeUiConfig({ colorScheme: scheme });
      const theme = buildMantineTheme(config);
      const primary = theme.primaryShade as { light: number; dark: number };
      const index = primary[scheme];

      expect(index).toBe(scheme === "light" ? 6 : 5);
      expect((theme.colors?.brand as unknown as string[])[index]).toBe(config.colors.accent);
    }
  });
});

describe("semantic tuples", () => {
  it("gives every semantic accent its own pinned library ramp", () => {
    const config = normalizeUiConfig({});
    const palette = config.colors;
    const colors = buildMantineTheme(config).colors ?? {};
    const seeds: Record<string, string> = {
      brand: palette.accent,
      red: palette.danger,
      green: palette.success,
      yellow: palette.dialogue,
    };
    for (const [name, seed] of Object.entries(seeds)) {
      expectPinnedRamp(colors[name] ?? [], seed);
    }
  });
});

describe("buildCssVariablesResolver", () => {
  it("maps only the documented Mantine names", () => {
    const resolver = buildCssVariablesResolver(normalizeUiConfig({}));
    const result = resolver({} as MantineTheme);

    expect(Object.keys(result.variables).sort()).toEqual(
      [
        "--mantine-color-body",
        "--mantine-color-default",
        "--mantine-color-default-border",
        "--mantine-color-dimmed",
        "--mantine-color-text",
        "--mantine-primary-color-filled",
      ].sort(),
    );
    expect(result.variables["--mantine-color-body"]).toBe("var(--ui-bg)");
    expect(result.variables["--mantine-color-default"]).toBe("var(--ui-panel-raised)");
    expect(result.variables["--mantine-color-default-border"]).toBe("var(--ui-border)");
    expect(result.variables["--mantine-color-text"]).toBe("var(--ui-text)");
    expect(result.variables["--mantine-color-dimmed"]).toBe("var(--ui-muted)");
    expect(result.variables["--mantine-primary-color-filled"]).toBe("var(--ui-accent)");
    expect(result.light).toEqual({});
    expect(result.dark).toEqual({});
  });
});

describe("applyUiCssVars", () => {
  it("writes one :root token block and flips the contrast flag", () => {
    const { doc, nodes, attributes } = fakeDoc();
    const contrast = normalizeUiConfig({
      colorScheme: "contrast",
      fontBody: 18,
      fontChat: 20,
    });
    applyUiCssVars(contrast, doc);

    const text = nodes.get("ui-tokens")?.textContent ?? "";
    expect(text.startsWith(":root {")).toBe(true);
    expect(text).toContain("--ui-bg: #000000;");
    expect(text).toContain("--ui-font-body: 18px;");
    expect(text).toContain("--ui-font-label: 16px;");
    expect(text).toContain("--ui-font-hint: 15px;");
    expect(text).toContain("--ui-font-title: 19px;");
    expect(text).toContain("--ui-font-chat: 20px;");
    expect(text).toContain("--ui-line-height: normal;");
    expect(text).toContain("--ui-space-1: 4px;");
    expect(text).toContain("--ui-space-5: 24px;");
    expect(text).toContain("--ui-radius-md: 6px;");
    expect(text).toContain("--ui-action: #ffffff;");
    expect(attributes.get("data-ui-contrast")).toBe("true");

    applyUiCssVars(normalizeUiConfig({ colorScheme: "dark" }), doc);
    expect(attributes.has("data-ui-contrast")).toBe(false);
    expect(nodes.get("ui-tokens")?.textContent).toContain("--ui-bg: #14161a;");
    expect(nodes.size).toBe(1);

    clearUiCssVars(doc);
    expect(nodes.size).toBe(0);
    expect(attributes.size).toBe(0);
  });

  it("scales spacing and line height from the config", () => {
    const { doc, nodes } = fakeDoc();
    applyUiCssVars(
      normalizeUiConfig({ sizePreset: "compact", spacing: 1.2, lineHeight: 1.7 }),
      doc,
    );
    const text = nodes.get("ui-tokens")?.textContent ?? "";
    // 4 * 1.2 * 0.85 = 4.08 -> 4px; 24 * 1.2 * 0.85 = 24.48 -> 24px
    expect(text).toContain("--ui-space-1: 4px;");
    expect(text).toContain("--ui-space-5: 24px;");
    expect(text).toContain("--ui-line-height: 1.7;");
  });

  it("falls back to the muted token when the palette action is empty", () => {
    const { doc, nodes } = fakeDoc();
    applyUiCssVars(normalizeUiConfig({ colorScheme: "light" }), doc);
    expect(nodes.get("ui-tokens")?.textContent).toContain("--ui-action: var(--ui-muted);");
  });

  it("keeps the soft token a 12% wash, defaulting to the shipped accent", () => {
    const { doc, nodes } = fakeDoc();
    const config = normalizeUiConfig({});
    config.palettes.dark.accent = "not-a-color";
    applyUiCssVars(config, doc);
    expect(nodes.get("ui-tokens")?.textContent).toContain(
      "--ui-accent-soft: rgba(124, 156, 255, 0.12);",
    );
  });
});
