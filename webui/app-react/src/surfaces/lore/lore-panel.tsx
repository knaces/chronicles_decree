// Lore rail panel (ui-remaining-surfaces.md 9.2, Phase 2 P5.2b). One read-only
// view of the chat's `lorebook_refs`: attached books with entry counts from the
// shared lorebook list query, an attach Combobox over unattached user books, a
// bounded entry preview, and one window opener for the full editor.
//
// Load-bearing rules:
// - The attachment set and its one full-array `PATCH { lorebook_refs }` writer are
//   `useChatLorebookAttachments` (library/collections/lorebook/attachments.tsx);
//   this panel adds no second writer, key, or optimistic clone.
// - Counts come from `BOOKS_KEY = ["lorebook","books"]` (the workspace's query),
//   never a second fetch. The chat-refs status is read from the same cache entry
//   the reused hook owns, so loading/error paint instead of flashing empty.
// - The rail is not an editor: selecting a book previews at most
//   `PREVIEW_ENTRIES` entries, and "Open book" / "Open lorebook" open the
//   `lorebook` window kind. The instance key has no book segment today, so the
//   window opens at the chat-scoped books pane (reported, not stubbed).
// - A failed refresh over cached data keeps the attach UI and rows and adds a
//   stale ErrorBlock; a failure with no cached data shows the full ErrorBlock.
// - There is no notes section (D-7): no chat-notes store exists.

import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";
import {
  Button,
  Combobox,
  Group,
  InputBase,
  Stack,
  Text,
  useCombobox,
} from "@mantine/core";
import { IconBook, IconPaperclip } from "@tabler/icons-react";
import { useQueryClient } from "@tanstack/react-query";
import { bookLabel } from "../../library/collections/lorebook/rows";
import { useChatLorebookAttachments } from "../../library/collections/lorebook/attachments";
import { EmptyStateBlock, ErrorBlock, ContentBlock, SkeletonBlock } from "../../panels/state-blocks";
import { RailPanelBody, RailPanelHeader } from "../../shell/rail";
import { confirm } from "../../shell/dialogs";
import { numericChatOf } from "../chat-scope";
import { openSurface } from "../open";
import type { SurfaceProps } from "../types";
import { AttachmentRow } from "./attachment-row";
import { EntryList } from "./entry-list";
import {
  attachableBooks,
  attachedBookRows,
  bookEntryCount,
  chatRefsKey,
  LOREBOOK_BOOKS_KEY,
  useLorebookBooks,
} from "./lore-queries";
import type { AttachedBookRow } from "./lore-queries";

export default function LorePanel({ windowKey }: SurfaceProps): ReactElement {
  const chatId = numericChatOf(windowKey, "lore");
  const queryClient = useQueryClient();
  const booksQuery = useLorebookBooks(chatId !== null);
  const attachments = useChatLorebookAttachments(chatId);

  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [ready, setReady] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const combobox = useCombobox({ onDropdownClose: () => combobox.resetSelectedOption() });

  const books = booksQuery.data ?? [];
  const rows = useMemo(
    () => attachedBookRows(books, attachments.refs),
    [books, attachments.refs],
  );
  const options = useMemo(
    () => attachableBooks(books, attachments.refs),
    [books, attachments.refs],
  );

  // The reused hook does not expose its read status, so read the same cache entry
  // it owns. Its `useQuery` observer re-renders this panel on every status change.
  const refsState = chatId === null ? undefined : queryClient.getQueryState(chatRefsKey(chatId));
  const refsPending =
    chatId !== null && (refsState === undefined || refsState.status === "pending");
  const refsError = chatId !== null && refsState?.status === "error";
  // A refetch failure keeps the cached data; only a failure with no cache at
  // all replaces the panel with the full ErrorBlock.
  const refsCached = chatId !== null && refsState?.data !== undefined;
  const booksCached = booksQuery.data !== undefined;

  const hasFrame = !refsPending && !booksQuery.isPending;
  useEffect(() => {
    if (!hasFrame) return undefined;
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, [hasFrame]);

  // A detached book must not keep a preview open.
  useEffect(() => {
    if (selected !== null && !attachments.refs.includes(selected)) setSelected(null);
  }, [attachments.refs, selected]);

  if (chatId === null) {
    return (
      <div data-ui-surface="lore">
        <RailPanelHeader title="Lore" icon={<IconBook size={14} />} />
        <RailPanelBody>
          <EmptyStateBlock
            icon={<IconBook size={28} />}
            title="No chat selected"
            description="Open a chat to see its lore."
          />
        </RailPanelBody>
      </div>
    );
  }

  const selectedRow: AttachedBookRow | undefined =
    selected === null ? undefined : rows.find((row) => row.name === selected);

  const refresh = (): void => {
    // One domain invalidation refreshes the books list and the chat refs entry,
    // which are the two keys under the `lorebook` prefix.
    void queryClient.invalidateQueries({ queryKey: [LOREBOOK_BOOKS_KEY[0]] });
  };

  const retryReads = (): void => {
    if (refsError) void queryClient.refetchQueries({ queryKey: chatRefsKey(chatId) });
    if (booksQuery.isError) void booksQuery.refetch();
  };

  const openLorebook = (): void => {
    void openSurface({ kind: "lorebook", chatId }, "window");
  };

  const openAttachPicker = (): void => {
    combobox.openDropdown();
    inputRef.current?.focus();
  };

  const attach = (name: string): void => {
    if (name === "" || attachments.busy) return;
    setQuery("");
    combobox.closeDropdown();
    setSelected(name);
    void attachments.setRefs([...attachments.refs, name]);
  };

  const detach = (row: AttachedBookRow): void => {
    if (attachments.busy) return;
    const apply = (): void => {
      void attachments.setRefs(attachments.refs.filter((ref) => ref !== row.name));
    };
    if (row.count === 0) {
      apply();
      return;
    }
    confirm({
      title: "Detach lorebook",
      body: `Detach "${row.label}" (${row.count} ${
        row.count === 1 ? "entry" : "entries"
      }) from this chat? The book stays in the library.`,
      confirmLabel: "Detach",
      onConfirm: apply,
    });
  };

  const needle = query.trim().toLowerCase();
  const filteredOptions = options.filter(
    (book) =>
      needle === "" ||
      bookLabel(book).toLowerCase().includes(needle) ||
      book.name.toLowerCase().includes(needle),
  );

  const loading = refsPending || booksQuery.isPending;
  const failed = refsError || booksQuery.isError;
  const fatal = (refsError && !refsCached) || (booksQuery.isError && !booksCached);
  const stale = !fatal && failed;

  return (
    <div
      data-ui-surface="lore"
      data-ui-ready={ready ? "surface" : undefined}
      style={{ minHeight: 0 }}
    >
      <div
        data-ui-lore-header="true"
        style={{ position: "sticky", top: 0, zIndex: 1, background: "var(--ui-panel)" }}
      >
        <RailPanelHeader
          title="Lore"
          icon={<IconBook size={14} />}
          count={attachments.refs.length}
          onRefresh={refresh}
        />
      </div>

      <RailPanelBody>
        {loading ? <SkeletonBlock variant="rows" label="Loading lore" /> : null}
        {!loading && fatal ? (
          <ErrorBlock
            title="The lore list could not be loaded"
            message="The lorebook request failed. Retry, or check the connection."
            retry={retryReads}
          />
        ) : null}

        {!loading && !fatal ? (
          <>
            {stale ? (
              <ErrorBlock
                title="The lore list is out of date"
                message="Showing the last known lore."
                retry={retryReads}
              />
            ) : null}
            <div style={{ padding: "6px 8px" }} data-ui-lore-attach="true">
              <Combobox
                store={combobox}
                withinPortal={false}
                onOptionSubmit={(value) => attach(value)}
              >
                <Combobox.Target>
                  <InputBase
                    ref={inputRef}
                    placeholder={options.length === 0 ? "No user books to attach" : "Attach lorebook"}
                    value={query}
                    disabled={attachments.busy}
                    leftSection={<IconPaperclip size={14} aria-hidden />}
                    data-ui-lore-attach-input="true"
                    onChange={(event) => {
                      setQuery(event.currentTarget.value);
                      combobox.openDropdown();
                    }}
                    onClick={() => combobox.openDropdown()}
                    onFocus={() => combobox.openDropdown()}
                    onBlur={() => combobox.closeDropdown()}
                  />
                </Combobox.Target>
                <Combobox.Dropdown>
                  <Combobox.Options>
                    {filteredOptions.length === 0 ? (
                      <Combobox.Empty>No matching user books</Combobox.Empty>
                    ) : null}
                    {filteredOptions.map((book) => (
                      <Combobox.Option
                        key={book.name}
                        value={book.name}
                        data-ui-lore-option={book.name}
                      >
                        <Group gap="xs" wrap="nowrap">
                          <Text size="sm" truncate>
                            {bookLabel(book)}
                          </Text>
                          <Text size="xs" c="dimmed">
                            {bookEntryCount(book)}{" "}
                            {bookEntryCount(book) === 1 ? "entry" : "entries"}
                          </Text>
                        </Group>
                      </Combobox.Option>
                    ))}
                  </Combobox.Options>
                </Combobox.Dropdown>
              </Combobox>
              {attachments.error === null ? null : (
                <Text size="xs" c="red" role="alert" mt={4} data-ui-lore-write-error="true">
                  {attachments.error}
                </Text>
              )}
            </div>

            {attachments.refs.length === 0 ? (
              <EmptyStateBlock
                icon={<IconBook size={28} />}
                title="No lore attached to this chat."
                action={
                  <Button size="xs" onClick={openAttachPicker} data-ui-lore-attach-empty="true">
                    Attach lorebook
                  </Button>
                }
              />
            ) : (
              <ContentBlock>
                <Stack gap={0} role="listbox" aria-label="Attached lore" data-ui-lore-list="true">
                  {rows.map((row) => (
                    <AttachmentRow
                      key={row.name}
                      row={row}
                      selected={row.name === selected}
                      busy={attachments.busy}
                      onSelect={() => setSelected(row.name)}
                      onDetach={() => detach(row)}
                    />
                  ))}
                </Stack>
                {selectedRow === undefined ? null : (
                  <div style={{ padding: "6px 8px" }}>
                    <EntryList row={selectedRow} onOpenBook={openLorebook} />
                  </div>
                )}
              </ContentBlock>
            )}
          </>
        ) : null}
      </RailPanelBody>

      <div
        data-ui-lore-footer="true"
        style={{
          position: "sticky",
          bottom: 0,
          padding: "6px 8px",
          background: "var(--ui-panel)",
          borderTop: "1px solid var(--ui-border)",
        }}
      >
        <Button size="xs" fullWidth onClick={openLorebook} data-ui-lore-open="true">
          Open lorebook
        </Button>
      </div>
    </div>
  );
}
