// The `"turn"` menu source (ui-composer-jobs.md C-13 5.13.5, P2-9). One
// resolver per surface so the pointer context menu (and Shift+F10) resolves the
// identical list the bar's kebab renders: the caller passes the same
// `restActions(target.actions, target.variant)` it gives the kebab.
//
// No module-level side effect: importing this file registers nothing; the
// consumer owns the call and the returned unregister function.

import { registerMenuSource } from "../../shell/menu";
import type { MenuAction } from "../../shell/menu";
import { isTurnActionVariant } from "./action-groups";
import type { TurnActionMenuTarget } from "./action-groups";

/** The registry hands an `unknown` target; only the bar's shape resolves. */
function asTurnActionMenuTarget(target: unknown): TurnActionMenuTarget | null {
  if (typeof target !== "object" || target === null) return null;
  const candidate = target as Partial<TurnActionMenuTarget>;
  if (!Array.isArray(candidate.actions)) return null;
  if (!isTurnActionVariant(candidate.variant)) return null;
  if (typeof candidate.live !== "boolean") return null;
  return {
    actions: candidate.actions,
    variant: candidate.variant,
    live: candidate.live,
  };
}

export function registerTurnMenuSource(
  resolver: (target: TurnActionMenuTarget) => MenuAction[],
): () => void {
  return registerMenuSource("turn", (target) => {
    const resolved = asTurnActionMenuTarget(target);
    return resolved ? resolver(resolved) : [];
  });
}
