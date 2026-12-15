// The one app-root announcement channel (ui-foundation.md F-21, P5 Phase 6).
// Two visually hidden live regions mounted beside `AppNotifications` are the
// only status-text writer outside a surface's own notice slot: generation
// lifecycle, job terminal transitions, editor save outcomes, and history search
// counts all reach assistive tech through `announce()`.
//
// Load-bearing rules:
// - No React context: the store is module-level, so a call made before the host
//   mounts paints as soon as it does.
// - `announce` trims and ignores an empty message; the default key is the
//   message itself and the default politeness is `polite`.
// - The same `politeness|key|message` triple is dropped inside 1500 ms; a
//   different message replaces the region text (there is no queue).
// - The dedupe cache is bounded: expired entries are pruned on every call and
//   the oldest keys are dropped past the cap.

import { useSyncExternalStore } from "react";
import type { CSSProperties, ReactElement } from "react";

export type AnnouncerPoliteness = "polite" | "assertive";

/** How long one triple stays suppressed; long enough for a re-render echo. */
export const ANNOUNCE_DEDUPE_MS = 1500;

/** Cap on the dedupe cache; the oldest entries are dropped first. */
const MAX_ENTRIES = 64;

const VISUALLY_HIDDEN: CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
};

export interface AnnounceSnapshot {
  polite: string;
  assertive: string;
}

/** The painted region text; replaced only when a region actually changes. */
let snapshot: AnnounceSnapshot = { polite: "", assertive: "" };

const dedupe = new Map<string, number>();

const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

/** Drops expired triples, then trims the oldest until one slot is free. */
function prune(now: number): void {
  for (const [key, at] of dedupe) {
    if (now - at >= ANNOUNCE_DEDUPE_MS) dedupe.delete(key);
  }
  // `Map` iterates in insertion order, so the first keys are the oldest.
  while (dedupe.size >= MAX_ENTRIES) {
    const oldest = dedupe.keys().next().value;
    if (oldest === undefined) break;
    dedupe.delete(oldest);
  }
}

/**
 * Publishes one status message. Empty input is ignored; the same triple inside
 * the dedupe window is dropped, and a new message replaces the region text.
 */
export function announce(
  message: string,
  options: { key?: string; politeness?: AnnouncerPoliteness } = {},
): void {
  const text = message.trim();
  if (text === "") return;
  const politeness = options.politeness ?? "polite";
  const key = options.key ?? text;
  const now = Date.now();
  prune(now);
  const triple = `${politeness}|${key}|${text}`;
  if (dedupe.has(triple)) return;
  dedupe.set(triple, now);
  // An identical message in the same region would not be re-read anyway.
  if (snapshot[politeness] === text) return;
  snapshot =
    politeness === "polite"
      ? { ...snapshot, polite: text }
      : { ...snapshot, assertive: text };
  emit();
}

/** Test-only seam: clears the region text and the dedupe memory. */
export function resetAnnouncer(): void {
  dedupe.clear();
  snapshot = { polite: "", assertive: "" };
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): AnnounceSnapshot {
  return snapshot;
}

/** The two app-root live regions. Mounted once, immediately after notifications. */
export function AnnounceHost(): ReactElement {
  const current = useSyncExternalStore(subscribe, getSnapshot);
  return (
    <>
      <div
        aria-live="polite"
        aria-atomic="true"
        role="status"
        data-a11y-announcer="polite"
        style={VISUALLY_HIDDEN}
      >
        {current.polite}
      </div>
      <div
        aria-live="assertive"
        aria-atomic="true"
        role="alert"
        data-a11y-announcer="assertive"
        style={VISUALLY_HIDDEN}
      >
        {current.assertive}
      </div>
    </>
  );
}
