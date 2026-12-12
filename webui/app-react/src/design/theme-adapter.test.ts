import { describe, expect, it } from "vitest";
import type { MantineTheme } from "@mantine/core";
import {
  accentShades,
  applyUiCssVars,
  buildCssVariablesResolver,
  buildMantineTheme,
  clearUiCssVars,
} from "./theme-adapter";
import { COLOR_SCHEMES, SIZE_PRESETS, normalizeUiConfig } from "./ui-config";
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

describe("accentShades", () => {
  it("mixes to bg on 0-4 and to text on 5-9", () => {
    const shades = accentShades("#7c9cff", "#14161a", "#e6e8ec");
    expect(shades).toHaveLength(10);
    expect(shades[0]).toBe("#14161a");
    expect(shades[4]).toBe("#7c9cff");
    expect(shades[9]).toBe("#e6e8ec");
    for (const shade of shades) expect(shade).toMatch(HEX);
  });

  it("is total for unparseable input", () => {
    const shades = accentShades("rebeccapurple", "", "#fff");
    expect(shades).toHaveLength(10);
    for (const shade of shades) expect(shade).toMatch(HEX);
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
          expect(brand[0]).toBe(palette.bg);
          expect(brand[4]).toBe(palette.accent);
          expect(brand[9]).toBe(palette.text);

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
});
