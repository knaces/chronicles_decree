import { randomToken } from './ids';

// Pure presence gate for prompt-cache keepalive intent reporting. A window
// counts as actively present only while it is visible AND the user recently
// performed a real interaction in the chat workspace; window/composer focus
// alone never counts. DOM-free and transport-free so stores, composables,
// and unit tests share one rule set.

export type PresenceInteractionKind =
  | 'typing'
  | 'scroll'
  | 'wheel'
  | 'pointer'
  | 'key'
  | 'composer-focus'
  | 'none';

/**
 * Recent-interaction window. MUST stay aligned with the server presence TTL
 * (`activity_window_secs`, default 60s): a peer entry expires server-side
 * 60s after its last intent report, so the client stops considering a
 * window active at the same horizon.
 */
export const INTERACTION_WINDOW_MS = 60_000;

/** Minimum spacing between active-intent reports while a window stays active. */
export const PRESENCE_REPORT_THROTTLE_MS = 10_000;

/** Interaction kinds that prove a present user ("composer-focus"/"none" never do). */
export const ACTIVE_PRESENCE_INTERACTION_KINDS: ReadonlySet<PresenceInteractionKind> = new Set([
  'typing',
  'scroll',
  'wheel',
  'pointer',
  'key',
]);

export function isActivePresenceInteraction(
  kind: unknown,
): kind is Exclude<PresenceInteractionKind, 'composer-focus' | 'none'> {
  return (
    typeof kind === 'string' &&
    ACTIVE_PRESENCE_INTERACTION_KINDS.has(kind as PresenceInteractionKind)
  );
}

export interface PresenceGateInput {
  visible: boolean;
  /** Accepted for parity with callers; focus alone NEVER makes a window active. */
  focused?: boolean;
  interactionKind: PresenceInteractionKind | string;
  lastInteractionAt: number | null | undefined;
  now: number;
  windowId: string;
  chatId: string | null | undefined;
  /** Defaults to INTERACTION_WINDOW_MS (server `activity_window_secs` 60s). */
  windowMs?: number;
}

export interface PresenceIntentPayload {
  window_id: string;
  visible: boolean;
  interaction: PresenceInteractionKind;
}

export interface PresenceGateResult {
  active: boolean;
  /** Wire payload to send when active; null when inactive (send nothing). */
  payload: PresenceIntentPayload | null;
}

export function evaluatePresenceGate(input: PresenceGateInput): PresenceGateResult {
  const windowMs = input.windowMs ?? INTERACTION_WINDOW_MS;
  const last = input.lastInteractionAt;
  const recent =
    typeof last === 'number' &&
    Number.isFinite(last) &&
    Number.isFinite(input.now) &&
    last <= input.now &&
    input.now - last < windowMs;
  const chatId = typeof input.chatId === 'string' ? input.chatId.trim() : '';
  const windowId = typeof input.windowId === 'string' ? input.windowId.trim() : '';
  const active =
    input.visible === true &&
    chatId.length > 0 &&
    windowId.length > 0 &&
    isActivePresenceInteraction(input.interactionKind) &&
    recent;
  if (!active) return { active: false, payload: null };
  return {
    active: true,
    payload: {
      window_id: windowId,
      visible: true,
      interaction: input.interactionKind as PresenceInteractionKind,
    },
  };
}

/** Clear payload: `interaction:"none"` removes this window's server peer entry. */
export function presenceClearPayload(
  windowId: string,
  visible: boolean,
): PresenceIntentPayload {
  return { window_id: windowId.trim(), visible, interaction: 'none' };
}

// One window_id per document: each tab/popout is its own JS realm, so a
// module-level lazy singleton stays unique per window with no leader
// election, no cross-tab sharing, and no persistence (presence is ephemeral
// in-memory only; the server TTL covers a vanished window).
let presenceWindowId: string | null = null;

export function getPresenceWindowId(): string {
  if (presenceWindowId === null) {
    presenceWindowId = randomToken();
  }
  return presenceWindowId;
}
