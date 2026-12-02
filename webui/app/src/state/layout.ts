// Per-profile chat workspace layout: the party/activity rail widths.
//
// The profile is the source of truth (`user.config.layout`); a localStorage
// mirror keeps the last width when the server is unreachable and avoids a
// flash of default widths before the profile loads.
import { clampNumber } from "./numbers";
import { createPreferenceStore } from "./preference-store";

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

function clampNumberRounded(value: unknown, min: number, max: number, fallback: number): number {
  return Math.round(clampNumber(value, min, max, fallback));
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
      return clampNumberRounded(side === "party" ? width - 10 : width + 10, min, max, width);
    case "ArrowRight":
      return clampNumberRounded(side === "party" ? width + 10 : width - 10, min, max, width);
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
    partyWidth: clampNumberRounded(
      value.party_width ?? value.partyWidth,
      PARTY_MIN,
      PARTY_MAX,
      LAYOUT_DEFAULTS.partyWidth,
    ),
    activityWidth: clampNumberRounded(
      value.activity_width ?? value.activityWidth,
      ACTIVITY_MIN,
      ACTIVITY_MAX,
      LAYOUT_DEFAULTS.activityWidth,
    ),
    promptHeight: clampNumberRounded(
      value.prompt_height ?? value.promptHeight,
      PROMPT_MIN,
      PROMPT_MAX,
      LAYOUT_DEFAULTS.promptHeight,
    ),
    imagesCollapsed: Boolean(value.images_collapsed ?? value.imagesCollapsed ?? LAYOUT_DEFAULTS.imagesCollapsed),
  };
}

const store = createPreferenceStore<LayoutConfig>({
  key: LS_KEY,
  domain: "layout",
  defaults: LAYOUT_DEFAULTS,
  normalize: normalizeLayout,
  encode: (cfg) => ({
    party_width: cfg.partyWidth,
    activity_width: cfg.activityWidth,
    prompt_height: cfg.promptHeight,
    images_collapsed: cfg.imagesCollapsed,
  }),
});

/** Last known layout (mirror, then profile once loaded). */
export function layoutConfig(): LayoutConfig {
  return store.get();
}

export function subscribeLayout(fn: (cfg: LayoutConfig) => void): () => void {
  return store.subscribe(fn);
}

/** Reads the profile's layout domain, falling back to the local mirror. */
export async function loadLayout(): Promise<LayoutConfig> {
  return store.load();
}

/**
 * Applies a local layout change (merged over the current layout), normalizes
 * it, updates the mirror, and notifies subscribers without writing the profile.
 * Callers that resize live debounce `saveLayout` to persist the final value.
 */
export function setLayout(patch: Partial<LayoutConfig>): void {
  store.set({ ...store.get(), ...patch });
}

/** Saves the given widths (merged over the current layout). */
export async function saveLayout(patch: Partial<LayoutConfig>): Promise<void> {
  await store.save(patch);
}
