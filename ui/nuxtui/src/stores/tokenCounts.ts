import { defineStore } from 'pinia';
import { sync } from '@/sync';

// Token counts for text fields. Calls made in the same tick for the same
// connection share one request, so a form full of fields asks once.

export interface TokenCountResult {
  count: number;
  /** Tokenizer the server used; `rune` counts characters. */
  encoding: string;
}

/** The server takes at most this many texts in one request. */
const MAX_TEXTS = 1024;

interface Waiting {
  text: string;
  resolve: (result: TokenCountResult) => void;
  reject: (err: unknown) => void;
}

export const useTokenCountsStore = defineStore('tokenCounts', () => {
  const queues = new Map<string, Waiting[]>();

  async function send(connectionId: string, batch: Waiting[]): Promise<void> {
    try {
      const res = await sync.prompting.tokens.count({
        texts: batch.map((item) => item.text),
        ...(connectionId ? { connection_id: connectionId } : {}),
      });
      batch.forEach((item, i) => {
        item.resolve({ count: res.counts[i] ?? 0, encoding: res.encoding });
      });
    } catch (err) {
      for (const item of batch) item.reject(err);
    }
  }

  function flush(): void {
    for (const [connectionId, waiting] of queues) {
      for (let at = 0; at < waiting.length; at += MAX_TEXTS) {
        void send(connectionId, waiting.slice(at, at + MAX_TEXTS));
      }
    }
    queues.clear();
  }

  /** Count one text; no connection counts with the server's default tokenizer. */
  function count(text: string, connectionId: string | null): Promise<TokenCountResult> {
    return new Promise((resolve, reject) => {
      if (queues.size === 0) setTimeout(flush, 0);
      const key = connectionId ?? '';
      const waiting = queues.get(key) ?? [];
      waiting.push({ text, resolve, reject });
      queues.set(key, waiting);
    });
  }

  return { count };
});
