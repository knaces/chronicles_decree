// One Query client for the chat data layer (ui-chat-stream.md 7). Query owns
// domain data: the sync snapshot, turn pages, session, and images. UI-only
// state (overlay, stream-ui) never lives here. The singleton is created once
// per document so a remount does not throw away pages, and `gcTime` keeps a
// recently closed chat warm without pinning it forever.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import type { ReactElement, ReactNode } from "react";

export const CHAT_QUERY_DEFAULTS = {
  retry: 1,
  staleTime: 15_000,
  gcTime: 300_000,
  refetchOnWindowFocus: false,
} as const;

let client: QueryClient | null = null;

/** The document-scoped chat Query client. */
export function getChatQueryClient(): QueryClient {
  if (!client) {
    client = new QueryClient({
      defaultOptions: { queries: { ...CHAT_QUERY_DEFAULTS } },
    });
  }
  return client;
}

/**
 * Provides the chat Query client. `createElement` keeps this a `.ts` module:
 * the only thing it adds over `QueryClientProvider` is the singleton choice.
 */
export function ChatQueryProvider({ children }: { children: ReactNode }): ReactElement {
  return createElement(QueryClientProvider, { client: getChatQueryClient() }, children);
}
