// The real chat stream host (ui-chat-stream.md 9 Phase B1). It binds the
// landed data layer to the frozen stream surface: one overlay, one projection,
// one virtualizer, one scroll owner. It mounts no second store, no card-level
// scroll, and no route (P5 owns the mount point).
//
// States: the sync snapshot seeds the overlay (`use-chat-stream.ts`); until it
// has, the host renders the state kit's skeleton, and a failed snapshot read
// renders the retryable error block. The stream itself reports the projection
// status through its own `data-ui-state`.

import { useCallback } from "react";
import type { ReactElement } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { ChatStream } from "../stream/chat-stream";
import type { StreamTurnContext } from "../stream/chat-stream";
import { StreamTurn } from "../stream/stream-turn";
import type { ChatTurn, TurnItem } from "../stream/types";
import type { TurnPager } from "../data/paging";
import { ErrorBlock, SkeletonBlock } from "../../panels/state-blocks";
import { useChatStream } from "./use-chat-stream";
import type { ChatActions, ChatHostClient } from "./actions";

export interface ChatStreamHostProps {
  chatId: number;
  client?: ChatHostClient;
  queryClient?: QueryClient;
  pager?: TurnPager;
  /** Replaces the default B1 menu actions. */
  actions?: ChatActions;
  /** External notice tap; the message also renders inside the stream. */
  onNotice?(message: string): void;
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
  const { model, ui, stageText, actions: resolvedActions, systemRows, anchorId } = view;

  const renderTurn = useCallback(
    (item: TurnItem, ctx: StreamTurnContext): ReactElement => {
      const current = item.opener !== null && item.opener.id === anchorId;
      const rows: ChatTurn[] = current ? systemRows : [];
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
          openerVariants={null}
          onVariant={resolvedActions.onVariant}
          reasoningFor={view.reasoningFor}
          mediaFor={view.mediaFor}
          memberNameFor={view.memberNameFor}
        />
      );
    },
    [model, ui, stageText, resolvedActions, systemRows, anchorId, view],
  );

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
      notice={view.notice ?? undefined}
      pendingTurns={view.pendingTurns}
      uiStore={ui}
      onRequestTurn={requestTurn}
      onNotice={view.notify}
      renderTurn={renderTurn}
    />
  );
}
