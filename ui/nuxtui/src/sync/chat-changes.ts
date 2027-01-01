// Counts what the sync worker writes into the stored messages, pictures and live
// replies of a chat, so a snapshot or a page of history read before such a write
// can be told from a fresh one.

const changes = new Map<string, number>();

export function noteChatChange(chatId: string): void {
  changes.set(chatId, chatChanges(chatId) + 1);
}

export function chatChanges(chatId: string): number {
  return changes.get(chatId) ?? 0;
}
