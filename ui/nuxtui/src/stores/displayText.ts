import { defineStore } from 'pinia';
import { sync } from '@/sync';

// Text as the chat's display rules show it. The server applies the rules; calls
// made in the same tick share one request and results are held until the rules
// change. Stored rows are never written.

export type DisplayTarget = 'shown_user_message' | 'shown_reply' | 'shown_party_reply';

/** The server takes at most this many texts in one request. */
const MAX_TEXTS = 256;

interface Waiting {
  target: DisplayTarget;
  text: string;
  /** Who wrote it or, for the universe, whom it answers. */
  memberId: string;
  resolve: (shown: string) => void;
}

export const useDisplayTextStore = defineStore('displayText', () => {
  let scope = '';
  const results = new Map<string, string>();
  const queues = new Map<string, Waiting[]>();
  const keyOf = (target: DisplayTarget, text: string, memberId: string): string => `${target}\n${memberId}\n${text}`;

  async function send(chatId: string, batch: Waiting[]): Promise<void> {
    let shown: readonly string[] = [];
    try {
      shown = (
        await sync.prompting.display(chatId, {
          items: batch.map(({ target, text, memberId }) => ({ target, text, ...(memberId && { member_id: memberId }) })),
        })
      ).texts;
    } catch {
      // The text as written is better than none; the next rule change retries.
    }
    batch.forEach((item, i) => item.resolve(shown[i] ?? item.text));
  }

  function flush(): void {
    for (const [chatId, waiting] of queues) {
      for (let at = 0; at < waiting.length; at += MAX_TEXTS) {
        void send(chatId, waiting.slice(at, at + MAX_TEXTS));
      }
    }
    queues.clear();
  }

  /** Forget results made under other rules or for another chat. */
  function use(next: string): void {
    if (next === scope) return;
    scope = next;
    results.clear();
  }

  function cached(target: DisplayTarget, text: string, memberId = ''): string | undefined {
    return results.get(keyOf(target, text, memberId));
  }

  /** Drop one result, such as a streamed text that has since grown. */
  function forget(target: DisplayTarget, text: string, memberId = ''): void {
    results.delete(keyOf(target, text, memberId));
  }

  function show(chatId: string, target: DisplayTarget, text: string, memberId = ''): Promise<string> {
    const asked = scope;
    return new Promise((resolve) => {
      if (queues.size === 0) setTimeout(flush, 0);
      const waiting = queues.get(chatId) ?? [];
      waiting.push({
        target,
        text,
        memberId,
        resolve: (shown) => {
          if (asked === scope) results.set(keyOf(target, text, memberId), shown);
          resolve(shown);
        },
      });
      queues.set(chatId, waiting);
    });
  }

  return { use, cached, forget, show };
});
