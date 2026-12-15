// The once-ever rail seed (ui-remaining-surfaces.md 8, 13 P5.1b). `tabs/rails` is
// the only owner of the rail order, so the "already seeded" fact rides that same
// row's value as a `seeded` marker beside `rails`: a second `prefs` row would
// record one fact twice and could drift from the order it describes, and every
// read of the row (`readRails`) ignores keys it does not own, so the marker costs
// nothing to the tab registry or to the row's merge-patch writes.
//
// Seeding is once per UI, never "whenever empty": a user who closes every rail tab
// must not get them back on the next boot. Two answers follow from that:
//
// - marker present            -> `skipped`, whatever the order says.
// - marker absent, order set  -> `marked` (a UI from before P5.1b): writing the
//                                marker alone means its next close-all sticks, and
//                                the existing order is never rewritten.
// - marker absent, order empty-> `seeded`: the kind defaults derived from
//                                `defaultHost`, keyed for the boot chat.
//
// The first tab of each rail becomes `active`, so a seeded rail paints a body
// instead of an empty panel area.
//
// Keying needs the chat: every rail row in the table is chat-scoped (`party`,
// `lore`, `queue`, `notifications`, `media`), and a chat-scoped tab cannot be
// keyed on the landing route. The caller therefore seeds on the first boot that
// has a chat id and writes nothing before that -- writing the marker early would
// leave the UI empty forever.

import type { RowStore } from "../../host/ui-state-row";
import "../../surfaces/index"; // the table must be seeded before defaultRailTabs()
import { surfaceInstanceKey } from "../../surfaces/instances";
import { defaultRailTabs, surfaceFor } from "../../surfaces/registry";
import type { SurfaceKind } from "../../surfaces/types";
import { readRails } from "./registry";
import type { RailState } from "./registry";

/** The marker field written beside `rails` in the one `tabs/rails` row. */
export const RAILS_SEEDED_FIELD = "seeded";

/** `seeded` wrote the defaults, `marked` recorded a pre-existing order, `skipped` did nothing. */
export type RailSeedResult = "seeded" | "marked" | "skipped";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function railStateFor(
  kinds: readonly SurfaceKind[],
  chatId: string | number,
  excludeKeys?: ReadonlySet<string>,
): RailState {
  const order: string[] = [];
  for (const kind of kinds) {
    const def = surfaceFor(kind);
    // A kind removed from the table after seeding never reaches here; the row is
    // the persisted answer and the seed only ever starts from the table.
    if (def === undefined) continue;
    const key = surfaceInstanceKey(def.instance === "global" ? { kind } : { kind, chatId });
    // One host per tab: a key already open as an in-app window owns the surface
    // and must not be seeded into a rail (the window restore path relies on it).
    if (excludeKeys?.has(key) === true) continue;
    order.push(key);
  }
  return { order, active: order[0] ?? null, pinned: [] };
}

/**
 * Seeds `tabs/rails` for one UI, once. Idempotent, never overwrites an order, and
 * one merge patch (the marker plus, on the seed path, both rails). Returns what it
 * did so the boot path and tests can assert the decision instead of the bytes.
 */
export function seedRailTabs(opts: {
  store: RowStore;
  chatId: string | number;
  /** Keys already hosted as in-app windows (never seeded into a rail). */
  excludeKeys?: ReadonlySet<string>;
}): RailSeedResult {
  const value = opts.store.getState().value;
  if (isRecord(value) && value[RAILS_SEEDED_FIELD] === true) return "skipped";

  const current = readRails(value);
  if (current.left.order.length > 0 || current.right.order.length > 0) {
    opts.store.patch({ [RAILS_SEEDED_FIELD]: true });
    return "marked";
  }

  const defaults = defaultRailTabs();
  opts.store.patch({
    rails: {
      left: railStateFor(defaults.left, opts.chatId, opts.excludeKeys),
      right: railStateFor(defaults.right, opts.chatId, opts.excludeKeys),
    },
    [RAILS_SEEDED_FIELD]: true,
  });
  return "seeded";
}
