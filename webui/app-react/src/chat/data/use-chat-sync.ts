// Chat sync subscription (ui-chat-stream.md 7). The snapshot seeds the
// overlay once per epoch (and again after a gap), the SSE stream applies the
// events, and a gap clears the annotation without touching the anchor:
// `markGap()` drops stages and placeholders, then the caller invalidates
// `sync` + `turns` so the snapshot reseeds the scope.
//
// The cursor is the server `seq` carried in the SSE `id`. A duplicate id
// (a snapshot racing a live delta) is skipped; a hole means the replay ring
// no longer covers the cursor. Health is the overlay's own field, never the
// server's `chat_sync` capability: capability says the route exists, not that
// this client is current (ui-chat-stream.md 3 trap).

import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { streamSSE } from "../../api/http";
import type { SseFrame } from "../../api/http";
import type { ChatSyncSnapshot, SyncEventData } from "./wire";
import type { ChatOverlayStore } from "../state/chat-overlay";
import { chatKeys } from "./keys";

const RECONNECT_BASE_MS = 500;
const RECONNECT_MAX_MS = 30_000;

/** Implemented beside the overlay registry; re-exported for this module. */
export { useChatHealth } from "./use-chat-queries";

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

export function invalidateChatSync(queryClient: QueryClient, chatId: number): void {
  void queryClient.invalidateQueries({ queryKey: chatKeys.sync(chatId) });
}

export function invalidateChatTurns(queryClient: QueryClient, chatId: number): void {
  void queryClient.invalidateQueries({ queryKey: chatKeys.turns(chatId) });
}

/** A gap or an epoch change: the annotation and the rows are both stale. */
export function invalidateChatQueries(queryClient: QueryClient, chatId: number): void {
  invalidateChatSync(queryClient, chatId);
  invalidateChatTurns(queryClient, chatId);
}

export interface ChatStreamSyncOptions {
  chatId: number;
  overlay: ChatOverlayStore;
  /** The `GET /chats/{id}/sync` result; undefined until the first read. */
  snapshot: ChatSyncSnapshot | undefined;
}

/**
 * Seeds the overlay from the snapshot and keeps it live over SSE. Must run
 * inside the chat `QueryClientProvider`.
 */
export function useChatSyncStream({
  chatId,
  overlay,
  snapshot,
}: ChatStreamSyncOptions): void {
  const queryClient = useQueryClient();
  const seededEpoch = useRef<number | null>(null);

  useEffect(() => {
    if (!snapshot) return;
    const state = overlay.getState();
    const reseed = seededEpoch.current !== snapshot.epoch || state.health === "gap" || state.health === "unknown";
    if (!reseed) return;
    const { epochChanged } = overlay.applySnapshot(snapshot);
    seededEpoch.current = snapshot.epoch;
    if (epochChanged) invalidateChatQueries(queryClient, chatId);
  }, [snapshot, overlay, chatId, queryClient]);

  const ready = snapshot !== undefined;

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    let alive = true;
    let attempt = 0;

    const handleFrame = (frame: SseFrame): void => {
      attempt = 0;
      let payload: unknown = null;
      if (frame.data !== "") {
        try {
          payload = JSON.parse(frame.data);
        } catch {
          return;
        }
      }
      const seq = frame.id !== null && frame.id !== "" ? Number(frame.id) : undefined;

      if (frame.event === "sync_snapshot") {
        const previous = overlay.getState().epoch;
        const next = payload as ChatSyncSnapshot;
        overlay.applySnapshot(next);
        seededEpoch.current = next.epoch;
        if (previous !== 0 && previous !== next.epoch) invalidateChatQueries(queryClient, chatId);
        return;
      }

      if (overlay.getState().health === "offline") overlay.resumeLive();

      const current = overlay.getState();
      if (seq !== undefined && Number.isFinite(seq)) {
        if (seq <= current.seq) return;
        if (seq > current.seq + 1) {
          // The ring no longer covers the cursor: drop swipes and placeholders,
          // keep the anchor, refetch the authoritative view.
          overlay.markGap();
          invalidateChatQueries(queryClient, chatId);
          overlay.applyEvent(frame.event, payload, seq);
          return;
        }
      }

      overlay.applyEvent(frame.event, payload, seq);

      if (frame.event === "current_turn_reset" || frame.event === "current_turn_closed") {
        // The turn scope changed and the overlay cleared its stages by
        // contract; reseed the new scope from the snapshot.
        invalidateChatSync(queryClient, chatId);
        return;
      }
      if (frame.event === "history_patch" || frame.event === "history_delete") {
        invalidateChatTurns(queryClient, chatId);
        return;
      }
      if (frame.event === "turn_committed") {
        const data = (payload ?? {}) as SyncEventData;
        if (data.slot === "user" || data.slot === "greeting") {
          invalidateChatSync(queryClient, chatId);
        }
      }
    };

    const connect = async (): Promise<void> => {
      while (alive) {
        const state = overlay.getState();
        const path = `/chats/${chatId}/sync/events?after=${state.seq}&epoch=${state.epoch}`;
        try {
          await streamSSE(path, { signal: controller.signal, onEvent: handleFrame });
          if (!alive) return;
          overlay.markOffline();
        } catch {
          if (!alive || controller.signal.aborted) return;
          overlay.markOffline();
        }
        if (!alive) return;
        attempt += 1;
        const delay = Math.min(RECONNECT_BASE_MS * 2 ** (attempt - 1), RECONNECT_MAX_MS);
        await sleep(delay, controller.signal);
      }
    };

    void connect();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [ready, chatId, overlay, queryClient]);
}
