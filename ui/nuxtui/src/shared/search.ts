import type { ChatSearchHit, ChatSearchSnippetPart } from '@/contracts/wire.generated';

/** The server's matched runs; without them (browsing) the start of the row. */
export function searchHitParts(hit: ChatSearchHit): ChatSearchSnippetPart[] {
  if (hit.snippet?.length) return hit.snippet;
  const text = (hit.row.text ?? '').replace(/\s+/g, ' ').trim();
  return [{ text: text.length > 160 ? `${text.slice(0, 157)}...` : text, match: false }];
}
