// Starred window/popout body (ui-remaining-surfaces.md 13 P5.4b rows 11-12,
// 9.9): one favorites read over `SurfaceFrame`, the cap-locked "n / 24" header,
// rows with insert/move/remove, and the two-step new-entry dialog.
//
// Insert is the only composer write: `insertComposer` appends through the draft
// seam in the master and names the same text in an `APP_INTENT` from a popout.
// The surface never calls `setText` and never focuses the composer.
//
// Reorder is one full-order POST after the move (D-4b-7). Every write
// invalidates; the list is never optimistically cloned. No drag, no entry-spec
// editor (D-4b-8): advanced fields stay in the lorebook window.

import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { ActionIcon, Alert, Button, Group, Text } from "@mantine/core";
import { IconRefresh, IconStar } from "@tabler/icons-react";
import type { FavoriteView } from "../../chat/data/wire";
import { EmptyStateBlock, ErrorBlock, SkeletonBlock } from "../../panels/state-blocks";
import { confirm } from "../../shell/dialogs";
import { numericChatOf } from "../chat-scope";
import { insertComposer } from "../intents";
import { SurfaceFrame } from "../surface-frame";
import type { SurfaceProps } from "../types";
import { openNewEntryDialog } from "./new-entry-dialog";
import { StarredRow } from "./starred-row";
import {
  FAVORITES_CAP,
  firstFreeNoteName,
  starredErrorMessage,
  useFavorites,
  useStarredWrites,
} from "./starred-queries";

const LIST_STYLE = {
  display: "flex",
  flexDirection: "column",
  minWidth: 0,
} as const;

const NOTICE_STYLE = { padding: "6px 8px" } as const;

function StarredBody({ chatId }: { chatId: number }): ReactElement {
  const favorites = useFavorites(chatId);
  const writes = useStarredWrites(chatId);
  const [busy, setBusy] = useState(false);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  const rows = favorites.data ?? [];
  const atCap = rows.length >= FAVORITES_CAP;
  const hasFrame = favorites.data !== undefined;
  const loadError =
    favorites.error instanceof Error ? favorites.error.message : "The favorites request failed.";

  useEffect(() => {
    if (!hasFrame) return undefined;
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, [hasFrame]);

  /** One write at a time: a reorder races nothing and the error stays inline. */
  const run = (action: () => Promise<void>): void => {
    if (busy) return;
    setBusy(true);
    setMutationError(null);
    void action()
      .catch((failure: unknown) => setMutationError(starredErrorMessage(failure)))
      .finally(() => setBusy(false));
  };

  const move = (index: number, delta: -1 | 1): void => {
    const next = [...rows];
    const target = next[index];
    if (target === undefined) return;
    next.splice(index, 1);
    next.splice(index + delta, 0, target);
    run(() => writes.reorder(next.map((row) => row.id)));
  };

  const remove = (favorite: FavoriteView): void => {
    confirm({
      title: "Remove starred entry",
      body: `Remove "${favorite.name}" from the starred list? The lorebook entry is kept.`,
      confirmLabel: "Remove",
      destructive: true,
      onConfirm: () => run(() => writes.remove(favorite.id)),
    });
  };

  const openNew = (): void => {
    if (atCap || !hasFrame) return;
    openNewEntryDialog({
      initialName: firstFreeNoteName(rows.map((row) => row.name)),
      create: (name, note) => writes.createNote(name, note),
      star: (name) => writes.add(name),
    });
  };

  return (
    <SurfaceFrame
      surface="starred"
      icon={<IconStar size={14} />}
      meta={<span data-ui-starred-count="true">{`${rows.length} / ${FAVORITES_CAP}`}</span>}
      actions={
        <Group gap="xs" wrap="nowrap">
          <Button
            size="compact-xs"
            variant="light"
            data-ui-starred-new="true"
            disabled={busy || !hasFrame || atCap}
            title={atCap ? `At most ${FAVORITES_CAP} starred entries.` : undefined}
            onClick={openNew}
          >
            New entry
          </Button>
          <ActionIcon
            variant="subtle"
            size="sm"
            aria-label="Refresh starred entries"
            data-ui-starred-refresh="true"
            onClick={() => void favorites.refetch()}
          >
            <IconRefresh size={14} />
          </ActionIcon>
        </Group>
      }
    >
      {favorites.isPending && !hasFrame ? (
        <SkeletonBlock variant="rows" label="Loading starred entries" />
      ) : null}
      {favorites.isError && !hasFrame ? (
        <ErrorBlock
          title="Starred could not be loaded"
          message={loadError}
          retry={() => void favorites.refetch()}
        />
      ) : null}
      {hasFrame ? (
        <div
          data-ui-ready={ready ? "surface" : undefined}
          style={{ display: "flex", flexDirection: "column" }}
        >
          {favorites.isError ? (
            <ErrorBlock
              title="The starred list is out of date"
              message="Showing the last known list."
              retry={() => void favorites.refetch()}
            />
          ) : null}
          {atCap ? (
            <Text size="xs" c="dimmed" style={NOTICE_STYLE} data-ui-starred-cap="true">
              {`At most ${FAVORITES_CAP} starred entries. Remove one to add another.`}
            </Text>
          ) : null}
          {mutationError !== null ? (
            <Alert color="red" p="xs" style={NOTICE_STYLE} data-ui-starred-mutation-error="true">
              {mutationError}
            </Alert>
          ) : null}
          {rows.length === 0 ? (
            <EmptyStateBlock
              icon={<IconStar size={28} />}
              title="No starred entries."
              description="Star a lorebook entry to keep it here."
            />
          ) : (
            <div data-ui-starred-list="true" style={LIST_STYLE}>
              {rows.map((row, index) => (
                <StarredRow
                  key={row.id}
                  favorite={row}
                  first={index === 0}
                  last={index === rows.length - 1}
                  busy={busy}
                  onInsert={() => insertComposer(chatId, row.spec?.description ?? "")}
                  onUp={() => move(index, -1)}
                  onDown={() => move(index, 1)}
                  onRemove={() => remove(row)}
                />
              ))}
            </div>
          )}
        </div>
      ) : null}
    </SurfaceFrame>
  );
}

export default function StarredPanel({ windowKey }: SurfaceProps): ReactElement {
  const chatId = numericChatOf(windowKey, "starred");

  if (chatId === null) {
    return (
      <SurfaceFrame surface="starred" icon={<IconStar size={14} />}>
        <EmptyStateBlock
          icon={<IconStar size={28} />}
          title="No chat selected."
          description="Open a chat to manage its starred entries."
        />
      </SurfaceFrame>
    );
  }

  return <StarredBody chatId={chatId} />;
}
