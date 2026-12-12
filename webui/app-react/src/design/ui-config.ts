// The `theme/active` row value (ui-foundation.md 6.1): a named-theme envelope.
// This module is the only normalizer, so every reader gets a total UiConfig and
// a missing or partial value falls back to the shipped presets with a named
// reason. Nothing here writes a row; a missing row renders defaults for free.

export type ColorScheme = "light" | "dark" | "contrast";
export type SizePreset = "compact" | "comfortable" | "spacious";

export interface Palette {
  bg: string;
  panel: string;
  panelRaised: string;
  border: string;
  borderStrong: string;
  text: string;
  muted: string;
  accent: string;
  danger: string;
  success: string;
  dialogue: string;
  action: string;
}

export interface UiConfig {
  colorScheme: ColorScheme;
  sizePreset: SizePreset;
  palettes: Record<ColorScheme, Palette>;
  fontBody: number;
  fontChat: number;
  /** 0 = browser default; otherwise 1.1-2.2 for chat prose only. */
  lineHeight: number;
  spacing: number;
  radius: number;
  customCss: string;
  /** Derived, non-enumerable: `palettes[colorScheme]` (F-02). */
  readonly colors: Palette;
}

export interface ThemeItem {
  id: string;
  name: string;
  updatedAt?: string;
  config: UiConfig;
}

export interface ThemeEnvelope {
  activeId: string;
  themes: ThemeItem[];
}

export const COLOR_SCHEMES: readonly ColorScheme[] = ["light", "dark", "contrast"];

export const SIZE_PRESETS = {
  compact: { size: "xs", spacingFactor: 0.85 },
  comfortable: { size: "sm", spacingFactor: 1 },
  spacious: { size: "md", spacingFactor: 1.15 },
} as const;

/** Envelope cap: a 13th copy is refused by the editor (P4A E-17). */
export const THEME_ITEM_CAP = 12;

/** Ranges and defaults for the numeric settings (ui-foundation.md 6.4). */
export const UI_CONFIG_LIMITS = {
  fontBody: { min: 11, max: 22, fallback: 14 },
  fontChat: { min: 11, max: 28, fallback: 16 },
  lineHeight: { min: 1.1, max: 2.2, fallback: 0 },
  spacing: { min: 0.75, max: 1.35, fallback: 1 },
  radius: { min: 0, max: 16, fallback: 6 },
} as const;

// Shipped presets of the Lit app; the React pipeline seeds from these and never
// invents a color (ui-foundation.md 6.1).
export const SHIPPED_PALETTES: Record<ColorScheme, Palette> = {
  dark: {
    bg: "#14161a",
    panel: "#1d2026",
    panelRaised: "#232830",
    border: "#2c313a",
    borderStrong: "#3a414d",
    text: "#e6e8ec",
    muted: "#9aa3b2",
    accent: "#7c9cff",
    danger: "#ff6b6b",
    success: "#6fbf73",
    dialogue: "#d9c48a",
    action: "",
  },
  light: {
    bg: "#f6f7f9",
    panel: "#ffffff",
    panelRaised: "#eef0f4",
    border: "#d5d9e0",
    borderStrong: "#b9bfc9",
    text: "#1b1f24",
    muted: "#5c6673",
    accent: "#3b5bdb",
    danger: "#c92a2a",
    success: "#2f9e44",
    dialogue: "#8a6d1f",
    action: "",
  },
  contrast: {
    bg: "#000000",
    panel: "#0b0b0b",
    panelRaised: "#161616",
    border: "#6b6b6b",
    borderStrong: "#a8a8a8",
    text: "#ffffff",
    muted: "#d4d4d4",
    accent: "#ffe066",
    danger: "#ff8080",
    success: "#7dff9b",
    dialogue: "#ffe066",
    action: "#ffffff",
  },
};

const PALETTE_KEYS = [
  "bg",
  "panel",
  "panelRaised",
  "border",
  "borderStrong",
  "text",
  "muted",
  "accent",
  "danger",
  "success",
  "dialogue",
  "action",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isColorScheme(value: unknown): value is ColorScheme {
  return value === "light" || value === "dark" || value === "contrast";
}

function isSizePreset(value: unknown): value is SizePreset {
  return value === "compact" || value === "comfortable" || value === "spacious";
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function normalizeLineHeight(value: unknown): number {
  const { min, max, fallback } = UI_CONFIG_LIMITS.lineHeight;
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  if (value <= 0) return 0;
  return Math.min(max, Math.max(min, value));
}

function clonePalette(palette: Palette): Palette {
  return { ...palette };
}

/** Fills a missing or partial palette from the shipped preset for that scheme. */
function paletteFrom(value: unknown, scheme: ColorScheme): Palette {
  const source = isRecord(value) ? value : {};
  const shipped = SHIPPED_PALETTES[scheme];
  const palette = {} as Palette;
  for (const key of PALETTE_KEYS) {
    const raw = source[key];
    palette[key] = typeof raw === "string" ? raw : shipped[key];
  }
  return palette;
}

function isCompletePalette(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return PALETTE_KEYS.every((key) => typeof value[key] === "string");
}

/** Attaches the derived active-palette getter without adding a stored key. */
function withColors(config: Omit<UiConfig, "colors">): UiConfig {
  const result = config as UiConfig;
  Object.defineProperty(result, "colors", {
    get: () => result.palettes[result.colorScheme],
    enumerable: false,
    configurable: true,
  });
  return result;
}

export function createShippedUiConfig(): UiConfig {
  return withColors({
    colorScheme: "dark",
    sizePreset: "comfortable",
    palettes: {
      light: clonePalette(SHIPPED_PALETTES.light),
      dark: clonePalette(SHIPPED_PALETTES.dark),
      contrast: clonePalette(SHIPPED_PALETTES.contrast),
    },
    fontBody: UI_CONFIG_LIMITS.fontBody.fallback,
    fontChat: UI_CONFIG_LIMITS.fontChat.fallback,
    lineHeight: UI_CONFIG_LIMITS.lineHeight.fallback,
    spacing: UI_CONFIG_LIMITS.spacing.fallback,
    radius: UI_CONFIG_LIMITS.radius.fallback,
    customCss: "",
  });
}

export const SHIPPED_UI_CONFIG: UiConfig = createShippedUiConfig();

export function createThemeEnvelope(): ThemeEnvelope {
  return {
    activeId: "default",
    themes: [{ id: "default", name: "Default", config: createShippedUiConfig() }],
  };
}

/** Total: any input yields a complete config; nothing throws. */
export function normalizeUiConfig(value: unknown): UiConfig {
  const source = isRecord(value) ? value : {};
  const palettesSource = isRecord(source.palettes) ? source.palettes : {};
  const fontBody = UI_CONFIG_LIMITS.fontBody;
  const fontChat = UI_CONFIG_LIMITS.fontChat;
  const spacing = UI_CONFIG_LIMITS.spacing;
  const radius = UI_CONFIG_LIMITS.radius;
  return withColors({
    colorScheme: isColorScheme(source.colorScheme) ? source.colorScheme : "dark",
    sizePreset: isSizePreset(source.sizePreset) ? source.sizePreset : "comfortable",
    palettes: {
      light: paletteFrom(palettesSource.light, "light"),
      dark: paletteFrom(palettesSource.dark, "dark"),
      contrast: paletteFrom(palettesSource.contrast, "contrast"),
    },
    fontBody: Math.round(clampNumber(source.fontBody, fontBody.min, fontBody.max, fontBody.fallback)),
    fontChat: Math.round(clampNumber(source.fontChat, fontChat.min, fontChat.max, fontChat.fallback)),
    lineHeight: normalizeLineHeight(source.lineHeight),
    spacing:
      Math.round(
        clampNumber(source.spacing, spacing.min, spacing.max, spacing.fallback) * 100,
      ) / 100,
    radius: Math.round(clampNumber(source.radius, radius.min, radius.max, radius.fallback)),
    customCss: typeof source.customCss === "string" ? source.customCss : "",
  });
}

export interface ResolvedTheme {
  envelope: ThemeEnvelope;
  config: UiConfig;
  fallbacks: string[];
}

interface ParsedItem {
  item: ThemeItem;
  rawConfig: unknown;
}

/**
 * Resolves the active item of the envelope. `fallbacks` names every defaulted
 * input: `missing-row`, `missing-active-item` (first item wins),
 * `missing-palette:<scheme>`, `invalid-item`. Never throws.
 */
export function resolveThemeEnvelope(raw: unknown): ResolvedTheme {
  const fallbacks: string[] = [];

  if (!isRecord(raw)) {
    const envelope = createThemeEnvelope();
    return { envelope, config: envelope.themes[0].config, fallbacks: ["missing-row"] };
  }

  const rawItems = Array.isArray(raw.themes) ? raw.themes : [];
  const parsed: ParsedItem[] = [];
  for (const candidate of rawItems) {
    if (parsed.length >= THEME_ITEM_CAP) break;
    if (!isRecord(candidate) || typeof candidate.id !== "string" || candidate.id.length === 0) {
      fallbacks.push("invalid-item");
      continue;
    }
    const id = candidate.id;
    const item: ThemeItem = {
      id,
      name: typeof candidate.name === "string" ? candidate.name : id,
      config: normalizeUiConfig(candidate.config),
    };
    if (typeof candidate.updatedAt === "string") item.updatedAt = candidate.updatedAt;
    parsed.push({ item, rawConfig: candidate.config });
  }

  const requested = typeof raw.activeId === "string" ? raw.activeId : "";
  const requestedItem = parsed.find((entry) => entry.item.id === requested);
  const active = requestedItem ?? parsed[0];

  if (!active) {
    const envelope = createThemeEnvelope();
    fallbacks.push("missing-row");
    return { envelope, config: envelope.themes[0].config, fallbacks };
  }
  if (!requestedItem) fallbacks.push("missing-active-item");

  const rawPalettes = isRecord(active.rawConfig) ? active.rawConfig.palettes : undefined;
  for (const scheme of COLOR_SCHEMES) {
    const candidate = isRecord(rawPalettes) ? rawPalettes[scheme] : undefined;
    if (!isCompletePalette(candidate)) fallbacks.push(`missing-palette:${scheme}`);
  }

  return {
    envelope: {
      activeId: active.item.id,
      themes: parsed.map((entry) => entry.item),
    },
    config: active.item.config,
    fallbacks,
  };
}

export interface CopyThemeItemOptions {
  id?: string;
  name?: string;
}

export type CopyThemeItemResult =
  | { ok: true; envelope: ThemeEnvelope }
  | { ok: false; reason: "cap" | "missing-source" };

export type DeleteThemeItemResult =
  | { ok: true; envelope: ThemeEnvelope }
  | { ok: false; reason: "missing-item" | "active-item" | "last-item" };

/** Returns `base`, or `<base>-2`, `<base>-3` when it collides with an existing id. */
function uniqueThemeId(base: string, existing: Set<string>): string {
  if (!existing.has(base)) return base;
  let suffix = 2;
  while (existing.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

/**
 * Copies one item into the envelope (P4A E-17). At `THEME_ITEM_CAP` the input is
 * returned untouched with `reason:"cap"`; the source config is deep-cloned so
 * mutating the copy never reaches the source. Never mutates the input envelope.
 */
export function copyThemeItem(
  envelope: ThemeEnvelope,
  sourceId: string,
  opts: CopyThemeItemOptions = {},
): CopyThemeItemResult {
  if (envelope.themes.length >= THEME_ITEM_CAP) {
    return { ok: false, reason: "cap" };
  }
  const source = envelope.themes.find((item) => item.id === sourceId);
  if (!source) return { ok: false, reason: "missing-source" };

  const existing = new Set(envelope.themes.map((item) => item.id));
  const requestedId = opts.id ?? `${sourceId}-copy`;
  const copy: ThemeItem = {
    id: uniqueThemeId(requestedId, existing),
    name: opts.name ?? `${source.name} copy`,
    config: normalizeUiConfig(source.config),
  };
  return { ok: true, envelope: { activeId: envelope.activeId, themes: [...envelope.themes, copy] } };
}

/**
 * Removes one non-active item. Refuses the active item (the render target) and
 * the last remaining item so the envelope always resolves; never mutates input.
 */
export function deleteThemeItem(envelope: ThemeEnvelope, id: string): DeleteThemeItemResult {
  if (!envelope.themes.some((item) => item.id === id)) {
    return { ok: false, reason: "missing-item" };
  }
  if (envelope.themes.length <= 1) return { ok: false, reason: "last-item" };
  if (envelope.activeId === id) return { ok: false, reason: "active-item" };
  return {
    ok: true,
    envelope: {
      activeId: envelope.activeId,
      themes: envelope.themes.filter((item) => item.id !== id),
    },
  };
}
