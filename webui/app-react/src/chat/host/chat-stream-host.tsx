// The real chat stream host (ui-chat-stream.md 9 Phase B2). It binds the landed
// data layer to the frozen stream surface: one overlay, one projection, one
// virtualizer, one scroll owner. It mounts no second store, no card-level
// scroll, no route, and no poller; `chat/host/chat-page.tsx` is the `/chat/<id>`
// mount point that composes it with the composer and the job surfaces.
//
// States: the sync snapshot seeds the overlay and feeds the job store
// (`use-chat-stream.ts`); until the snapshot and the rows are loaded the host
// renders the state kit's skeleton, and a failed snapshot read renders the
// retryable error block. The stream reports its own projection status through
// `data-ui-state`; the host adds the out-of-sync banner and the turn notice
// derived from `reply-job.ts` (error/cancelled), and reports the error phase as
// the stream root's layered error state (8.1).

import { useCallback, useMemo } from "react";
import type { ReactElement, ReactNode } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { ChatStream } from "../stream/chat-stream";
import type { StreamTurnContext } from "../stream/chat-stream";
import { StreamTurn } from "../stream/stream-turn";
import { TurnNotice } from "../stream/turn-notice";
import type { ChatTurn, TurnItem } from "../stream/types";
import type { TurnPager } from "../data/paging";
import type { OverlayHealth } from "../state/chat-overlay";
import { ErrorBlock, SkeletonBlock } from "../../panels/state-blocks";
import { useReplyAnnouncements } from "./reply-announcements";
import { useChatStream } from "./use-chat-stream";
import type { ChatActions, ChatHostClient } from "./actions";

export interface ChatStreamHostProps {
  chatId: number;
  client?: ChatHostClient;
  queryClient?: QueryClient;
  pager?: TurnPager;
  /** Replaces the default B2 menu actions. */
  actions?: ChatActions;
  /** External notice tap; the message also renders inside the stream. */
  onNotice?(message: string): void;
}

const BANNER_STYLE = { minWidth: 0 };

/** Stream health, minus the healthy states: gap asks for a resync, offline waits. */
function syncBanner(health: OverlayHealth, resync: () => void): ReactElement | null {
  if (health === "gap") {
    return (
      <div data-ui-surface="chat-sync-banner" style={BANNER_STYLE}>
        <ErrorBlock
          title="Chat stream out of sync"
          message="The stream missed an update. Resync to rebuild the chat view."
          retry={resync}
          retryLabel="Resync"
          minHeight={0}
        />
      </div>
    );
  }
  if (health === "offline") {
    return (
      <div data-ui-surface="chat-sync-banner" style={BANNER_STYLE}>
        <ErrorBlock
          title="Reconnecting"
          message="Lost the chat stream. Reconnecting..."
          minHeight={0}
        />
      </div>
    );
  }
  return null;
}

export function ChatStreamHost({
  chatId,
  client,
  queryClient,
  pager,
  actions,
  onNotice,
}: ChatStreamHostProps): ReactElement {
  const view = useChatStream({ chatId, client, queryClient, pager, actions, onNotice });
  // The reply lifecycle is announced once per document, from the host that owns
  // the projection; the composer and the turn notice only render it.
  useReplyAnnouncements(chatId);
  const { model, ui, stageText, actions: resolvedActions, systemRows, anchorId } = view;

  // The notice belongs to the newest turn: the one whose boundary owns the
  // failed or cancelled attempt.
  const lastTurn = useMemo<TurnItem | null>(() => {
    for (let at = model.items.length - 1; at >= 0; at -= 1) {
      const item = model.items[at];
      if (item.kind !== "orphan") return item;
    }
    return null;
  }, [model.items]);

  const turnNotice = useMemo<ReactNode>(() => {
    if (view.replyJob.phase === "error") {
      return (
        <TurnNotice
          kind="error"
          message={view.replyJob.error}
          requestId={view.replyJob.requestId}
          repair={lastTurn ? resolvedActions.repairActions(lastTurn) : []}
        />
      );
    }
    if (view.replyJob.phase === "cancelled") return <TurnNotice kind="cancelled" />;
    return undefined;
  }, [view.replyJob, lastTurn, resolvedActions]);

  const renderTurn = useCallback(
    (item: TurnItem, ctx: StreamTurnContext): ReactElement => {
      const current = item.opener !== null && item.opener.id === anchorId;
      const rows: ChatTurn[] = current ? systemRows : [];
      const last = lastTurn !== null && item.key === lastTurn.key;
      return (
        <StreamTurn
          model={model}
          item={item}
          ctx={ctx}
          ui={ui}
          stageText={stageText}
          systemRows={rows}
          actions={resolvedActions.rowActions}
          groupActions={resolvedActions.groupActions(item)}
          openerActions={resolvedActions.openerActions(item)}
          openerVariants={resolvedActions.greetingVariants(item)}
          onVariant={resolvedActions.onVariant}
          notice={last ? turnNotice : undefined}
          onStop={resolvedActions.stop}
          onGenerate={() => resolvedActions.generateReplies(item)}
          generateDisabled={!resolvedActions.canGenerateReplies(item)}
          generateReason={resolvedActions.generateReason(item)}
          variantGate={resolvedActions.variantGate}
          reasoningFor={view.reasoningFor}
          mediaFor={view.mediaFor}
          memberNameFor={view.memberNameFor}
        />
      );
    },
    [model, ui, stageText, resolvedActions, systemRows, anchorId, lastTurn, turnNotice, view],
  );

  // Without a turn to carry the notice, the failure has nowhere else to go.
  const notice = useMemo<ReactNode>(() => {
    const banner = syncBanner(view.syncHealth, view.resync);
    const tailNotice = lastTurn === null ? turnNotice : undefined;
    if (!banner && !view.notice && !tailNotice) return undefined;
    return (
      <>
        {banner}
        {view.notice ?? null}
        {tailNotice ?? null}
      </>
    );
  }, [view.syncHealth, view.resync, view.notice, lastTurn, turnNotice]);

  const requestTurn = view.requestTurn;

  if (view.failed) {
    return (
      <ErrorBlock
        title="Chat stream unavailable"
        message="The chat view could not be loaded. Retry to reconnect."
        retry={view.retry}
      />
    );
  }
  if (!view.ready) {
    return <SkeletonBlock variant="rows" label="Loading chat stream" />;
  }

  return (
    <ChatStream
      model={model}
      notice={notice}
      error={view.replyJob.phase === "error"}
      pendingTurns={view.pendingTurns}
      uiStore={ui}
      onRequestTurn={requestTurn}
      onNotice={view.notify}
      renderTurn={renderTurn}
    />
  );
}
