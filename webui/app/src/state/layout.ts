// Per-profile chat workspace layout: the party/activity rail widths.
//
// The profile is the source of truth (`user.config.layout`); a localStorage
// mirror keeps the last width when the server is unreachable and avoids a
// flash of default widths before the profile loads.
import { configObject, loadProfile, saveUserConfig } from "./profile";

export interface LayoutConfig {
  partyWidth: number;
  activityWidth: number;
  promptHeight: number;
  /** One global preference: image rows render as thumbnails. */
  imagesCollapsed: boolean;
}

export const LAYOUT_DEFAULTS: LayoutConfig = {
  partyWidth: 260,
  activityWidth: 260,
  promptHeight: 150,
  imagesCollapsed: false,
};

export const PARTY_MIN = 200;
export const PARTY_MAX = 460;
export const ACTIVITY_MIN = 220;
export const ACTIVITY_MAX = 520;
export const PROMPT_MIN = 70;
export const PROMPT_MAX = 420;

const LS_KEY = "chronicles.layout";

const listeners = new Set<(cfg: LayoutConfig) => void>();
let current: LayoutConfig = readMirror();

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

/**
 * Next width for one rail when a keyboard key is pressed. Returns null for
 * keys the splitter does not handle. Arrow keys move the divider (left rail
 * shrinks on ArrowLeft; right rail grows), Home/End jump to the bounds.
 */
export function railKeyWidth(
  side: "party" | "activity",
  key: string,
  width: number,
): number | null {
  const min = side === "party" ? PARTY_MIN : ACTIVITY_MIN;
  const max = side === "party" ? PARTY_MAX : ACTIVITY_MAX;
  switch (key) {
    case "ArrowLeft":
      return clampNumber(side === "party" ? width - 10 : width + 10, min, max, width);
    case "ArrowRight":
      return clampNumber(side === "party" ? width + 10 : width - 10, min, max, width);
    case "Home":
      return min;
    case "End":
      return max;
    default:
      return null;
  }
}

/** Accepts the wire shape (snake_case) and the UI shape (camelCase). */
export function normalizeLayout(raw: unknown): LayoutConfig {
  const value = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    partyWidth: clampNumber(
      value.party_width ?? value.partyWidth,
      PARTY_MIN,
      PARTY_MAX,
      LAYOUT_DEFAULTS.partyWidth,
    ),
    activityWidth: clampNumber(
      value.activity_width ?? value.activityWidth,
      ACTIVITY_MIN,
      ACTIVITY_MAX,
      LAYOUT_DEFAULTS.activityWidth,
    ),
    promptHeight: clampNumber(
      value.prompt_height ?? value.promptHeight,
      PROMPT_MIN,
      PROMPT_MAX,
      LAYOUT_DEFAULTS.promptHeight,
    ),
    imagesCollapsed: Boolean(value.images_collapsed ?? value.imagesCollapsed ?? LAYOUT_DEFAULTS.imagesCollapsed),
  };
}

function readMirror(): LayoutConfig {
  try {
    const raw = localStorage.getItem(LS_KEY);
    return normalizeLayout(raw ? JSON.parse(raw) : LAYOUT_DEFAULTS);
  } catch {
    return { ...LAYOUT_DEFAULTS };
  }
}

function writeMirror(cfg: LayoutConfig): void {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(cfg));
  } catch {
    // storage may be unavailable; the profile still carries the values
  }
}

function emit(): void {
  for (const listener of listeners) listener(current);
}

/** Last known layout (mirror, then profile once loaded). */
export function layoutConfig(): LayoutConfig {
  return current;
}

export function subscribeLayout(fn: (cfg: LayoutConfig) => void): () => void {
  listeners.add(fn);
  fn(current);
  return () => listeners.delete(fn);
}

/** Reads the profile's layout domain, falling back to the local mirror. */
export async function loadLayout(): Promise<LayoutConfig> {
  try {
    const profile = await loadProfile();
    const raw = configObject(profile, "layout");
    if (Object.keys(raw).length > 0) {
      current = normalizeLayout(raw);
      writeMirror(current);
      emit();
    }
  } catch {
    // offline: keep the mirror
  }
  return current;
}

/** Saves the given widths (merged over the current layout). */
export async function saveLayout(patch: Partial<LayoutConfig>): Promise<void> {
  current = normalizeLayout({ ...current, ...patch });
  writeMirror(current);
  emit();
  try {
    await saveUserConfig({
      layout: {
        party_width: current.partyWidth,
        activity_width: current.activityWidth,
        prompt_height: current.promptHeight,
        images_collapsed: current.imagesCollapsed,
      },
    });
  } catch {
    // the mirror keeps the drag for this browser; the next save retries
  }
}
