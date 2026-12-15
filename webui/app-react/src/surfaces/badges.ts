// Surface badge registry (ui-remaining-surfaces.md section 6, 11; Phase 2
// P5.2a/P5.2b). One entry per rail kind: the badge is a component so a kind can
// read its own Query or selector without the rail knowing anything about the
// data, and the rail tab strip / icon rail render the single `SurfaceBadgeSlot`.
//
// Additive by contract: P5.2b appended the lore / queue / notifications entries
// here, and nothing else in the rail changed. A kind with no entry renders no
// badge, and the slot never parses a tab id as anything but a surface instance
// (`parseSurfaceInstance`), so a foreign id (guided, dev, a test tab) is inert.
//
// Counts are per mounted document and derive from the same source the panel
// reads, so a badge and its panel cannot disagree.

import { createElement, useSyncExternalStore } from "react";
import type { ComponentType, ReactElement } from "react";
import { usePartyRoster, membersOf } from "./party/party-queries";
import { useChatLorebookAttachments } from "../library/collections/lorebook/attachments";
import { jobStore } from "../jobs/job-store";
import type { JobStoreState } from "../jobs/job-store";
import { selectCounts, selectQueued } from "../jobs/job-selectors";
import { numericChatId } from "./chat-scope";
import { parseSurfaceInstance } from "./instances";
import "./index"; // the table must be seeded before a tab id resolves
import type { SurfaceInstance, SurfaceKind } from "./types";

const subscribeJobs = (listener: () => void): (() => void) => jobStore.subscribe(listener);

export interface SurfaceBadgeProps {
  instance: SurfaceInstance;
}

/** The badge body of one kind; it returns null when it has nothing to show. */
export type SurfaceBadgeBody = ComponentType<SurfaceBadgeProps>;

const badges = new Map<SurfaceKind, SurfaceBadgeBody>();

/** Registers one kind's badge body; returns its disposer. */
export function registerSurfaceBadge(kind: SurfaceKind, body: SurfaceBadgeBody): () => void {
  badges.set(kind, body);
  return () => {
    if (badges.get(kind) === body) badges.delete(kind);
  };
}

export function badgeBodyFor(kind: SurfaceKind): SurfaceBadgeBody | undefined {
  return badges.get(kind);
}

/** Test-only. */
export function clearSurfaceBadges(): void {
  badges.clear();
}

/** The rail's one badge element; keeps the `data-rail-count` styling hook. */
function badge(count: number | undefined, kind: SurfaceKind): ReactElement | null {
  if (count === undefined || count <= 0) return null;
  return createElement("span", { "data-rail-count": "true", "data-ui-badge": kind }, count);
}

/**
 * Party: roster length, members only (the pinned user row is not counted). The
 * panel reads the same `['chat', id, 'party']` key, so this mounts no extra
 * request once the roster is cached.
 */
function PartyBadge({ instance }: SurfaceBadgeProps): ReactElement | null {
  const chatId = instance.chatId ?? "";
  const roster = usePartyRoster(chatId);
  const count = roster.data === undefined ? undefined : membersOf(roster.data.party).length;
  return badge(count, "party");
}

registerSurfaceBadge("party", PartyBadge);

/**
 * Lore (9.2): the chat's attached-book count. It reads the same
 * `useChatLorebookAttachments` entry the panel reads, so the rail and the panel
 * cannot disagree; no lorebook list read is added on the entry path.
 */
function LoreBadge({ instance }: SurfaceBadgeProps): ReactElement | null {
  const chatId = numericChatId(instance.chatId);
  const attachments = useChatLorebookAttachments(chatId);
  return badge(chatId === null ? undefined : attachments.refs.length, "lore");
}

registerSurfaceBadge("lore", LoreBadge);

/**
 * Queue (9.3): the same `selectQueued` rows the panel lists (queued plus the
 * paused/offline presentation), read live from the one job store.
 */
function QueueBadge({ instance }: SurfaceBadgeProps): ReactElement | null {
  const chatId = numericChatId(instance.chatId);
  const state: JobStoreState = useSyncExternalStore(subscribeJobs, () => jobStore.getState());
  const count = chatId === null ? undefined : selectQueued(state, { chatId }).length;
  return badge(count, "queue");
}

registerSurfaceBadge("queue", QueueBadge);

/** Notifications (9.4): `selectCounts` total = active + terminal-undismissed. */
function NotificationsBadge({ instance }: SurfaceBadgeProps): ReactElement | null {
  const chatId = numericChatId(instance.chatId);
  const state: JobStoreState = useSyncExternalStore(subscribeJobs, () => jobStore.getState());
  const count = chatId === null ? undefined : selectCounts(state, { chatId }).total;
  return badge(count, "notifications");
}

registerSurfaceBadge("notifications", NotificationsBadge);

/**
 * One rail tab's badge. A tab id that does not parse as a surface instance, or
 * whose kind has no registered body, renders nothing at all (no hook, no DOM).
 */
export function SurfaceBadgeSlot({ tabId }: { tabId: string }): ReactElement | null {
  const parsed = parseSurfaceInstance(tabId);
  if (!parsed.ok) return null;
  const Body = badges.get(parsed.instance.kind);
  if (Body === undefined) return null;
  return createElement(Body, { instance: parsed.instance });
}
