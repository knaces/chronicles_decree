// Pure projection of one normalized UiConfig onto Mantine and onto `--ui-*`
// (ui-foundation.md F-01, 6.3). Two projections of one object so they cannot
// drift: the Mantine theme/resolver never carry a literal color, only
// `var(--ui-*)` references written by applyUiCssVars.

import type { CSSVariablesResolver, MantineThemeOverride } from "@mantine/core";
import { SIZE_PRESETS } from "./ui-config";
import type { UiConfig } from "./ui-config";

export type ColorShades = [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
];

interface Rgb {
  r: number;
  g: number;
  b: number;
}

const BLACK: Rgb = { r: 0, g: 0, b: 0 };
const WHITE: Rgb = { r: 255, g: 255, b: 255 };

/** Test hook and token writer both read this element. */
export const UI_TOKENS_STYLE_ID = "ui-tokens";
export const UI_CONTRAST_ATTRIBUTE = "data-ui-contrast";

const COMPONENT_SIZES = [
  "Button",
  "ActionIcon",
  "TextInput",
  "Textarea",
  "Select",
  "Menu",
  "Tabs",
  "Tooltip",
  "Badge",
  "Pagination",
  "Table",
  "Modal",
  "Drawer",
] as const;

function parseHex(value: string): Rgb | null {
  const match = /^#([0-9a-f]{6})$/i.exec(value.trim());
  if (!match) return null;
  const numeric = Number.parseInt(match[1], 16);
  return { r: (numeric >> 16) & 0xff, g: (numeric >> 8) & 0xff, b: numeric & 0xff };
}

function toHex(rgb: Rgb): string {
  const channel = (value: number) => value.toString(16).padStart(2, "0");
  return `#${channel(rgb.r)}${channel(rgb.g)}${channel(rgb.b)}`;
}

/** sRGB linear interpolation from `from` to `to` at `t` in 0..1. */
function mix(from: Rgb, to: Rgb, t: number): string {
  const channel = (a: number, b: number) => Math.round(a + (b - a) * t);
  return toHex({ r: channel(from.r, to.r), g: channel(from.g, to.g), b: channel(from.b, to.b) });
}

/**
 * Ten shades for `theme.colors.brand` (and the semantic tuples): 0 = bg,
 * 4 = accent, 9 = text. Indices 0-4 mix the accent toward bg, 5-9 toward text.
 * Total: an unparseable hex degrades to black instead of throwing.
 */
export function accentShades(accent: string, bg: string, text: string): ColorShades {
  const accentRgb = parseHex(accent) ?? BLACK;
  const bgRgb = parseHex(bg) ?? BLACK;
  const textRgb = parseHex(text) ?? WHITE;
  const shades: string[] = [];
  for (let index = 0; index < 5; index += 1) {
    shades.push(mix(accentRgb, bgRgb, (4 - index) / 4));
  }
  for (let index = 5; index < 10; index += 1) {
    shades.push(mix(accentRgb, textRgb, (index - 4) / 5));
  }
  return shades as ColorShades;
}

function accentSoft(accent: string): string {
  const rgb = parseHex(accent) ?? BLACK;
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.12)`;
}

function px(value: number): string {
  return `${Math.round(value)}px`;
}

function trimNumber(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

export function buildMantineTheme(config: UiConfig): MantineThemeOverride {
  const palette = config.colors;
  const preset = SIZE_PRESETS[config.sizePreset];
  const factor = config.spacing * preset.spacingFactor;
  const rem = (value: number) => `${trimNumber(value * factor)}rem`;
  const body = config.fontBody;
  const radiusSm = config.radius * 0.67;
  const radiusLg = config.radius * 1.33;

  const components: Record<string, { defaultProps: { size: string } }> = {};
  for (const name of COMPONENT_SIZES) {
    components[name] = { defaultProps: { size: preset.size } };
  }

  return {
    colors: {
      brand: accentShades(palette.accent, palette.bg, palette.text),
      red: accentShades(palette.danger, palette.bg, palette.text),
      green: accentShades(palette.success, palette.bg, palette.text),
      yellow: accentShades(palette.dialogue, palette.bg, palette.text),
    },
    primaryColor: "brand",
    primaryShade: { light: 6, dark: 5 },
    fontFamily: '"Segoe UI", system-ui, sans-serif',
    fontSizes: {
      xs: px(body - 3),
      sm: px(body - 2),
      md: px(body),
      lg: px(body + 1),
      xl: px(body + 3),
    },
    lineHeights: config.lineHeight > 0 ? { md: trimNumber(config.lineHeight) } : {},
    spacing: {
      xs: rem(0.5),
      sm: rem(0.75),
      md: rem(1),
      lg: rem(1.5),
      xl: rem(2),
    },
    radius: {
      sm: px(radiusSm),
      md: px(config.radius),
      lg: px(radiusLg),
    },
    defaultRadius: "md",
    other: {
      surface0: palette.bg,
      surface1: palette.panel,
      surface2: palette.panelRaised,
      accentSoft: accentSoft(palette.accent),
      danger: palette.danger,
      success: palette.success,
      dialogue: palette.dialogue,
      action: palette.action === "" ? palette.muted : palette.action,
    },
    components,
  };
}

/**
 * Maps only the documented Mantine names onto the `--ui-*` aliases; every other
 * `--ui-*` value is written by applyUiCssVars. Values are references, so the
 * resolved scheme never changes them.
 */
export function buildCssVariablesResolver(_config: UiConfig): CSSVariablesResolver {
  return () => ({
    variables: {
      "--mantine-color-body": "var(--ui-bg)",
      "--mantine-color-default": "var(--ui-panel-raised)",
      "--mantine-color-default-border": "var(--ui-border)",
      "--mantine-color-text": "var(--ui-text)",
      "--mantine-color-dimmed": "var(--ui-muted)",
      "--mantine-primary-color-filled": "var(--ui-accent)",
    },
    light: {},
    dark: {},
  });
}

function tokenBlock(config: UiConfig): string {
  const palette = config.colors;
  const preset = SIZE_PRESETS[config.sizePreset];
  const factor = config.spacing * preset.spacingFactor;
  // Same rounding as the Lit app: 4/8/12/16/24 px scaled, never below 1.
  const space = (base: number) => `${Math.max(1, Math.round(base * factor))}px`;
  const body = config.fontBody;
  const lines: Array<[string, string]> = [
    ["--ui-bg", palette.bg],
    ["--ui-panel", palette.panel],
    ["--ui-panel-raised", palette.panelRaised],
    ["--ui-border", palette.border],
    ["--ui-border-strong", palette.borderStrong],
    ["--ui-text", palette.text],
    ["--ui-muted", palette.muted],
    ["--ui-accent", palette.accent],
    ["--ui-accent-soft", accentSoft(palette.accent)],
    ["--ui-danger", palette.danger],
    ["--ui-success", palette.success],
    ["--ui-dialogue", palette.dialogue],
    ["--ui-action", palette.action === "" ? "var(--ui-muted)" : palette.action],
    ["--ui-font-body", px(body)],
    ["--ui-font-label", px(Math.max(10, body - 2))],
    ["--ui-font-hint", px(Math.max(9, body - 3))],
    ["--ui-font-title", px(body + 1)],
    ["--ui-font-chat", px(config.fontChat)],
    ["--ui-line-height", config.lineHeight > 0 ? trimNumber(config.lineHeight) : "normal"],
    ["--ui-space-1", space(4)],
    ["--ui-space-2", space(8)],
    ["--ui-space-3", space(12)],
    ["--ui-space-4", space(16)],
    ["--ui-space-5", space(24)],
    ["--ui-radius-sm", px(config.radius * 0.67)],
    ["--ui-radius-md", px(config.radius)],
    ["--ui-radius-lg", px(config.radius * 1.33)],
  ];
  const declarations = lines.map(([name, value]) => `  ${name}: ${value};`).join("\n");
  return `:root {\n${declarations}\n}\n`;
}

function ensureStyle(doc: Document, id: string): HTMLStyleElement {
  const existing = doc.getElementById(id);
  if (existing) return existing as HTMLStyleElement;
  const style = doc.createElement("style");
  style.id = id;
  doc.head.appendChild(style);
  return style;
}

/** Writes the single `<style id="ui-tokens">` block; also owns the contrast flag. */
export function applyUiCssVars(config: UiConfig, doc: Document = document): void {
  ensureStyle(doc, UI_TOKENS_STYLE_ID).textContent = tokenBlock(config);
  if (config.colorScheme === "contrast") {
    doc.documentElement.setAttribute(UI_CONTRAST_ATTRIBUTE, "true");
  } else {
    doc.documentElement.removeAttribute(UI_CONTRAST_ATTRIBUTE);
  }
}

export function clearUiCssVars(doc: Document = document): void {
  doc.getElementById(UI_TOKENS_STYLE_ID)?.remove();
  doc.documentElement.removeAttribute(UI_CONTRAST_ATTRIBUTE);
}
