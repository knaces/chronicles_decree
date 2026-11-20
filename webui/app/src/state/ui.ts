// Per-profile UI theme: typography, density, radii, palette, and an advanced
// CSS override. Values are applied as document-level custom properties that
// `sharedStyles` reads (`--ui-*`), so every shadow root picks them up.
import { configObject, loadProfile, saveUserConfig } from "./profile";
import { sync } from "./sync";

export interface UiColors {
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
  /** Empty inherits --muted. */
  action: string;
}

export interface UiConfig {
  /** Body font size in px. */
  fontBody: number;
  /** Unitless line height; 0 keeps the browser default. */
  lineHeight: number;
  /** Spacing scale multiplier. */
  spacing: number;
  /** Corner radius in px (sm/lg are derived). */
  radius: number;
  colors: UiColors;
  /** Extra CSS for this document (tokens, host elements, layout). */
  customCss: string;
}

export const UI_DEFAULTS: UiConfig = {
  fontBody: 14,
  lineHeight: 0,
  spacing: 1,
  radius: 6,
  colors: {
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
  customCss: "",
};

const CUSTOM_CSS_MAX = 20000;
const COLOR_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** Shipped palettes; typography/density stay whatever the profile chose. */
export type UiPreset = "dark" | "light" | "contrast";

export const UI_PRESETS: Record<UiPreset, UiColors> = {
  dark: { ...UI_DEFAULTS.colors },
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

const listeners = new Set<(cfg: UiConfig) => void>();
let current: UiConfig = cloneDefaults();
let themeStyle: HTMLStyleElement | null = null;
let customStyle: HTMLStyleElement | null = null;

function cloneDefaults(): UiConfig {
  return { ...UI_DEFAULTS, colors: { ...UI_DEFAULTS.colors } };
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function colorValue(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const value = raw.trim();
  return COLOR_RE.test(value) ? value.toLowerCase() : fallback;
}

/** 0 means browser default; anything else is kept in a readable range. */
function normalizeLineHeight(raw: unknown): number {
  const value = clampNumber(raw, 0, 2.2, 0);
  if (value <= 0) return 0;
  return Math.max(1.1, value);
}

/** Accepts the wire shape (snake_case) and the UI shape (camelCase). */
export function normalizeUi(raw: unknown): UiConfig {
  const value = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const colors =
    value.colors && typeof value.colors === "object"
      ? (value.colors as Record<string, unknown>)
      : {};
  const custom = value.custom_css ?? value.customCss;
  return {
    fontBody: Math.round(clampNumber(value.font_body ?? value.fontBody, 11, 22, 14)),
    lineHeight: normalizeLineHeight(value.line_height ?? value.lineHeight),
    spacing: clampNumber(value.spacing, 0.75, 1.35, 1),
    radius: Math.round(clampNumber(value.radius, 0, 16, 6)),
    colors: {
      bg: colorValue(colors.bg, UI_DEFAULTS.colors.bg),
      panel: colorValue(colors.panel, UI_DEFAULTS.colors.panel),
      panelRaised: colorValue(
        colors.panel_raised ?? colors.panelRaised,
        UI_DEFAULTS.colors.panelRaised,
      ),
      border: colorValue(colors.border, UI_DEFAULTS.colors.border),
      borderStrong: colorValue(
        colors.border_strong ?? colors.borderStrong,
        UI_DEFAULTS.colors.borderStrong,
      ),
      text: colorValue(colors.text, UI_DEFAULTS.colors.text),
      muted: colorValue(colors.muted, UI_DEFAULTS.colors.muted),
      accent: colorValue(colors.accent, UI_DEFAULTS.colors.accent),
      danger: colorValue(colors.danger, UI_DEFAULTS.colors.danger),
      success: colorValue(colors.success, UI_DEFAULTS.colors.success),
      dialogue: colorValue(colors.dialogue, UI_DEFAULTS.colors.dialogue),
      action: colorValue(colors.action, ""),
    },
    customCss: typeof custom === "string" ? custom.slice(0, CUSTOM_CSS_MAX) : "",
  };
}

/** The last applied config (defaults until the profile loads). */
export function uiConfig(): UiConfig {
  return current;
}

export function subscribeUi(fn: (cfg: UiConfig) => void): () => void {
  listeners.add(fn);
  fn(current);
  return () => listeners.delete(fn);
}

function emit(): void {
  for (const listener of listeners) listener(current);
}

function hexRgba(hex: string, alpha: number): string {
  const match = COLOR_RE.exec(hex);
  if (!match) return `rgba(124, 156, 255, ${alpha})`;
  let raw = match[1];
  if (raw.length === 3) {
    raw = raw
      .split("")
      .map((part) => part + part)
      .join("");
  }
  const r = parseInt(raw.slice(0, 2), 16);
  const g = parseInt(raw.slice(2, 4), 16);
  const b = parseInt(raw.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function themeStyleElement(): HTMLStyleElement | null {
  if (typeof document === "undefined") return null;
  if (themeStyle && themeStyle.isConnected) return themeStyle;
  const existing = document.getElementById("chronicles-ui-theme") as HTMLStyleElement | null;
  themeStyle = existing ?? document.createElement("style");
  if (!existing) {
    themeStyle.id = "chronicles-ui-theme";
    // Custom CSS must come after the theme so it can override tokens.
    const custom = document.getElementById("chronicles-ui-custom");
    if (custom?.parentNode === document.head) {
      document.head.insertBefore(themeStyle, custom);
    } else {
      document.head.appendChild(themeStyle);
    }
  }
  return themeStyle;
}

function customStyleElement(): HTMLStyleElement | null {
  if (typeof document === "undefined") return null;
  if (customStyle && customStyle.isConnected) return customStyle;
  customStyle = document.getElementById("chronicles-ui-custom") as HTMLStyleElement | null;
  if (!customStyle) {
    customStyle = document.createElement("style");
    customStyle.id = "chronicles-ui-custom";
    document.head.appendChild(customStyle);
  }
  return customStyle;
}

/** Writes one config into the document's custom properties. */
export function applyUi(cfg: UiConfig): void {
  if (typeof document === "undefined") return;
  const style = themeStyleElement();
  if (!style) return;
  const rules: string[] = [":root {"];
  const set = (name: string, value: string) => rules.push(`  ${name}: ${value};`);

  set("--ui-font-body", `${cfg.fontBody}px`);
  set("--ui-font-label", `${Math.max(10, cfg.fontBody - 2)}px`);
  set("--ui-font-hint", `${Math.max(9, cfg.fontBody - 3)}px`);
  set("--ui-font-title", `${cfg.fontBody + 1}px`);
  if (cfg.lineHeight > 0) set("--ui-line-height", String(cfg.lineHeight));

  [4, 8, 12, 16, 24].forEach((base, index) => {
    set(`--ui-space-${index + 1}`, `${Math.max(1, Math.round(base * cfg.spacing))}px`);
  });
  const radius = Math.round(cfg.radius);
  set("--ui-radius-sm", `${Math.max(0, Math.round(radius * 0.67))}px`);
  set("--ui-radius", `${radius}px`);
  set("--ui-radius-lg", `${Math.round(radius * 1.33)}px`);

  const colors = cfg.colors;
  set("--ui-bg", colors.bg);
  set("--ui-panel", colors.panel);
  set("--ui-panel-raised", colors.panelRaised);
  set("--ui-border", colors.border);
  set("--ui-border-strong", colors.borderStrong);
  set("--ui-text", colors.text);
  set("--ui-muted", colors.muted);
  set("--ui-accent", colors.accent);
  set("--ui-accent-soft", hexRgba(colors.accent, 0.12));
  set("--ui-ring", `0 0 0 2px ${hexRgba(colors.accent, 0.35)}`);
  set("--ui-danger", colors.danger);
  set("--ui-success", colors.success);
  set("--ui-dialogue", colors.dialogue);
  if (colors.action) set("--ui-action", colors.action);

  rules.push("}");
  style.textContent = rules.join("\n");

  const custom = customStyleElement();
  if (custom) custom.textContent = cfg.customCss;
}

function toWire(cfg: UiConfig): Record<string, unknown> {
  return {
    font_body: cfg.fontBody,
    line_height: cfg.lineHeight,
    spacing: cfg.spacing,
    radius: cfg.radius,
    colors: {
      bg: cfg.colors.bg,
      panel: cfg.colors.panel,
      panel_raised: cfg.colors.panelRaised,
      border: cfg.colors.border,
      border_strong: cfg.colors.borderStrong,
      text: cfg.colors.text,
      muted: cfg.colors.muted,
      accent: cfg.colors.accent,
      danger: cfg.colors.danger,
      success: cfg.colors.success,
      dialogue: cfg.colors.dialogue,
      action: cfg.colors.action,
    },
    custom_css: cfg.customCss,
  };
}

/** Reads `user.config.ui` and applies it (defaults when unset). */
export async function loadUi(): Promise<UiConfig> {
  try {
    const profile = await loadProfile();
    const raw = configObject(profile, "ui");
    if (Object.keys(raw).length > 0) current = normalizeUi(raw);
  } catch {
    // offline: keep the in-memory defaults
  }
  applyUi(current);
  emit();
  return current;
}

/** Re-reads the profile (another window changed the theme). */
export async function reloadUi(): Promise<void> {
  try {
    const profile = await loadProfile(true);
    current = normalizeUi(configObject(profile, "ui"));
    applyUi(current);
    emit();
  } catch {
    // keep the applied theme
  }
}

/** Applies and persists a full config. */
export async function saveUi(cfg: UiConfig): Promise<void> {
  current = normalizeUi(cfg);
  applyUi(current);
  emit();
  try {
    await saveUserConfig({ ui: toWire(current) });
    // Notify only after the write lands so other windows re-read fresh state.
    sync.post({ type: "UI_CHANGED" });
  } catch {
    // the theme stays applied locally; the next save retries
  }
}

/** Clears the profile override and returns to the shipped palette. */
export async function resetUi(): Promise<void> {
  current = cloneDefaults();
  applyUi(current);
  emit();
  try {
    await saveUserConfig({}, ["ui"]);
    sync.post({ type: "UI_CHANGED" });
  } catch {
    // local reset still applies
  }
}
