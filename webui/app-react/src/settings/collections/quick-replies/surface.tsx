// The quick-replies settings collection (ui-collections-guided.md 6.3, 7.2,
// 8.1, 10). One workspace, one detail editor, and the one footer the host hands
// in: the surface places `props.actions` in `CollectionDetail.footer` and never
// renders a second bar. The create row is the typed `qr:new` selection; entering
// it remembers the previous row (`previousSelectionForNew`) and Cancel returns
// there after the leave guard.
//
// The list is the collection's own read state (one `GET /quickreplies`), because
// a collection has no defaults slice and the draft channel is per entity. Every
// command that writes a row reloads the list and adopts the reloaded token, so a
// later Save is conditional on fresh data (plan 7.1).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { Button, Group, Stack, Text } from "@mantine/core";
import { IconBolt } from "@tabler/icons-react";
import type { QuickReply } from "../../../api/entities";
import { BULK_CAP } from "../../../collections/bulk";
import type { BulkProgress } from "../../../collections/bulk";
import { CollectionDetail } from "../../../collections/collection-detail";
import { CollectionList } from "../../../collections/collection-list";
import type { CollectionRowData } from "../../../collections/collection-list";
import type { CollectionRowAction } from "../../../collections/collection-row";
import { CollectionWorkspace } from "../../../collections/collection-workspace";
import { previousSelectionForNew } from "../../../collections/keys";
import { nextSelectionAfterDelete } from "../../../collections/selection";
import type { CollectionSelection } from "../../../collections/selection";
import type { EntryKey } from "../../../collections/types";
import { ActionRegion } from "../../../editor/action-region";
import type { ActionRegionDestructive, ActionRegionProps } from "../../../editor/action-region";
import { getChannelState } from "../../../editor/draft-store";
import { requestLeave, requestSwitch } from "../../../editor/leave-guard";
import { EmptyStateBlock } from "../../../panels/state-blocks";
import { confirm } from "../../../shell/dialogs";
import { assertCanLeave } from "../../../shell/tabs/dirty-guard";
import type {
  CollectionSurfaceDef,
  CollectionSurfaceProps,
} from "../surface";
import {
  adoptQuickReplyToken,
  deleteQuickReplyEntity,
  deleteQuickRepliesBulk,
  duplicateQuickReply,
  isQuickReplyNew,
  loadQuickReplyRows,
  optimisticReorder,
  quickReplyBulkCopy,
  quickReplyChannelId,
  quickReplyChannels,
  quickReplyNameOf,
  quickReplySelection,
  reorderQuickReplyRows,
} from "./commands";
import { QuickReplyEditor } from "./editor";
import { exportQuickReplies } from "./export";
import {
  QUICK_REPLY_KIND,
  QUICK_REPLY_NEW_ID,
  QUICK_REPLY_ROW_HEIGHT,
  QUICK_REPLY_SORTS,
  filterQuickReplies,
  moveQuickReplyNames,
  quickReplyBadges,
  quickReplyCategories,
  quickReplyMeta,
  sortQuickReplies,
  toQuickReplyRow,
} from "./rows";
import type { QuickReplyDraft, QuickReplyRow, QuickReplySort } from "./rows";

const REORDER_FAILED = "Could not save the new order. The previous order is restored.";

function messageOf(failure: unknown): string {
  if (failure instanceof Error && failure.message !== "") return failure.message;
  return "The quick replies could not be loaded.";
}

const BAR_STYLE = { borderTop: "1px solid var(--ui-border)", padding: "var(--ui-space-1)" };

interface BulkBarProps {
  count: number;
  busy: boolean;
  progress: BulkProgress | null;
  copy: string | null;
  deleteDisabled: boolean;
  onClear(): void;
  onDelete(): void;
}

/** The list-bottom bulk bar: count, Clear, Delete, the copy, and progress. */
function BulkBar({
  count,
  busy,
  progress,
  copy,
  deleteDisabled,
  onClear,
  onDelete,
}: BulkBarProps): ReactElement {
  return (
    <Stack gap={4} data-ui-qr-bulk style={BAR_STYLE}>
      <Group gap="xs" wrap="nowrap">
        <Text size="xs" data-ui-bulk-count>
          {busy && progress !== null
            ? `${progress.index} of ${progress.total}`
            : `${count} selected`}
        </Text>
        <Button size="compact-xs" variant="default" disabled={busy} onClick={onClear}>
          Clear
        </Button>
        <Button
          size="compact-xs"
          color="red"
          variant="light"
          disabled={busy || deleteDisabled}
          onClick={onDelete}
          data-ui-bulk-delete
        >
          Delete
        </Button>
        {count > BULK_CAP ? (
          <Text size="xs" c="dimmed" data-ui-bulk-cap>
            {`Select at most ${BULK_CAP} quick replies.`}
          </Text>
        ) : null}
      </Group>
      {copy === null ? null : (
        <Text size="xs" c="dimmed" role="status" data-ui-bulk-copy>
          {copy}
        </Text>
      )}
    </Stack>
  );
}

/** The list-bottom notice for a failed reorder, with a dismiss entry. */
function NoticeBar({
  message,
  onDismiss,
}: {
  message: string;
  onDismiss(): void;
}): ReactElement {
  return (
    <Group gap="xs" wrap="nowrap" data-ui-qr-notice style={BAR_STYLE}>
      <Text size="xs" c="red" role="alert">
        {message}
      </Text>
      <Button size="compact-xs" variant="subtle" onClick={onDismiss}>
        Dismiss
      </Button>
    </Group>
  );
}

function QuickRepliesSurface({
  ctx,
  draft,
  actions,
  selection,
  onSelect,
}: CollectionSurfaceProps): ReactElement {
  const { surfaceId } = ctx;
  const [rows, setRows] = useState<QuickReply[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [categoryIds, setCategoryIds] = useState<string[]>([]);
  const [sort, setSort] = useState<QuickReplySort>("position");
  const [bulk, setBulk] = useState<string[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<BulkProgress | null>(null);
  const [bulkCopy, setBulkCopy] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [reorderError, setReorderError] = useState<string | null>(null);
  const [reorderPending, setReorderPending] = useState(false);
  const previousRef = useRef<CollectionSelection>(null);

  const reload = useCallback(async (): Promise<QuickReply[]> => {
    try {
      const next = await loadQuickReplyRows();
      setRows(next);
      setListError(null);
      return next;
    } catch (failure) {
      setListError(messageOf(failure));
      return [];
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const persisted = useMemo(() => (rows ?? []).map(toQuickReplyRow), [rows]);

  const visible = useMemo(
    () => sortQuickReplies(filterQuickReplies(persisted, query, categoryIds), sort),
    [persisted, query, categoryIds, sort],
  );
  const filters = useMemo(() => quickReplyCategories(persisted, categoryIds), [persisted, categoryIds]);

  const openName = quickReplyNameOf(selection);
  const creating = isQuickReplyNew(selection);
  const channelId = openName === null ? null : quickReplyChannelId(surfaceId, openName);
  const openValue =
    channelId === null ? undefined : (draft.values[channelId] as QuickReplyDraft | undefined);
  const openRow =
    openName === null || creating
      ? undefined
      : persisted.find((row) => row.name === openName);

  const commit = useCallback(
    (key: string | null) => {
      previousRef.current = previousSelectionForNew(
        selection === null ? null : (selection as EntryKey),
        key === null ? null : (key as EntryKey),
      );
      onSelect(key);
    },
    [selection, onSelect],
  );

  const select = useCallback(
    (key: string | null) => {
      if (key === null) {
        void (async () => {
          if (await assertCanLeave(surfaceId)) commit(null);
        })();
        return;
      }
      void requestSwitch(surfaceId, key, commit);
    },
    [surfaceId, commit],
  );

  const save = useCallback(() => {
    void draft.save().then(async (outcome) => {
      if (outcome !== "saved") return;
      const created =
        creating && channelId !== null
          ? ((draft.values[channelId] as QuickReplyDraft | undefined)?.name ?? "").trim()
          : "";
      await reload();
      if (created === "") return;
      previousRef.current = null;
      onSelect(quickReplySelection(created));
    });
  }, [draft, creating, channelId, reload, onSelect]);

  const cancelCreate = useCallback(() => {
    const previous = previousRef.current;
    void requestLeave(surfaceId, () => {
      if (channelId !== null) draft.discard(channelId);
      previousRef.current = null;
      onSelect(previous);
    });
  }, [surfaceId, channelId, draft, onSelect]);

  // A create channel keeps its last baseline in the store; entering create mode
  // again resets it to the blank form through the channel's own load. Only the
  // entry transition resets: resetting on every value change would wipe typing.
  const wasCreating = useRef(false);
  useEffect(() => {
    if (!creating) {
      wasCreating.current = false;
      return;
    }
    if (wasCreating.current) return;
    wasCreating.current = true;
    if (channelId === null) return;
    const state = getChannelState(surfaceId, channelId);
    if (!state) return;
    const value = state.values as QuickReplyDraft | undefined;
    if (value !== undefined && value.name === "" && !state.dirty) return;
    void draft.reloadChannel(channelId);
  }, [creating, channelId, surfaceId, draft]);

  const adoptOpenToken = useCallback(
    (next: readonly QuickReply[]) => {
      if (openName === null || creating || channelId === null) return;
      const row = next.find((candidate) => candidate.name === openName);
      if (row) adoptQuickReplyToken(surfaceId, channelId, row);
    },
    [openName, creating, channelId, surfaceId],
  );

  const runDelete = useCallback(
    (name: string) => {
      if (deleting) return;
      setDeleting(true);
      const next = nextSelectionAfterDelete(
        persisted.map((row) => ({ id: row.name })),
        QUICK_REPLY_KIND,
        name,
      );
      void (async () => {
        try {
          await deleteQuickReplyEntity(name);
          if (channelId !== null) draft.discard(channelId);
          await reload();
          setBulk((current) => current.filter((key) => key !== name));
          setBulkCopy(null);
          onSelect(next);
        } catch (failure) {
          setListError(messageOf(failure));
        } finally {
          setDeleting(false);
        }
      })();
    },
    [deleting, persisted, channelId, draft, reload, onSelect],
  );

  const askDelete = useCallback(
    (name: string) => {
      confirm({
        title: "Delete quick reply",
        destructive: true,
        confirmLabel: "Delete",
        body: `Delete "${name}"? Composer text already inserted is untouched.`,
        onConfirm: () => runDelete(name),
      });
    },
    [runDelete],
  );

  const runDuplicate = useCallback(
    (row: QuickReplyRow) => {
      void (async () => {
        try {
          const copy = await duplicateQuickReply(
            row,
            persisted.map((candidate) => candidate.name),
          );
          const next = await reload();
          adoptOpenToken(next);
          onSelect(quickReplySelection(copy.name));
        } catch (failure) {
          setListError(messageOf(failure));
        }
      })();
    },
    [persisted, reload, adoptOpenToken, onSelect],
  );

  const runExport = useCallback(() => {
    if (rows === null) return;
    exportQuickReplies(rows);
  }, [rows]);

  const canReorder =
    sort === "position" && query.trim() === "" && categoryIds.length === 0 && !reorderPending;

  const move = useCallback(
    (name: string, delta: number) => {
      if (!canReorder) return;
      const names = moveQuickReplyNames(visible, name, delta);
      if (names === null) return;
      const previous = rows ?? [];
      setRows(optimisticReorder(persisted, names));
      setReorderPending(true);
      setReorderError(null);
      void (async () => {
        try {
          const next = await reorderQuickReplyRows(names);
          setRows(next);
          adoptOpenToken(next);
        } catch {
          setRows(previous);
          setReorderError(REORDER_FAILED);
        } finally {
          setReorderPending(false);
        }
      })();
    },
    [canReorder, visible, rows, persisted, adoptOpenToken],
  );

  const toggleBulk = useCallback(
    (name: string) => {
      if (bulk.includes(name)) {
        setBulk((current) => current.filter((key) => key !== name));
        return;
      }
      void (async () => {
        if (!(await assertCanLeave(surfaceId))) return;
        setBulk((current) => (current.includes(name) ? current : [...current, name]));
      })();
    },
    [bulk, surfaceId],
  );

  const runBulkDelete = useCallback(() => {
    if (bulkBusy || bulk.length === 0) return;
    const targets = [...bulk];
    confirm({
      title: "Delete quick replies",
      destructive: true,
      confirmLabel: `Delete ${targets.length}`,
      body: `Delete ${targets.length} quick replies? Composer text already inserted is untouched.`,
      onConfirm: () => {
        setBulkBusy(true);
        setBulkCopy(null);
        setBulkProgress(null);
        void (async () => {
          try {
            const outcome = await deleteQuickRepliesBulk(targets, setBulkProgress);
            const next = await reload();
            setBulk(outcome.failed);
            setBulkCopy(quickReplyBulkCopy(outcome));
            adoptOpenToken(next);
            if (
              openName !== null &&
              !creating &&
              !next.some((row) => row.name === openName)
            ) {
              const sibling = nextSelectionAfterDelete(
                persisted.map((row) => ({ id: row.name })),
                QUICK_REPLY_KIND,
                openName,
              );
              if (channelId !== null) draft.discard(channelId);
              onSelect(sibling);
            }
          } catch (failure) {
            setListError(messageOf(failure));
          } finally {
            setBulkBusy(false);
            setBulkProgress(null);
          }
        })();
      },
    });
  }, [
    bulk,
    bulkBusy,
    reload,
    adoptOpenToken,
    openName,
    creating,
    persisted,
    channelId,
    draft,
    onSelect,
  ]);

  const rowActionsFor = (row: QuickReplyRow): CollectionRowAction[] => {
    const rowActions: CollectionRowAction[] = [];
    if (canReorder) {
      const index = visible.findIndex((candidate) => candidate.name === row.name);
      if (index > 0) {
        rowActions.push({ label: "Move up", onClick: () => move(row.name, -1) });
      }
      if (index >= 0 && index < visible.length - 1) {
        rowActions.push({ label: "Move down", onClick: () => move(row.name, 1) });
      }
    }
    rowActions.push({
      label: bulk.includes(row.name) ? "Remove from bulk" : "Select for bulk",
      onClick: () => toggleBulk(row.name),
    });
    return rowActions;
  };

  const listRows: CollectionRowData[] = [
    {
      id: QUICK_REPLY_NEW_ID,
      title: "New quick reply",
      ...(persisted.length === 0
        ? { meta: "No quick replies yet. Create reusable prompts." }
        : { meta: "Name, shortcut, category, and text." }),
    },
    ...visible.map((row) => {
      const data: CollectionRowData = {
        id: row.name,
        title: row.name,
        badges: quickReplyBadges(row, draft.isDirty && !creating && row.name === openName),
        actions: rowActionsFor(row),
      };
      const meta = quickReplyMeta(row);
      if (meta !== undefined) data.meta = meta;
      return data;
    }),
  ];

  const showBulkBar = bulk.length > 0 || bulkCopy !== null;
  const bulkNode: ReactNode = showBulkBar ? (
    <BulkBar
      count={bulk.length}
      busy={bulkBusy}
      progress={bulkProgress}
      copy={bulkCopy}
      deleteDisabled={
        bulk.length === 0 ||
        bulk.length > BULK_CAP ||
        (draft.isDirty && openName !== null && bulk.includes(openName))
      }
      onClear={() => {
        setBulk([]);
        setBulkCopy(null);
      }}
      onDelete={runBulkDelete}
    />
  ) : reorderError === null ? undefined : (
    <NoticeBar message={reorderError} onDismiss={() => setReorderError(null)} />
  );

  const deleteAction: ActionRegionDestructive | undefined =
    openName === null || creating
      ? undefined
      : { label: "Delete", disabled: deleting, onClick: () => askDelete(openName) };

  const secondary =
    openRow !== undefined && !draft.isDirty ? (
      <Group gap="xs" wrap="nowrap">
        <Button
          size="compact-sm"
          variant="subtle"
          onClick={() => runDuplicate(openRow)}
          data-ui-secondary-command="duplicate"
        >
          Duplicate
        </Button>
        <Button
          size="compact-sm"
          variant="subtle"
          onClick={runExport}
          data-ui-secondary-command="export"
        >
          Export
        </Button>
      </Group>
    ) : undefined;

  const footerProps: ActionRegionProps = {
    ...actions,
    onSave: save,
    ...(creating ? { onCancel: cancelCreate } : {}),
    ...(secondary === undefined ? {} : { secondary }),
    ...(deleteAction === undefined ? {} : { destructive: deleteAction }),
  };

  const detail =
    openName === null ? (
      <CollectionDetail title="Quick replies" compact={false} selectionKey={null}>
        <Stack gap="sm">
          <EmptyStateBlock
            icon={<IconBolt size={28} />}
            title="No quick reply selected"
            description="Choose a quick reply, or create one."
            action={
              <Group gap="xs">
                <Button
                  size="compact-sm"
                  onClick={() => select(quickReplySelection(QUICK_REPLY_NEW_ID))}
                  data-ui-qr-add
                >
                  Add quick reply
                </Button>
                <Button
                  size="compact-sm"
                  variant="default"
                  disabled={rows === null}
                  onClick={runExport}
                >
                  Export
                </Button>
              </Group>
            }
          />
        </Stack>
      </CollectionDetail>
    ) : (
      <CollectionDetail
        title={creating ? "New quick reply" : (openName ?? "")}
        badges={
          creating || openRow === undefined
            ? []
            : [openRow.shortcut, openRow.category === "" ? "" : `[${openRow.category}]`].filter(
                (value) => value !== "",
              )
        }
        compact={false}
        selectionKey={selection}
        footer={<ActionRegion {...footerProps} />}
      >
        <QuickReplyEditor
          draft={draft}
          channelId={channelId ?? ""}
          value={openValue}
          creating={creating}
        />
      </CollectionDetail>
    );

  return (
    <CollectionWorkspace
      list={
        <CollectionList
          kind={QUICK_REPLY_KIND}
          rows={listRows}
          selection={selection}
          rowHeight={QUICK_REPLY_ROW_HEIGHT}
          query={query}
          onQueryChange={setQuery}
          filters={filters}
          onFiltersChange={setCategoryIds}
          sort={[...QUICK_REPLY_SORTS]}
          sortId={sort}
          onSortChange={(id) => setSort(id as QuickReplySort)}
          totalCount={persisted.length + 1}
          onAdd={() => select(quickReplySelection(QUICK_REPLY_NEW_ID))}
          onSelect={(key) => select(key)}
          loading={rows === null}
          error={
            listError === null
              ? null
              : { message: listError, onRetry: () => void reload() }
          }
          {...(bulkNode === undefined ? {} : { bulk: bulkNode })}
        />
      }
      detail={detail}
      selection={selection}
      onBack={() => {
        select(null);
        return false;
      }}
      {...(showBulkBar && bulkNode !== undefined ? { bulk: bulkNode } : {})}
    />
  );
}

/** The quick-replies collection declaration; the id is the settings tab id. */
export const surface: CollectionSurfaceDef = {
  id: "quick-replies",
  title: "Quick replies",
  channels: (ctx, selection) => quickReplyChannels(ctx.surfaceId, selection),
  render: (props) => <QuickRepliesSurface {...props} />,
};
