// Context payload read (ui-remaining-surfaces.md 13 P5.4b D-4b-3). One
// `GET /chats/{id}/context` per open, explicit Refresh only: `refetchOnWindowFocus`
// is off and nothing polls. A focus refetch would rebuild the payload on every
// window switch (D-11), and a second writer is the D-166 defect the context
// inspector replaces; this module only reads.
//
// `chatKeys.context` is the only key: the inspector's Refresh is `refetch()` on
// this query, never a second fetch path or an invalidation of the stream.

import { useQuery } from "@tanstack/react-query";
import { apiJSON } from "../../api/http";
import { chatKeys } from "./keys";
import type { ScrollPayload } from "./wire";

/** `GET /chats/{id}/context` (chat_routes.go:94): a bare `scroll.Payload`. */
export function fetchContext(chatId: number): Promise<ScrollPayload> {
  return apiJSON<ScrollPayload>(`/chats/${chatId}/context`);
}

/**
 * The inspector's one payload read. Dormant until the chat id is a positive
 * integer; the null branch keeps one key tuple shape and issues no request.
 */
export function useChatContext(chatId: number | null) {
  const scoped = chatId !== null && Number.isInteger(chatId) && chatId > 0 ? chatId : null;
  return useQuery({
    queryKey: chatKeys.context(scoped ?? 0),
    queryFn: () => {
      if (scoped === null) throw new Error("context read requested without a chat id");
      return fetchContext(scoped);
    },
    enabled: scoped !== null,
    refetchOnWindowFocus: false,
  });
}
