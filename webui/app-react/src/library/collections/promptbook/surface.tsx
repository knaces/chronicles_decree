// The promptbook library surface (ui-collections-guided.md 6.7, 11.3). A
// two-pane collection workspace: one list with the pinned New row and one
// detail editor. The host owns the draft and the selection; this module owns the
// list state, the commands, and the placement of the one action region in
// `CollectionDetail.footer`.
//
// Invariants:
// - The editor reads the draft, never the list row: a list reload (the query)
//   updates rows and badges and never touches the open form (6.7).
// - A name missing from a settled list is the gone state: Save is blocked and
//   the detail offers Discard; saving a deleted name is refused by the channel
//   writer, so an upsert never resurrects it.
// - A selection change is path 14: the guard runs while dirty, then the old
//   channel is discarded because the new selection replaces it.
// - Duplicate/Export/Delete are commands that require a clean draft; Reset is
//   offered only for a shipped+edited entry and only while clean, and reloads
//   the channel with the server's restored value.

import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";
import { Alert, Button, Group, Stack } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { IconFilePlus, IconNotebook } from "@tabler/icons-react";
import {
  deletePromptbook,
  listPromptbook,
  putPromptbook,
  resetPromptbook,
} from "../../../api/entities";
import type { PromptbookEntry } from "../../../api/entities";
import { displayName } from "../../../collections/identity";
import { isNewKey, previousSelectionForNew } from "../../../collections/keys";
import type { EntrySelection } from "../../../collections/keys";
import { nextSelectionAfterDelete } from "../../../collections/selection";
import { CollectionDetail } from "../../../collections/collection-detail";
import { CollectionList } from "../../../collections/collection-list";
import { CollectionWorkspace } from "../../../collections/collection-workspace";
import { ActionRegion } from "../../../editor/action-region";
import type { ActionRegionProps } from "../../../editor/action-region";
import { requestLeave, requestSwitch } from "../../../editor/leave-guard";
import { EmptyStateBlock, ErrorBlock, SkeletonBlock } from "../../../panels/state-blocks";
import { confirm } from "../../../shell/dialogs";
import { readConfigPath, readProfile } from "../../../settings/channels/profile-config";
import type { LibrarySurfaceDef, LibrarySurfaceProps } from "../../surface";
import { PromptbookEditor } from "./editor";
import { exportPromptbook, importPromptbook } from "./import-export";
import { PROMPTBOOK_GONE, promptbookChannelId, promptbookChannels, promptbookInputOf } from "./payload";
import type { PromptbookDraft } from "./payload";
import {
  PROMPTBOOK_KIND,
  PROMPTBOOK_NEW_ID,
  PROMPTBOOK_SORTS,
  filterPromptbook,
  newPromptbookRow,
  normalizePromptbookFilters,
  promptbookFilters,
  promptbookRow,
  promptbookRowId,
  promptbookSelection,
  provenanceBadges,
  sortPromptbook,
} from "./rows";

/** The promptbook surface declaration: its channels and its one render. */
export const surface: LibrarySurfaceDef = {
  id: "promptbook",
  title: "Promptbook",
  channels: (ctx, selection) => promptbookChannels(ctx.surfaceId, selection),
  render: (props) => <PromptbookSurface {...props} />,
};

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message !== "") return error.message;
  if (typeof error === "string" && error !== "") return error;
  return "The operation failed.";
}

function refsFrom(config: unknown): string[] {
  const raw = readConfigPath(config, "promptbook");
  return Array.isArray(raw) ? raw.filter((value): value is string => typeof value === "string") : [];
}

function usePromptbookEntries() {
  return useQuery({
    queryKey: ["promptbook", "entries"],
    queryFn: () => listPromptbook(),
  });
}

/** Profile references; the `referenced` filter reads this one list. */
function usePromptbookRefs() {
  return useQuery({
    queryKey: ["promptbook", "refs"],
    queryFn: async () => refsFrom((await readProfile()).config),
  });
}

/** The promptbook workspace: list state, commands, and the one footer. */
export function PromptbookSurface({
  ctx,
  draft,
  actions,
  selection,
  onSelect,
}: LibrarySurfaceProps): ReactElement {
  const entriesQuery = usePromptbookEntries();
  const refsQuery = usePromptbookRefs();
  const entries = useMemo(() => entriesQuery.data ?? [], [entriesQuery.data]);
  const refs = useMemo(() => refsQuery.data ?? [], [refsQuery.data]);

  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<string[]>([]);
  const [sortId, setSortId] = useState("name");
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const previousRef = useRef<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const rowId = promptbookRowId(selection);
  const create = rowId === PROMPTBOOK_NEW_ID;
  const selectedName = rowId !== null && !create ? rowId : null;
  const entry = selectedName === null ? undefined : entries.find((row) => row.name === selectedName);
  const channelId = promptbookChannelId(ctx.surfaceId, selection);
  const value =
    channelId === "" ? undefined : (draft.values[channelId] as PromptbookDraft | undefined);
  const loadError =
    channelId !== "" && draft.loadError?.channelId === channelId ? draft.loadError.message : null;
  // A settled list without the open name is the gone state; a refetch in flight
  // keeps the previous data, so a just-created row is never reported as gone.
  const gone =
    selectedName !== null &&
    entriesQuery.isSuccess &&
    !entriesQuery.isFetching &&
    !entries.some((row) => row.name === selectedName);

  // The New row's channel is a create: its first successful write selects the
  // canonical name the server allocated (the status, not the baseline alone,
  // keeps re-entering New mode from bouncing back to the last created entry).
  const createStatus = channelId === "" ? "clean" : draft.channelStatus(channelId);
  useEffect(() => {
    if (!create || createStatus !== "saved" || channelId === "") return;
    const baseline = draft.form.getInitialValues()[channelId] as PromptbookDraft | undefined;
    if (baseline === undefined || baseline.name === "") return;
    onSelect(promptbookSelection(baseline.name));
  }, [create, createStatus, channelId, draft.form, onSelect]);

  /** Path 14: ask while dirty, then drop the replaced channel and select. */
  const leaveTo = (next: string | null): void => {
    if (next === selection) return;
    previousRef.current =
      next !== null && isNewKey(next)
        ? previousSelectionForNew(selection as EntrySelection, next as EntrySelection)
        : null;
    if (next !== null) {
      void requestSwitch(ctx.surfaceId, next, (key) => {
        draft.discard();
        onSelect(key);
      });
      return;
    }
    void requestLeave(ctx.surfaceId, () => {
      draft.discard();
      onSelect(null);
    });
  };

  /** Create Cancel: one guard, then the row the user came from. */
  const cancelCreate = (): void => {
    const previous = previousRef.current;
    void requestLeave(ctx.surfaceId, () => {
      draft.discard();
      onSelect(previous);
    });
  };

  /**
   * Compact Back. The workspace owns the pane view, so this surface answers
   * `false` and lets the selection change drive the switch: the guard runs, the
   * replaced channel is discarded, and clearing the row shows the list. A clean
   * Back is immediate; a dirty one opens the one sheet.
   */
  const backToList = (): boolean => {
    void requestLeave(ctx.surfaceId, () => {
      draft.discard();
      onSelect(null);
    });
    return false;
  };

  const requireClean = (action: string): boolean => {
    if (!draft.isDirty) return false;
    setNotice(`Save or discard your changes before ${action}.`);
    return true;
  };

  const run = async (command: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setNotice(null);
    try {
      await command();
    } catch (error) {
      setNotice(messageOf(error));
    } finally {
      setBusy(false);
    }
  };

  const visible = useMemo(() => {
    const filtered = filterPromptbook(entries, refs, query, filters);
    return sortPromptbook(filtered, sortId);
  }, [entries, refs, query, filters, sortId]);

  const chips = useMemo(
    () =>
      promptbookFilters(entries, refs).map((chip) => ({
        ...chip,
        active: filters.includes(chip.id),
      })),
    [entries, refs, filters],
  );

  const rows = useMemo(() => [newPromptbookRow(), ...visible.map(promptbookRow)], [visible]);

  const duplicate = (source: PromptbookEntry): void => {
    if (requireClean("duplicating")) return;
    if (!value) return;
    const body = promptbookInputOf(value);
    void run(async () => {
      const saved = await putPromptbook(`${source.name} COPY`, body, "");
      await entriesQuery.refetch();
      leaveTo(promptbookSelection(saved.name));
    });
  };

  const exportEntry = (source: PromptbookEntry): void => {
    if (requireClean("exporting")) return;
    void run(() => exportPromptbook(source.name));
  };

  const reset = (source: PromptbookEntry): void => {
    if (draft.isDirty) {
      setNotice("Save or discard your changes before resetting to shipped.");
      return;
    }
    confirm({
      title: "Reset promptbook entry",
      body: `Reset "${displayName(source.name)}" to the shipped text? Local edits to this entry are lost.`,
      confirmLabel: "Reset",
      destructive: true,
      onConfirm: () => {
        void run(async () => {
          await resetPromptbook(source.name);
          await entriesQuery.refetch();
          await draft.reloadChannel(channelId);
        });
      },
    });
  };

  const remove = (source: PromptbookEntry): void => {
    if (requireClean("deleting")) return;
    confirm({
      title: "Delete promptbook entry",
      body: `Delete "${displayName(source.name)}"? Profiles and chats that reference it will dangle.`,
      confirmLabel: "Delete",
      destructive: true,
      requireText: source.name,
      onConfirm: () => {
        void run(async () => {
          await deletePromptbook(source.name);
          const next = nextSelectionAfterDelete(
            entries.map((row) => ({ id: row.name })),
            PROMPTBOOK_KIND,
            source.name,
          );
          await entriesQuery.refetch();
          draft.discard();
          onSelect(next);
        });
      },
    });
  };

  const importFile = (file: File): void => {
    void run(async () => {
      const report = await importPromptbook(file);
      setNotice(
        `Imported ${report.imported}, skipped ${report.skipped}` +
          (report.duplicates === undefined ? "" : `, ${report.duplicates} duplicate`),
      );
      await entriesQuery.refetch();
    });
  };

  const commandsAvailable = entry !== undefined;
  const secondary = commandsAvailable ? (
    <Group gap="xs" wrap="nowrap">
      <Button
        size="compact-sm"
        variant="subtle"
        onClick={() => duplicate(entry)}
        data-ui-secondary-command="duplicate"
      >
        Duplicate
      </Button>
      <Button
        size="compact-sm"
        variant="subtle"
        onClick={() => exportEntry(entry)}
        data-ui-secondary-command="export"
      >
        Export JSON
      </Button>
      {entry.shipped === true && entry.edited === true ? (
        <Button
          size="compact-sm"
          variant="subtle"
          onClick={() => reset(entry)}
          data-ui-secondary-command="reset"
        >
          Reset to shipped
        </Button>
      ) : null}
    </Group>
  ) : undefined;
  const destructive = commandsAvailable
    ? { label: "Delete promptbook entry", onClick: () => remove(entry) }
    : undefined;

  const footerProps: ActionRegionProps = create
    ? { ...actions, onCancel: cancelCreate }
    : gone
      ? { ...actions, canSave: false }
      : {
          ...actions,
          ...(secondary === undefined ? {} : { secondary }),
          ...(destructive === undefined ? {} : { destructive }),
        };

  const list = (
    <div
      data-ui-promptbook-list
      style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}
    >
      <Group
        gap="xs"
        justify="flex-end"
        style={{ padding: "4px var(--ui-space-2)", flex: "0 0 auto" }}
      >
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          hidden
          data-ui-promptbook-import-file
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) importFile(file);
          }}
        />
        <Button
          size="compact-xs"
          variant="default"
          leftSection={<IconFilePlus size={14} aria-hidden />}
          disabled={busy}
          onClick={() => fileRef.current?.click()}
          data-ui-promptbook-import
        >
          Import
        </Button>
      </Group>
      <CollectionList
        kind={PROMPTBOOK_KIND}
        rows={rows}
        selection={selection}
        rowHeight={56}
        query={query}
        onQueryChange={setQuery}
        filters={chips}
        onFiltersChange={(ids) => setFilters(normalizePromptbookFilters(ids))}
        sort={[...PROMPTBOOK_SORTS]}
        sortId={sortId}
        onSortChange={setSortId}
        totalCount={entries.length + 1}
        onAdd={() => leaveTo(promptbookSelection(PROMPTBOOK_NEW_ID))}
        onSelect={(key) => leaveTo(key)}
        loading={entriesQuery.isPending}
        error={
          entriesQuery.isError
            ? { message: messageOf(entriesQuery.error), onRetry: () => void entriesQuery.refetch() }
            : null
        }
        empty={
          <EmptyStateBlock
            icon={<IconNotebook size={28} />}
            title="No promptbook entries yet"
            description="Add an instruction entry to attach it to chats and profiles."
            action={
              <Button
                size="compact-sm"
                variant="light"
                onClick={() => leaveTo(promptbookSelection(PROMPTBOOK_NEW_ID))}
                data-ui-promptbook-empty-add
              >
                Add entry
              </Button>
            }
          />
        }
      />
    </div>
  );

  let body: ReactElement;
  if (selection === null) {
    body = (
      <EmptyStateBlock
        icon={<IconNotebook size={28} />}
        title="No entry selected"
        description="Select an entry, or create one to start writing."
        action={
          <Button
            size="compact-sm"
            variant="light"
            onClick={() => leaveTo(promptbookSelection(PROMPTBOOK_NEW_ID))}
            data-ui-promptbook-add
          >
            Add entry
          </Button>
        }
      />
    );
  } else if (gone) {
    body = (
      <Stack gap="sm" data-ui-promptbook-gone>
        <Alert color="red" variant="light" title="Entry not found">
          {PROMPTBOOK_GONE}
        </Alert>
        <Group justify="flex-end">
          <Button
            size="compact-sm"
            variant="default"
            onClick={() => draft.discard(channelId)}
            data-ui-promptbook-discard
          >
            Discard
          </Button>
        </Group>
      </Stack>
    );
  } else if (loadError !== null) {
    body = (
      <ErrorBlock
        title="Could not load the entry"
        message={loadError}
        retry={() => void draft.reload(channelId)}
      />
    );
  } else if (value === undefined) {
    body = <SkeletonBlock variant="panel" label="Loading promptbook entry" />;
  } else {
    body = (
      <PromptbookEditor draft={draft} channelId={channelId} value={value} create={create} />
    );
  }

  return (
    <CollectionWorkspace
      list={list}
      selection={selection}
      onBack={backToList}
      detail={
        <CollectionDetail
          title={
            entry !== undefined ? displayName(entry.name) : create ? "New entry" : "Promptbook"
          }
          badges={entry === undefined ? [] : provenanceBadges(entry)}
          compact={false}
          selectionKey={selection}
          footer={<ActionRegion {...footerProps} />}
        >
          {notice === null ? null : (
            <Alert
              color="orange"
              variant="light"
              withCloseButton
              onClose={() => setNotice(null)}
              data-ui-promptbook-notice
              mb="sm"
            >
              {notice}
            </Alert>
          )}
          {body}
        </CollectionDetail>
      }
    />
  );
}
