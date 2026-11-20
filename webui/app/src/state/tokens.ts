import { api } from "../api/client";
import { store } from "./store";

// One small client cache for editor token counts (D-094). The server owns the
// real tokenizer; the browser only dedupes identical texts per connection so
// typing in one field does not re-count every other editor field.

const CACHE_LIMIT = 800;
const cache = new Map<string, number>();

/** Connection whose tokenizer should count editor text. */
export function tokenConnectionId(): number {
  const chat = store.chatInfo?.connection_id ?? 0;
  if (chat > 0) return chat;
  try {
    const last = Number(localStorage.getItem("chronicles.lastChatConnection") ?? 0);
    if (Number.isFinite(last) && last > 0) return last;
  } catch {
    // storage unavailable
  }
  return 0;
}

function remember(key: string, count: number): void {
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(key, count);
}

/**
 * Counts one or more texts with the resolved connection tokenizer and returns
 * per-text counts plus their sum. Cached texts are skipped; uncached texts go
 * in one request.
 */
export async function countTexts(
  texts: string[],
  connectionId = tokenConnectionId(),
): Promise<{ counts: number[]; tokens: number; encoding: string }> {
  if (texts.length === 0) return { counts: [], tokens: 0, encoding: "" };
  const results: Array<number | undefined> = new Array(texts.length);
  const pending: Array<{ index: number; key: string; text: string }> = [];
  texts.forEach((text, index) => {
    const key = `${connectionId}\u0000${text}`;
    const hit = cache.get(key);
    if (hit === undefined) pending.push({ index, key, text });
    else results[index] = hit;
  });
  let encoding = "";
  if (pending.length > 0) {
    const res = await api.tokens.count({
      texts: pending.map((item) => item.text),
      connectionId,
    });
    encoding = res.encoding;
    (res.counts ?? []).forEach((count, index) => {
      const item = pending[index];
      if (!item) return;
      results[item.index] = count;
      remember(item.key, count);
    });
  }
  const counts = results.map((value) => value ?? 0);
  return {
    counts,
    tokens: counts.reduce((sum, value) => sum + value, 0),
    encoding,
  };
}

/** Counts a single text (or returns 0 for empty input without a round trip). */
export async function countText(
  text: string,
  connectionId = tokenConnectionId(),
): Promise<number> {
  if (!text) return 0;
  return (await countTexts([text], connectionId)).counts[0] ?? 0;
}
