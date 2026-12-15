// The lorebook library surface (ui-collections-guided.md 6.5, 7.2, 8.1, 11.3).
// Three panes (books, entries, editor) with one action region. The surface owns
// `selectedBook` + `selectedEntry` as one composite selection: the base
// selection is the entry key `entry:<bookKey>:<name>` while an entry is
// selected, else the book key `book:<type>:<id>`.
//
// Channels: `channels()` returns exactly one entry channel while an entry is
// selected, and `[]` at the books level, so the footer has no Save there.
// Non-user books answer `updated_at_token: ""` and write unconditionally with no
// conflict UI; a user-book entry carries the token. A 409 is never caught here:
// the draft controller maps it through the host conflict Alert.
//
// Commands are explicit and never dirty the draft: create book (user only),
// create entry (the New row's channel), enable/disable (row switch for a
// non-open row; serial bulk for a selection capped at 100), duplicate, delete,
// export, clear/delete book, and one full-array attachment PATCH.

import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";
import { Alert } from "@mantine/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createBook,
  createEntry,
  deleteBook,
  deleteEntry,
  getBook,
  listBooks,
  putEntry,
} from "../../../api/entities";
import type { LorebookBook, LorebookEntry, LorebookSpec, LorebookType } from "../../../api/entities";
import { runBulk } from "../../../collections/bulk";
import type { BulkResult } from "../../../collections/bulk";
import { createChannel, entityChannel, tokenOf } from "../../../collections/channels";
import { isNewKey, previousSelectionForNew } from "../../../collections/keys";
import type { EntrySelection } from "../../../collections/keys";
import type { CollectionSelection } from "../../../collections/selection";
import type { DraftChannel } from "../../../editor/draft-controller";
import type { ActionRegionProps } from "../../../editor/action-region";
import { requestLeave, requestSwitch } from "../../../editor/leave-guard";
import { prompt, confirm } from "../../../shell/dialogs";
import { apiJSON } from "../../../api/http";
import type { LibrarySurfaceDef, LibrarySurfaceProps } from "../../surface";
import { chatIdOf, useChatLorebookAttachments } from "./attachments";
import { saveJsonFile } from "../promptbook/import-export";
import {
  ENTRY_NEW,
  TYPE_LABEL,
  bookEntries,
  bookKey,
  bookKeyOf,
  bookLabel,
  bookRows,
  entryKeyOf,
  entryRows,
  filterBooks,
  filterEntries,
  parseBookKey,
  parseEntryKey,
  sortBooks,
  sortEntries,
} from "./rows";
import { blankSpec, entrySpecOf, entryValueOf } from "./spec";
import type { LorebookEntryValue } from "./spec";
import { LorebookWorkspace } from "./workspace";
import type { LorebookView, SelectedBook } from "./workspace";

/** The lorebook surface declaration: its channels and its one render. */
export const surface: LibrarySurfaceDef = {
  id: "lorebook",
  title: "Lorebook",
  channels: (ctx, selection) => lorebookChannels(ctx.surfaceId, selection),
  render: (props) => <LorebookSurface {...props} />,
};

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message !== "") return error.message;
  if (typeof error === "string" && error !== "") return error;
  return "The operation failed.";
}

/**
 * The book/entry token. An explicit `updated_at_token` string wins, including
 * the `""` a non-user book answers (which must stay unconditional), and only a
 * row without one falls back to `updated_at`.
 */
export function bookToken(entity: unknown): string {
  if (typeof entity === "object" && entity !== null) {
    const explicit = (entity as { updated_at_token?: unknown }).updated_at_token;
    if (typeof explicit === "string") return explicit;
  }
  return tokenOf(entity);
}

/** The entry's write body: the spec, never the entry's envelope fields. */
export function writeSpecOf(value: LorebookEntryValue): LorebookSpec {
  const spec = entrySpecOf(value);
  const clone = { ...spec } as Record<string, unknown>;
  for (const key of ["id", "book"]) delete clone[key];
  return clone as unknown as LorebookSpec;
}

function validateEntry(value: LorebookEntryValue, create: boolean): Record<string, string> | null {
  const errors: Record<string, string> = {};
  if (create && value.name.trim() === "") errors.name = "Name is required";
  if (value.description.trim() === "") errors.description = "Description is required";
  if (
    value.probability !== undefined &&
    (value.probability < 0 || value.probability > 100)
  ) {
    errors.probability = "Probability must be between 0 and 100";
  }
  return Object.keys(errors).length > 0 ? errors : null;
}

/**
 * Channels for one selection: `[]` unless an entry is selected. The writer never
 * sends the entry envelope back and never adopts a non-user token.
 */
export function lorebookChannels(
  surfaceId: string,
  selection: CollectionSelection,
): DraftChannel<unknown>[] {
  const parsed = parseEntryKey(selection);
  if (parsed === null) return [];
  const book = parseBookKey(parsed.bookKey);
  if (book === null) return [];
  const channelId = `${surfaceId}#${selection}`;

  if (parsed.name === ENTRY_NEW) {
    return [
      createChannel<LorebookEntryValue>({
        id: channelId,
        empty: entryValueOf("", blankSpec()),
        validate: (value) => validateEntry(value, true),
        async write(next) {
          const name = next.name.trim();
          const created = await createEntry(book.type, book.id, name, writeSpecOf(next));
          return {
            value: entryValueOf(created.name, entrySpecOf(created)),
            token: bookToken(created),
          };
        },
      }),
    ];
  }

  const name = parsed.name;
  return [
    entityChannel<LorebookEntryValue>({
      id: channelId,
      async load() {
        const detail = await getBook(book.type, book.id);
        const spec = detail.entries[name];
        if (spec === undefined) {
          throw new Error(`Entry "${name}" no longer exists in this book.`);
        }
        return { value: entryValueOf(name, spec), token: bookToken(detail) };
      },
      async write(next, token) {
        const echo: LorebookEntry = await putEntry(
          book.type,
          book.id,
          name,
          writeSpecOf(next),
          token,
        );
        return {
          value: entryValueOf(echo.name, entrySpecOf(echo)),
          token: bookToken(echo),
        };
      },
      validate: (value) => validateEntry(value, false),
    }),
  ];
}

const BOOKS_KEY = ["lorebook", "books"] as const;

/** The lorebook workspace: data, commands, and the one footer. */
export function LorebookSurface({
  ctx,
  draft,
  actions,
  selection,
  onSelect,
}: LibrarySurfaceProps): ReactElement {
  const queryClient = useQueryClient();
  const booksQuery = useQuery({
    queryKey: BOOKS_KEY,
    queryFn: () => listBooks({ return: "complete" }),
  });
  const books = useMemo(() => booksQuery.data ?? [], [booksQuery.data]);
  const chatId = chatIdOf(ctx.chatId);
  const attachments = useChatLorebookAttachments(chatId);

  const [bookQuery, setBookQuery] = useState("");
  const [bookType, setBookType] = useState<LorebookType | null>(null);
  const [bookSort, setBookSort] = useState("name");
  const [entryQuery, setEntryQuery] = useState("");
  const [entryFilters, setEntryFilters] = useState<string[]>([]);
  const [entrySort, setEntrySort] = useState("name");
  const [notice, setNotice] = useState<string | null>(null);
  const previousRef = useRef<string | null>(null);

  const parsedEntry = parseEntryKey(selection);
  const parsedBook = parsedEntry !== null ? parseBookKey(parsedEntry.bookKey) : parseBookKey(selection);
  const selectedBookKey =
    parsedEntry !== null ? parsedEntry.bookKey : parsedBook !== null ? selection : null;
  const entryName = parsedEntry?.name ?? null;
  const entryCreate = entryName === ENTRY_NEW;
  const selectedBook = books.find((book) => bookKey(book) === selectedBookKey) ?? null;
  const entriesMap = bookEntries(selectedBook ?? undefined);
  const entryPairs = useMemo(() => Object.entries(entriesMap), [entriesMap]);
  const entryChannelId =
    entryName !== null && selectedBookKey !== null ? `${ctx.surfaceId}#${selection}` : "";
  // The open entry's rows follow the draft (the switch is a draft field there),
  // while every other row follows the book data.
  const openSpec =
    entryChannelId === ""
      ? undefined
      : (draft.values[entryChannelId] as LorebookEntryValue | undefined);
  const liveEntryPairs = useMemo(() => {
    if (openSpec === undefined || entryName === null || entryCreate) return entryPairs;
    const live = entrySpecOf(openSpec);
    return entryPairs.map(([name, spec]) =>
      name === entryName ? ([name, live] as const) : ([name, spec] as const),
    );
  }, [entryPairs, entryName, entryCreate, openSpec]);

  // A selection whose book disappeared is pruned, never re-pointed.
  useEffect(() => {
    if (selection === null) return;
    if (!booksQuery.isSuccess || booksQuery.isFetching) return;
    if (selectedBookKey === null || selectedBook !== null) return;
    onSelect(null);
  }, [selection, booksQuery.isSuccess, booksQuery.isFetching, selectedBookKey, selectedBook, onSelect]);

  const patchBook = (key: string, detail: { count?: number; entries?: Record<string, LorebookSpec> }) => {
    queryClient.setQueryData<LorebookBook[]>(BOOKS_KEY, (previous) =>
      (previous ?? []).map((book) =>
        bookKey(book) === key
          ? {
              ...book,
              ...(detail.count === undefined ? {} : { count: detail.count }),
              ...(detail.entries === undefined ? {} : { entries: detail.entries }),
            }
          : book,
      ),
    );
  };

  const patchEnabled = (names: readonly string[], enabled: boolean): void => {
    if (selectedBookKey === null || names.length === 0) return;
    const next = { ...entriesMap };
    for (const name of names) {
      const spec = next[name];
      if (spec !== undefined) next[name] = { ...spec, enabled };
    }
    patchBook(selectedBookKey, { entries: next });
  };

  /** One book reload after a command: `GET /lorebook` merged into the list. */
  const reloadBookOnce = async (): Promise<void> => {
    if (parsedBook === null || selectedBookKey === null) return;
    const detail = await getBook(parsedBook.type, parsedBook.id);
    patchBook(selectedBookKey, {
      count: Object.keys(detail.entries).length,
      entries: detail.entries,
    });
  };

  const run = async (command: () => Promise<void>): Promise<void> => {
    setNotice(null);
    try {
      await command();
    } catch (error) {
      setNotice(messageOf(error));
    }
  };

  /** Path 14: ask while dirty, then drop the replaced channel and select. */
  const go = (next: string | null): void => {
    if (next === selection) return;
    previousRef.current =
      next !== null && isNewKey(next)
        ? previousSelectionForNew(selection as EntrySelection, next as EntrySelection)
        : null;
    if (next === null) {
      void requestLeave(ctx.surfaceId, () => {
        draft.discard();
        onSelect(null);
      });
      return;
    }
    void requestSwitch(ctx.surfaceId, next, (key) => {
      draft.discard();
      onSelect(key);
    });
  };

  /** Create Cancel: one guard, then the level the user came from. */
  const cancelCreate = (): void => {
    const previous = previousRef.current;
    void requestLeave(ctx.surfaceId, () => {
      draft.discard();
      onSelect(previous);
    });
  };

  // The create channel's first successful write selects the created entry; the
  // channel status (not the baseline alone) keeps re-entering New mode from
  // bouncing straight back to the entry created last time.
  const createStatus = entryChannelId === "" ? "clean" : draft.channelStatus(entryChannelId);
  useEffect(() => {
    if (!entryCreate || createStatus !== "saved") return;
    if (entryChannelId === "") return;
    const baseline = draft.form.getInitialValues()[entryChannelId] as
      | LorebookEntryValue
      | undefined;
    if (baseline === undefined || baseline.name === "") return;
    if (selectedBookKey === null) return;
    onSelect(entryKeyOf(selectedBookKey, baseline.name));
    void run(reloadBookOnce);
    // `run` and `reloadBookOnce` are per-render closures over the same state.
  }, [entryCreate, createStatus, entryChannelId, selectedBookKey, draft.form, onSelect]);

  const createUserBook = (): void => {
    prompt({
      title: "New user lorebook",
      label: "Lorebook name",
      placeholder: "Lorebook name",
      validate: (value) => (value.trim() === "" ? "Name is required" : null),
      onSubmit: (value) => {
        void run(async () => {
          const created = await createBook("user", value.trim());
          await booksQuery.refetch();
          onSelect(bookKeyOf(created.type, created.id));
        });
      },
    });
  };

  const toggleEntry = (name: string, enabled: boolean): void => {
    if (!entryCreate && name === entryName && entryChannelId !== "") {
      const current = draft.values[entryChannelId] as LorebookEntryValue | undefined;
      if (current !== undefined) draft.setValue(entryChannelId, "", { ...current, enabled });
      return;
    }
    const spec = entriesMap[name];
    if (parsedBook === null || spec === undefined) return;
    void run(async () => {
      await putEntry(parsedBook.type, parsedBook.id, name, { ...spec, enabled }, "");
      patchEnabled([name], enabled);
    });
  };

  const bulkFlip = async (
    names: readonly string[],
    enabled: boolean,
    onProgress?: (done: number, total: number) => void,
  ): Promise<BulkResult> => {
    if (parsedBook === null) {
      return { ok: [], failed: [], cancelled: false };
    }
    const type = parsedBook.type;
    const id = parsedBook.id;
    const result = await runBulk(
      names,
      async (name) => {
        const spec = entriesMap[name];
        if (spec === undefined) return;
        await putEntry(type, id, name, { ...spec, enabled }, "");
      },
      {
        onProgress: (progress) => onProgress?.(progress.index, progress.total),
      },
    );
    if (result.capped !== true) {
      patchEnabled(result.ok, enabled);
      await reloadBookOnce();
    }
    return result;
  };

  const duplicateEntry = (name: string): void => {
    if (draft.isDirty) {
      setNotice("Save or discard your changes before duplicating.");
      return;
    }
    const spec = entriesMap[name];
    if (parsedBook === null || selectedBookKey === null || spec === undefined) return;
    void run(async () => {
      const created = await createEntry(parsedBook.type, parsedBook.id, `${name} COPY`, spec);
      await reloadBookOnce();
      onSelect(entryKeyOf(selectedBookKey, created.name));
    });
  };

  const removeEntry = (name: string): void => {
    if (draft.isDirty) {
      setNotice("Save or discard your changes before deleting.");
      return;
    }
    if (parsedBook === null || selectedBookKey === null || selectedBook === null) return;
    confirm({
      title: "Delete entry",
      body: `Delete entry "${name}" from ${bookLabel(selectedBook)}?`,
      confirmLabel: "Delete",
      destructive: true,
      requireText: name,
      onConfirm: () => {
        void run(async () => {
          await deleteEntry(parsedBook.type, parsedBook.id, name);
          await reloadBookOnce();
          draft.discard();
          onSelect(selectedBookKey);
        });
      },
    });
  };

  const exportBook = (): void => {
    if (selectedBook === null) return;
    if (draft.isDirty) {
      setNotice("Save or discard the open entry before exporting.");
      return;
    }
    void run(async () => {
      const bundle = await apiJSON<unknown>(
        `/export?kind=lorebook&name=${encodeURIComponent(selectedBook.name)}`,
      );
      saveJsonFile(`chronicles-lorebook-${bookLabel(selectedBook)}.json`, bundle);
    });
  };

  const clearBook = (): void => {
    if (selectedBook === null) return;
    const count = Object.keys(entriesMap).length;
    const user = selectedBook.type === "user";
    confirm({
      title: user ? "Delete lorebook" : "Clear lorebook",
      body: user
        ? `Delete the user lorebook "${bookLabel(selectedBook)}" and its ${count} entries?`
        : `Clear ${count} entries from "${bookLabel(selectedBook)}"?`,
      confirmLabel: user ? "Delete" : "Clear",
      destructive: true,
      ...(user ? { requireText: selectedBook.name } : {}),
      onConfirm: () => {
        void run(async () => {
          await deleteBook(selectedBook.type, selectedBook.id);
          await booksQuery.refetch();
          draft.discard();
          if (user) onSelect(null);
        });
      },
    });
  };

  const visibleBooks = useMemo(
    () => bookRows(sortBooks(filterBooks(books, bookQuery, bookType), bookSort), attachments.refs),
    [books, bookQuery, bookType, bookSort, attachments.refs],
  );
  const allBookRows = useMemo(
    () => bookRows(sortBooks(books, bookSort), attachments.refs),
    [books, bookSort, attachments.refs],
  );
  const allEntryRows = useMemo(() => entryRows(liveEntryPairs), [liveEntryPairs]);
  const visibleEntryPairs = useMemo(
    () => sortEntries(filterEntries(liveEntryPairs, entryQuery, entryFilters), entrySort),
    [liveEntryPairs, entryQuery, entryFilters, entrySort],
  );
  const visibleEntryRows = useMemo(() => entryRows(visibleEntryPairs), [visibleEntryPairs]);
  const hiddenByFilter =
    entryName !== null &&
    !entryCreate &&
    !visibleEntryRows.some((row) => row.name === entryName);

  const book: SelectedBook | null =
    selectedBook === null || selectedBookKey === null
      ? null
      : {
          key: selectedBookKey,
          type: selectedBook.type,
          id: selectedBook.id,
          name: selectedBook.name,
          entries: entriesMap,
          badges: [TYPE_LABEL[selectedBook.type]],
        };

  const view: LorebookView = {
    surfaceId: ctx.surfaceId,
    actions: (entryCreate ? { ...actions, onCancel: cancelCreate } : actions) as ActionRegionProps,
    draft,
    selection,
    books: allBookRows,
    bookRows: visibleBooks,
    booksLoading: booksQuery.isPending,
    booksError: booksQuery.isError ? messageOf(booksQuery.error) : null,
    bookQuery,
    bookType,
    bookSort,
    book,
    entries: allEntryRows,
    entryRows: visibleEntryRows,
    entriesLoading: booksQuery.isPending,
    entrySelection: entryName,
    entryCreate,
    entryChannelId,
    entryQuery,
    entryFilters,
    entrySort,
    hiddenByFilter,
    attachments: {
      available: chatId !== null,
      refs: attachments.refs,
      options: books.filter((candidate) => candidate.type === "user"),
      busy: attachments.busy,
      error: attachments.error,
    },
    onBookQuery: setBookQuery,
    onBookType: setBookType,
    onBookSort: setBookSort,
    onEntryQuery: setEntryQuery,
    onEntryFilters: setEntryFilters,
    onEntrySort: setEntrySort,
    onSelectBook: (key) => go(key),
    onSelectEntry: (name) => {
      if (selectedBookKey === null) return;
      go(entryKeyOf(selectedBookKey, name));
    },
    onBackToBooks: () => go(null),
    onBackToEntries: () => go(selectedBookKey),
    onCreateBook: createUserBook,
    onCreateEntry: () => {
      if (selectedBookKey === null) return;
      go(entryKeyOf(selectedBookKey, ENTRY_NEW));
    },
    onReloadBooks: () => void booksQuery.refetch(),
    onReloadBook: () => void run(reloadBookOnce),
    onAttach: (name) => void attachments.setRefs([...attachments.refs, name]),
    onDetach: (name) =>
      void attachments.setRefs(attachments.refs.filter((ref) => ref !== name)),
    onToggleEntry: toggleEntry,
    onBulkFlip: bulkFlip,
    onDuplicateEntry: duplicateEntry,
    onDeleteEntry: removeEntry,
    onExportBook: exportBook,
    onClearBook: clearBook,
  };

  return (
    <div
      data-ui-lorebook-surface
      style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}
    >
      {notice === null ? null : (
        <Alert
          color="red"
          variant="light"
          withCloseButton
          onClose={() => setNotice(null)}
          data-ui-lorebook-notice
        >
          {notice}
        </Alert>
      )}
      <div style={{ flex: "1 1 auto", minHeight: 0, minWidth: 0 }}>
        <LorebookWorkspace view={view} />
      </div>
    </div>
  );
}
