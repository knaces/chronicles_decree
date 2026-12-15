// Turn-details surface body (ui-remaining-surfaces.md 13 P5.4a row 13): a
// read-only inspector for one committed row, hosted in a window and in its
// popout. Identity is the instance key `turn-detail@chat:<id>#turn:<rowId>`
// (C-4); this body never reads `location.search`, because `/window/$kind` has no
// `validateSearch` and the in-app window would then disagree with the popout.
//
// One read: `useChatTurn` -> `GET /chats/{id}/turns/{turnID}` (D-4a-4). No pages
// read for the row itself, no sync snapshot, no context fetch, and no write -
// the surface has no PATCH/DELETE and no "Inspect context" link (4b owns the
// payload inspector). "Open in stream" only requests a jump (`surfaces/intents`
// `openTurn`); the stream stays the only scroll owner.
//
// A turn row id is not necessarily an opener: `createTurnPager` resolves
// boundary rows only (`chat/data/paging.ts` `isBoundaryRow`), so a tail row's
// in-stream action resolves its owning opener through the shared turn pages
// (`projectStream` over the same `chatKeys.turns` cache) and renders disabled -
// never a jump with a tail id - when the owner is not loaded.

import { useMemo } from "react";
import type { ReactElement, ReactNode } from "react";
import { Button, CopyButton } from "@mantine/core";
import { IconFileDescription } from "@tabler/icons-react";
import { ApiError } from "../../api/http";
import { isBoundaryRow } from "../../chat/data/paging";
import type { ChatTurn } from "../../chat/data/wire";
import { useChatTurn, useChatTurnPages } from "../../chat/data/use-chat-queries";
import { projectStream } from "../../chat/stream/project-stream";
import { EmptyStateBlock, ErrorBlock, SkeletonBlock } from "../../panels/state-blocks";
import { numericChatId } from "../chat-scope";
import { parseSurfaceInstance } from "../instances";
import { openTurn } from "../intents";
import { SurfaceFrame } from "../surface-frame";
import type { SurfaceProps } from "../types";
import { formatTurnTime, ownerLabel, TurnOverview } from "./overview";
import { TurnSections } from "./prompt-section";
import { TurnRawJson } from "./raw-json";

/** Why the in-stream action is inert: the row's opener is not in the pages. */
export const NOT_LOADED_REASON = "Turn not loaded in the stream";

const ACTIONS_STYLE = {
  display: "flex",
  flexWrap: "wrap",
  alignItems: "center",
  gap: "var(--ui-space-1)",
  minWidth: 0,
} as const;

const META_STYLE = {
  display: "inline-flex",
  alignItems: "center",
  gap: "var(--ui-space-2)",
  color: "var(--ui-muted)",
  minWidth: 0,
  overflowWrap: "anywhere",
} as const;

const STALE_STYLE = {
  color: "var(--ui-danger, #d9534f)",
  fontWeight: 600,
} as const;

/** Header meta: owner, role, origin, time, and the only edit signal. */
function TurnMeta({ row }: { row: ChatTurn }): ReactElement {
  const prompt = row.meta?.prompt;
  const parts = [ownerLabel(row), row.role, formatTurnTime(row.ts)];
  if (row.origin) parts.splice(2, 0, row.origin);
  return (
    <span data-ui-turn-meta="true" style={META_STYLE}>
      <span data-ui-turn-meta-text="true">{parts.filter((part) => part !== "").join(" - ")}</span>
      {prompt?.stale ? (
        <span data-ui-turn-stale="true" style={STALE_STYLE}>
          prompt stale
        </span>
      ) : null}
    </span>
  );
}

/**
 * A non-boundary row: the opener comes from the shared pages, so the observer
 * mounts only in this branch - a boundary row never opens a turns observer.
 */
function TailOpenInStream({ chatId, rowId }: { chatId: number; rowId: number }): ReactElement {
  const pages = useChatTurnPages(chatId);
  const ownerId = useMemo(() => {
    if (pages.data === undefined) return null;
    const model = projectStream({
      rows: pages.data.pages.flatMap((page) => page.turns),
      annotation: null,
      anchorId: null,
      placeholders: [],
      // Direct projection call: the revision only keys `createProjectionCache`.
      structureRev: 0,
    });
    const owner = model.items.find((item) => item.tail.some((tail) => tail.row.id === rowId));
    return owner?.opener?.id ?? null;
  }, [pages.data, rowId]);

  if (ownerId === null) {
    return (
      <Button
        size="compact-xs"
        variant="subtle"
        disabled
        data-ui-turn-action="open-stream"
        title={NOT_LOADED_REASON}
        aria-label={`Open in stream (${NOT_LOADED_REASON})`}
      >
        Open in stream
      </Button>
    );
  }
  return (
    <Button
      size="compact-xs"
      variant="subtle"
      data-ui-turn-action="open-stream"
      onClick={() => openTurn(chatId, ownerId)}
    >
      Open in stream
    </Button>
  );
}

interface TurnActionsProps {
  row: ChatTurn;
  chatId: number;
  onRefresh(): void;
}

function TurnActions({ row, chatId, onRefresh }: TurnActionsProps): ReactElement {
  const raw = useMemo(() => JSON.stringify(row, null, 2), [row]);
  return (
    <div data-ui-turn-actions="true" style={ACTIONS_STYLE}>
      <CopyButton value={String(row.id)}>
        {({ copied, copy }) => (
          <Button
            size="compact-xs"
            variant="subtle"
            data-ui-turn-action="copy-id"
            onClick={copy}
          >
            {copied ? "Copied" : "Copy id"}
          </Button>
        )}
      </CopyButton>
      <CopyButton value={raw}>
        {({ copied, copy }) => (
          <Button
            size="compact-xs"
            variant="subtle"
            data-ui-turn-action="copy-raw"
            onClick={copy}
          >
            {copied ? "Copied" : "Copy raw"}
          </Button>
        )}
      </CopyButton>
      {isBoundaryRow(row) ? (
        <Button
          size="compact-xs"
          variant="subtle"
          data-ui-turn-action="open-stream"
          onClick={() => openTurn(chatId, row.id)}
        >
          Open in stream
        </Button>
      ) : (
        <TailOpenInStream chatId={chatId} rowId={row.id} />
      )}
      <Button size="compact-xs" variant="subtle" data-ui-turn-action="refresh" onClick={onRefresh}>
        Refresh
      </Button>
    </div>
  );
}

interface TurnFrameProps {
  meta?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}

function TurnFrame({ meta, actions, children }: TurnFrameProps): ReactElement {
  return (
    <SurfaceFrame
      surface="turn-detail"
      icon={<IconFileDescription size={14} />}
      meta={meta}
      actions={actions}
    >
      {children}
    </SurfaceFrame>
  );
}

function EmptyTurn({
  title,
  description,
}: {
  title: string;
  description: string;
}): ReactElement {
  return (
    <EmptyStateBlock
      icon={<IconFileDescription size={28} />}
      title={title}
      description={description}
    />
  );
}

export default function TurnDetailSurface({ windowKey }: SurfaceProps): ReactElement {
  const parsed = parseSurfaceInstance(windowKey);
  const chatId = parsed.ok ? numericChatId(parsed.instance.chatId) : null;
  const turnId = parsed.ok ? parsed.instance.turnId ?? null : null;
  const query = useChatTurn(chatId, turnId);
  const row = query.data;

  if (chatId === null) {
    return (
      <TurnFrame>
        <EmptyTurn
          title="No chat selected."
          description="Open a chat before inspecting one of its turns."
        />
      </TurnFrame>
    );
  }
  if (turnId === null) {
    return (
      <TurnFrame>
        <EmptyTurn
          title="No turn selected."
          description="Open a turn from history or from the stream."
        />
      </TurnFrame>
    );
  }

  const notFound =
    row === undefined && query.error instanceof ApiError && query.error.status === 404;
  const message =
    query.error instanceof Error ? query.error.message : "The turn request failed.";

  return (
    <TurnFrame
      meta={row === undefined ? undefined : <TurnMeta row={row} />}
      actions={
        row === undefined ? undefined : (
          <TurnActions row={row} chatId={chatId} onRefresh={() => void query.refetch()} />
        )
      }
    >
      {query.isPending && row === undefined ? (
        <SkeletonBlock variant="panel" label="Loading turn" />
      ) : null}
      {notFound ? (
        <EmptyTurn
          title="Turn not found."
          description="It may have been deleted, or the chat was rebuilt."
        />
      ) : null}
      {query.isError && !notFound && row === undefined ? (
        <ErrorBlock
          title="Turn could not be loaded"
          message={message}
          retry={() => void query.refetch()}
        />
      ) : null}
      {query.isError && row !== undefined ? (
        <ErrorBlock
          title="The turn view is out of date"
          message="Showing the last known row."
          retry={() => void query.refetch()}
        />
      ) : null}
      {row === undefined ? null : (
        <div data-ui-turn-content="true" data-ui-ready="surface">
          <TurnOverview row={row} />
          <TurnSections row={row} />
          <TurnRawJson row={row} />
        </div>
      )}
    </TurnFrame>
  );
}
