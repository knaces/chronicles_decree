// D-17 rail rebinding (ui-remaining-surfaces.md 6 "Instance rules", Phase 2
// P5.2a). A rail host follows the active chat: on a chat change every
// rail-hosted, chat-scoped instance key is rewritten in ONE `tabs/rails` write
// (`TabRegistry.rekeyRailTabs`: order preserved, active followed, pinned kept,
// visited moved), and the new keys' defs are registered through the one surface
// bridge (`surfaces/open.ts` `adoptSurfaceTabs`, which also prunes the old
// defs). Switching chats therefore never accumulates party/lore/media tabs and
// no panel can keep rendering the previous chat's roster.
//
// The same reconciliation runs on the first route and whenever the registry
// snapshot changes: a hard load can apply a persisted `tabs/rails` row keyed to
// another chat AFTER the shell mounted (host-boot async read), and the hook must
// catch up. A row whose keys already match the current chat (or an empty row)
// maps nothing and writes nothing, so the subscription cannot loop.
//
// Window and popout instances pin the chat they opened for (D-17): they are not
// in a rail order, so they are never in the map. No durable surface state exists
// yet (`surfaces/surface-state.ts` is deliberately unbuilt), so there is nothing
// to flush before the rekey.

import { useLayoutEffect } from "react";
import { parseSurfaceInstance, surfaceInstanceKey } from "../../surfaces/instances";
import type { SurfaceInstance } from "../../surfaces/types";
import { adoptSurfaceTabs } from "../../surfaces/open";
import type { TabRegistry } from "./registry";

/** A chat id in the router's alphabet (`host/url.ts` `isChatId`). */
export type ChatRef = number | string;

type ChatScopedInstance = SurfaceInstance & { chatId: ChatRef };

const RAIL_SIDES = ["left", "right"] as const;

function sameChat(a: ChatRef, b: ChatRef): boolean {
  return String(a) === String(b);
}

/** Visits each chat-scoped rail instance once, in rail order. */
function visitRailChatInstances(
  tabs: TabRegistry,
  visit: (id: string, instance: ChatScopedInstance) => void,
): void {
  const snapshot = tabs.snapshot();
  const seen = new Set<string>();
  for (const side of RAIL_SIDES) {
    for (const id of snapshot.rails[side].order) {
      if (seen.has(id)) continue;
      seen.add(id);
      const parsed = parseSurfaceInstance(id);
      if (!parsed.ok || parsed.instance.chatId === undefined) continue;
      visit(id, parsed.instance as ChatScopedInstance);
    }
  }
}

function applyRailMap(tabs: TabRegistry, map: ReadonlyMap<string, string>): string[] {
  if (map.size === 0) return [];
  tabs.rekeyRailTabs(map);
  const keys = [...map.values()];
  adoptSurfaceTabs(tabs, keys);
  return keys;
}

/**
 * The old -> new rail key map for one chat switch. Only keys that parse as a
 * chat-scoped surface instance for `from` are mapped; a global kind, a foreign
 * id, and a window-pinned key stay out.
 */
export function railRebindMap(
  tabs: TabRegistry,
  from: ChatRef,
  to: ChatRef,
): Map<string, string> {
  const map = new Map<string, string>();
  visitRailChatInstances(tabs, (id, instance) => {
    if (!sameChat(instance.chatId, from)) return;
    map.set(id, surfaceInstanceKey({ ...instance, chatId: to }));
  });
  return map;
}

/**
 * Rewrites every rail key of `from` onto `to` and registers the new defs.
 * Returns the new ids (empty when this chat has no rail instance).
 */
export function rebindRailTabs(
  tabs: TabRegistry,
  opts: { from: ChatRef; to: ChatRef },
): string[] {
  if (sameChat(opts.from, opts.to)) return [];
  return applyRailMap(tabs, railRebindMap(tabs, opts.from, opts.to));
}

/**
 * Every rail-hosted chat-scoped key whose parsed chat differs from `chatId`,
 * mapped onto `chatId`. A target key already hosted anywhere is skipped, matching
 * `rekeyRailTabs`' skip rule so the map never asks for a no-op write.
 */
export function railReconcileMap(tabs: TabRegistry, chatId: ChatRef): Map<string, string> {
  const hosted = new Set(Object.keys(tabs.snapshot().hosts));
  const map = new Map<string, string>();
  visitRailChatInstances(tabs, (id, instance) => {
    if (sameChat(instance.chatId, chatId)) return;
    const next = surfaceInstanceKey({ ...instance, chatId });
    if (next === id || hosted.has(next)) return;
    map.set(id, next);
  });
  return map;
}

/**
 * Rekeys any rail key that names a different chat onto `chatId` and registers
 * the new defs. Idempotent: an empty or already-matching rail writes nothing.
 */
export function reconcileRailChat(tabs: TabRegistry, chatId: ChatRef): string[] {
  return applyRailMap(tabs, railReconcileMap(tabs, chatId));
}

/**
 * The shell's chat reconciliation hook. A layout effect, so the rekey lands
 * before the frame paints: the previous chat's panel is never shown as the new
 * chat's. The landing route (`chatId === null`) keeps the rails on the remembered
 * chat. The registry subscription also catches a persisted row applied after
 * mount (hard-load async read).
 */
export function useRailChatRebind(tabs: TabRegistry, chatId: string | null): void {
  useLayoutEffect(() => {
    if (chatId === null) return undefined;
    const reconcile = (): void => {
      reconcileRailChat(tabs, chatId);
    };
    reconcile();
    return tabs.subscribe(reconcile);
  }, [tabs, chatId]);
}
