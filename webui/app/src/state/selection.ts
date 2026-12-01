// Range selection for bulk post deletion (selected post → newest reply).
import type { ChatTurn } from "../api/types";

export interface SelectionState {
  active: boolean;
  /** Anchor turn id; 0 = the newest group (tail). */
  fromTurnId: number | null;
}

const listeners = new Set<(state: SelectionState) => void>();
let current: SelectionState = { active: false, fromTurnId: null };

function emit(): void {
  for (const listener of listeners) listener(current);
}

export function selectionState(): SelectionState {
  return current;
}

export function subscribeSelection(fn: (state: SelectionState) => void): () => void {
  listeners.add(fn);
  fn(current);
  return () => listeners.delete(fn);
}

export function beginSelection(fromTurnId: number | null = null): void {
  current = { active: true, fromTurnId };
  emit();
}

export function selectFrom(fromTurnId: number | null): void {
  current = { active: true, fromTurnId };
  emit();
}

export function cancelSelection(): void {
  if (!current.active && current.fromTurnId === null) return;
  current = { active: false, fromTurnId: null };
  emit();
}

/** Committed turn ids covered by the current anchor (empty when inactive). */
export function selectedTurnIds(turns: ChatTurn[]): Set<number> {
  const { active, fromTurnId } = current;
  if (!active || fromTurnId === null) return new Set();
  if (fromTurnId === 0) {
    if (turns.length === 0) return new Set();
    let start = turns[turns.length - 1];
    for (let i = turns.length - 1; i >= 0; i--) {
      if (turns[i].role === "user") {
        start = turns[i];
        break;
      }
    }
    return new Set(
      turns.filter((turn) => turn.position >= start.position).map((turn) => turn.id),
    );
  }
  const anchor = turns.find((turn) => turn.id === fromTurnId);
  if (!anchor) return new Set();
  return new Set(
    turns
      .filter((turn) => turn.position >= anchor.position)
      .map((turn) => turn.id),
  );
}

/** Committed posts that the delete will remove. */
export function selectedCount(turns: ChatTurn[]): number {
  if (!current.active || current.fromTurnId === null) return 0;
  return selectedTurnIds(turns).size;
}
