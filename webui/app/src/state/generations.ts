import type { ChatTurn } from "../api/types";

/** The current generation group: assistant/party turns after the last user turn. */
export function currentGenerationTurns(turns: ChatTurn[]): ChatTurn[] {
  let lastUser = -1;
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i].role === "user") {
      lastUser = i;
      break;
    }
  }
  if (lastUser < 0) return [];
  return turns.slice(lastUser + 1).filter((turn) => turn.role === "assistant");
}

/** Latest current-turn response per member (0 = universe/main). */
export function latestGenerationByMember(turns: ChatTurn[]): Map<number, ChatTurn> {
  const out = new Map<number, ChatTurn>();
  for (const turn of currentGenerationTurns(turns)) {
    out.set(turn.member ?? 0, turn);
  }
  return out;
}
